import { Injectable, UnauthorizedException } from "@nestjs/common";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { jwtSecret } from "../../../common/security.config";

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, "jwt") {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: jwtSecret(),
    });
  }

  async validate(payload: { sub: string; role: string; type?: string }) {
    // Refresh and link tokens are signed with the same secret; only access tokens open the API.
    if (payload.type !== "access") throw new UnauthorizedException("not an access token");
    return { sub: payload.sub, role: payload.role };
  }
}
