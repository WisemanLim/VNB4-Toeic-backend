import { Body, Controller, Get, HttpCode, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { AuthGuard } from "@nestjs/passport";
import { Throttle } from "@nestjs/throttler";
import { AuthService } from "./auth.service";
import { EmailLoginDto, EmailSignupDto } from "./dto/email.dto";
import { LinkIdentityDto, RefreshTokenDto } from "./dto/token.dto";
import { Provider } from "@prisma/client";
import { Request } from "express";

// Per client IP and route — password hashing makes these the costliest anonymous calls.
const AuthThrottle = () => Throttle({ default: { ttl: 60_000, limit: 10 } });

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @AuthThrottle()
  @Post("signup/email")
  signup(@Body() dto: EmailSignupDto) {
    return this.auth.signupEmail(dto.email, dto.password, dto.name);
  }

  @AuthThrottle()
  @Post("login/email")
  login(@Body() dto: EmailLoginDto) {
    return this.auth.loginEmail(dto.email, dto.password);
  }

  /** Exchange a refresh token for a new access/refresh pair; the old one stops working. */
  @AuthThrottle()
  @HttpCode(200)
  @Post("refresh")
  refresh(@Body() dto: RefreshTokenDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @AuthThrottle()
  @HttpCode(204)
  @Post("logout")
  logout(@Body() dto: RefreshTokenDto) {
    return this.auth.logout(dto.refreshToken);
  }

  /** Attach the provider identity from a 409 `linkToken` to the signed-in account. */
  @ApiBearerAuth()
  @AuthThrottle()
  @UseGuards(AuthGuard("jwt"))
  @HttpCode(204)
  @Post("link")
  link(@Req() req: Request & { user: { sub: string } }, @Body() dto: LinkIdentityDto) {
    return this.auth.linkIdentity(req.user.sub, dto.linkToken);
  }

  @Get("google")
  @UseGuards(AuthGuard("google"))
  google() {
    // passport-google-oauth20 redirects
  }

  @AuthThrottle()
  @Get("google/callback")
  @UseGuards(AuthGuard("google"))
  googleCallback(@Req() req: Request & { user: any }) {
    const u = req.user;
    return this.auth.oauthUpsert({
      provider: Provider.google,
      providerId: u.id,
      email: u.email,
      emailVerified: u.emailVerified,
      name: u.displayName,
      avatarUrl: u.photo,
    });
  }

  @ApiBearerAuth()
  @UseGuards(AuthGuard("jwt"))
  @Get("me")
  me(@Req() req: Request & { user: { sub: string; role: string } }) {
    return { id: req.user.sub, role: req.user.role };
  }
}
