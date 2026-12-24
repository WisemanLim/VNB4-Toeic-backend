import { ForbiddenException } from "@nestjs/common";
import { RolesGuard } from "./roles.guard";

describe("RolesGuard", () => {
  const run = (required: string[] | undefined, tokenRole: string, dbUser: any) => {
    const reflector = { getAllAndOverride: () => required };
    const prisma = { user: { findUnique: async () => dbUser } };
    const request = { user: { sub: "u1", role: tokenRole } };
    const ctx = {
      getHandler: () => null,
      getClass: () => null,
      switchToHttp: () => ({ getRequest: () => request }),
    };
    return new RolesGuard(reflector as any, prisma as any).canActivate(ctx as any);
  };

  it("lets a current admin through and ignores routes without roles", async () => {
    await expect(run(["admin"], "admin", { role: "admin", deletedAt: null })).resolves.toBe(true);
    await expect(run(undefined, "user", null)).resolves.toBe(true);
  });

  it("refuses a role that was revoked after the token was issued", async () => {
    await expect(run(["admin"], "admin", { role: "user", deletedAt: null })).rejects.toThrow(ForbiddenException);
    await expect(run(["admin"], "admin", { role: "admin", deletedAt: new Date() })).rejects.toThrow(ForbiddenException);
    await expect(run(["admin"], "user", { role: "admin", deletedAt: null })).rejects.toThrow(ForbiddenException);
  });
});
