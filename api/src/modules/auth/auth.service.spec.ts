import { JwtService } from "@nestjs/jwt";
import { ConflictException, UnauthorizedException } from "@nestjs/common";
import { AuthService } from "./auth.service";
import { JwtStrategy } from "./strategies/jwt.strategy";

const matches = (row: any, where: any) =>
  Object.entries(where).every(([k, v]: [string, any]) => (v?.gt ? row[k] > v.gt : row[k] === v));

/** Just enough of Prisma for AuthService: in-memory users, sessions and identities. */
function fakePrisma() {
  const users: any[] = [];
  const sessions: any[] = [];
  const identities: any[] = [];
  const find = (rows: any[]) => async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null;
  return {
    users,
    sessions,
    identities,
    user: {
      findUnique: find(users),
      create: async ({ data: { identities: nested, ...data } }: any) => {
        const user = { id: `u${users.length + 1}`, role: "user", ...data };
        users.push(user);
        if (nested) identities.push({ userId: user.id, ...nested.create });
        return user;
      },
      update: async ({ where, data }: any) => Object.assign(users.find((u) => matches(u, where)), data),
    },
    session: {
      create: async ({ data }: any) => void sessions.push(data),
      deleteMany: async ({ where }: any) => {
        const kept = sessions.filter((s) => !matches(s, where));
        const count = sessions.length - kept.length;
        sessions.splice(0, sessions.length, ...kept);
        return { count };
      },
    },
    authIdentity: {
      findUnique: async ({ where }: any) => {
        const id = identities.find((i) => matches(i, where.provider_providerId));
        return id ? { ...id, user: users.find((u) => u.id === id.userId) } : null;
      },
      create: async ({ data }: any) => void identities.push(data),
    },
  };
}

describe("AuthService", () => {
  const jwt = new JwtService({ secret: "test-secret", signOptions: { expiresIn: "1h" } });
  const google = { provider: "google" as const, providerId: "g1", email: "a@example.com", emailVerified: true };
  let db: ReturnType<typeof fakePrisma>;
  let auth: AuthService;

  beforeEach(() => {
    db = fakePrisma();
    auth = new AuthService(db as any, jwt);
  });

  it("issues access tokens the strategy accepts and refresh tokens it rejects", async () => {
    const res = await auth.signupEmail("a@example.com", "password1");
    const strategy = new JwtStrategy();
    await expect(strategy.validate(jwt.decode(res.accessToken))).resolves.toEqual({ sub: "u1", role: "user" });
    await expect(strategy.validate(jwt.decode(res.refreshToken))).rejects.toThrow(UnauthorizedException);
  });

  it("stores refresh tokens hashed and rotates them", async () => {
    const first = await auth.signupEmail("a@example.com", "password1");
    expect(JSON.stringify(db.sessions)).not.toContain(first.refreshToken);
    const second = await auth.refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(db.sessions).toHaveLength(1);
  });

  it("drops every session when a rotated token is replayed", async () => {
    const first = await auth.signupEmail("a@example.com", "password1");
    const second = await auth.refresh(first.refreshToken);
    await expect(auth.refresh(first.refreshToken)).rejects.toThrow(UnauthorizedException);
    await expect(auth.refresh(second.refreshToken)).rejects.toThrow(UnauthorizedException);
  });

  it("rejects access tokens on refresh and ends the session on logout", async () => {
    const res = await auth.signupEmail("a@example.com", "password1");
    await expect(auth.refresh(res.accessToken)).rejects.toThrow(UnauthorizedException);
    await auth.logout(res.refreshToken);
    expect(db.sessions).toHaveLength(0);
    await expect(auth.refresh(res.refreshToken)).rejects.toThrow(UnauthorizedException);
  });

  it("refuses OAuth profiles without a verified email", async () => {
    await expect(auth.oauthUpsert({ ...google, emailVerified: false })).rejects.toThrow(UnauthorizedException);
    await expect(auth.oauthUpsert({ ...google, email: undefined })).rejects.toThrow(UnauthorizedException);
    expect(db.users).toHaveLength(0);
  });

  it("creates an account for a new verified OAuth user and links a second provider to it", async () => {
    const res = await auth.oauthUpsert(google);
    const again = await auth.oauthUpsert({ ...google, provider: "kakao", providerId: "k1" });
    expect(again.user.id).toBe(res.user.id);
    expect(db.identities).toHaveLength(2);
  });

  it("links to a password account only for its signed-in owner", async () => {
    await auth.signupEmail(google.email, "password1");
    const err = await auth.oauthUpsert(google).catch((e) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect(db.identities).toHaveLength(0);

    const { linkToken } = err.getResponse();
    await expect(auth.linkIdentity("someone-else", linkToken)).rejects.toThrow(UnauthorizedException);
    await auth.linkIdentity("u1", linkToken);
    await expect(auth.oauthUpsert(google)).resolves.toMatchObject({ user: { id: "u1" } });
  });

  it("does not promote an unverified self-signup to default admin", async () => {
    await auth.signupEmail("admin@example.com", "password1");
    process.env.SEED_ADMIN_EMAIL = "admin@example.com";
    process.env.SEED_ADMIN_PASSWORD = "irrelevant";
    await auth.onApplicationBootstrap();
    delete process.env.SEED_ADMIN_EMAIL;
    delete process.env.SEED_ADMIN_PASSWORD;
    expect(db.users[0].role).toBe("user");
  });
});
