import { Injectable, Logger, OnApplicationBootstrap, UnauthorizedException, ConflictException } from "@nestjs/common";
import { JwtService } from "@nestjs/jwt";
import argon2 from "argon2";
import { createHash, randomUUID } from "node:crypto";
import { PrismaService } from "../../common/prisma/prisma.service";
import { Provider, Role, User } from "@prisma/client";

interface OAuthProfile {
  provider: Provider;
  providerId: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  avatarUrl?: string;
}

interface TypedToken {
  sub: string;
  type?: string;
  provider?: string;
  providerId?: string;
}

// Refresh tokens are signed and high-entropy, so a plain hash is enough.
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

@Injectable()
export class AuthService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  /**
   * Ensure the default admin account exists (config-driven via ops/env:
   * SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD / SEED_ADMIN_NAME).
   * Create-if-absent; never overwrites an existing password (so an operator's
   * later password change survives reboots). Promotes an existing account only if
   * its email is verified — otherwise whoever signed up with the address first
   * would be handed the admin role.
   * No-op when SEED_ADMIN_PASSWORD is unset.
   */
  async onApplicationBootstrap() {
    const email = process.env.SEED_ADMIN_EMAIL;
    const password = process.env.SEED_ADMIN_PASSWORD;
    if (!email || !password) return;

    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) {
      if (existing.role !== Role.admin && !existing.emailVerified) {
        this.logger.error(`SEED_ADMIN_EMAIL belongs to an unverified self-signup; not promoting: ${email}`);
      } else if (existing.role !== Role.admin) {
        await this.prisma.user.update({ where: { email }, data: { role: Role.admin } });
        this.logger.log(`default admin promoted to admin: ${email}`);
      }
      return;
    }
    await this.prisma.user.create({
      data: {
        email,
        name: process.env.SEED_ADMIN_NAME ?? "Administrator",
        role: Role.admin,
        passwordHash: await argon2.hash(password),
        emailVerified: new Date(),
      },
    });
    this.logger.log(`default admin created: ${email}`);
  }

  async signupEmail(email: string, password: string, name?: string) {
    const exists = await this.prisma.user.findUnique({ where: { email } });
    if (exists) throw new ConflictException("email already registered");
    const passwordHash = await argon2.hash(password);
    const user = await this.prisma.user.create({
      data: { email, passwordHash, name },
    });
    return this.issueTokens(user);
  }

  async loginEmail(email: string, password: string) {
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user?.passwordHash) throw new UnauthorizedException("invalid credentials");
    const ok = await argon2.verify(user.passwordHash, password);
    if (!ok) throw new UnauthorizedException("invalid credentials");
    return this.issueTokens(user);
  }

  async oauthUpsert(profile: OAuthProfile) {
    const { provider, providerId } = profile;
    const identity = await this.prisma.authIdentity.findUnique({
      where: { provider_providerId: { provider, providerId } },
      include: { user: true },
    });
    if (identity) return this.issueTokens(identity.user);

    // Without the provider vouching for the address, anyone could claim it.
    if (!profile.email || !profile.emailVerified) {
      throw new UnauthorizedException("provider did not return a verified email");
    }

    const existing = await this.prisma.user.findUnique({ where: { email: profile.email } });
    if (existing) {
      // Email signup never verifies the address, so a password account may have been
      // opened by someone else. Linking there needs its owner to be signed in.
      if (existing.passwordHash || !existing.emailVerified) {
        throw new ConflictException({
          statusCode: 409,
          message: "email already registered — sign in and link the provider with POST /auth/link",
          linkToken: await this.jwt.signAsync(
            { sub: existing.id, type: "link", provider, providerId },
            { expiresIn: "10m" },
          ),
        });
      }
      await this.prisma.authIdentity.create({ data: { userId: existing.id, provider, providerId } });
      return this.issueTokens(existing);
    }

    const user = await this.prisma.user.create({
      data: {
        email: profile.email,
        name: profile.name,
        avatarUrl: profile.avatarUrl,
        emailVerified: new Date(),
        identities: { create: { provider, providerId } },
      },
    });
    return this.issueTokens(user);
  }

  async linkIdentity(userId: string, linkToken: string) {
    const link = await this.verify(linkToken, "link");
    if (link.sub !== userId) throw new UnauthorizedException("link token belongs to another account");
    const key = { provider: link.provider as Provider, providerId: link.providerId as string };
    const linked = await this.prisma.authIdentity.findUnique({ where: { provider_providerId: key } });
    if (linked) {
      if (linked.userId !== userId) throw new ConflictException("identity already linked to another account");
      return;
    }
    await this.prisma.authIdentity.create({ data: { userId, ...key } });
  }

  async refresh(refreshToken: string) {
    const { sub } = await this.verify(refreshToken, "refresh");
    // Deleting is the claim: of two concurrent uses only one can remove the row.
    const { count } = await this.prisma.session.deleteMany({
      where: { userId: sub, refreshToken: hashToken(refreshToken), expiresAt: { gt: new Date() } },
    });
    if (!count) {
      // Correctly signed but no longer stored: already rotated or logged out, so possibly stolen.
      await this.prisma.session.deleteMany({ where: { userId: sub } });
      throw new UnauthorizedException("invalid refresh token");
    }
    const user = await this.prisma.user.findUnique({ where: { id: sub } });
    if (!user || user.deletedAt) throw new UnauthorizedException("invalid refresh token");
    return this.issueTokens(user);
  }

  async logout(refreshToken: string) {
    await this.prisma.session.deleteMany({ where: { refreshToken: hashToken(refreshToken) } });
  }

  private async verify(token: string, type: "refresh" | "link"): Promise<TypedToken> {
    const payload = await this.jwt.verifyAsync<TypedToken>(token).catch(() => null);
    if (payload?.type !== type) throw new UnauthorizedException(`invalid ${type} token`);
    return payload;
  }

  private async issueTokens(user: User) {
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role, type: "access" });
    const refreshToken = await this.jwt.signAsync(
      // jti keeps two tokens issued within the same second distinct
      { sub: user.id, type: "refresh", jti: randomUUID() },
      { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? "30d" },
    );
    const { exp } = this.jwt.decode<{ exp: number }>(refreshToken);
    await this.prisma.session.create({
      data: {
        userId: user.id,
        // Only the hash is stored: a leaked table holds no usable tokens.
        refreshToken: hashToken(refreshToken),
        expiresAt: new Date(exp * 1000),
      },
    });
    return { accessToken, refreshToken, user: { id: user.id, email: user.email, role: user.role, name: user.name } };
  }
}
