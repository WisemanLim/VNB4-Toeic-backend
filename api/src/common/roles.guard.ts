import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { PrismaService } from "./prisma/prisma.service";
import { ROLES_KEY } from "./roles.decorator";

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const required = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const user = ctx.switchToHttp().getRequest().user;
    if (!user?.role || !required.includes(user.role)) throw new ForbiddenException("insufficient role");
    // The token keeps the role it was issued with; a revoked one must stop working right away.
    const current = await this.prisma.user.findUnique({
      where: { id: user.sub },
      select: { role: true, deletedAt: true },
    });
    if (!current || current.deletedAt || !required.includes(current.role)) {
      throw new ForbiddenException("insufficient role");
    }
    return true;
  }
}
