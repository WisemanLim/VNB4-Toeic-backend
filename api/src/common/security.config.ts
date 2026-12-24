import { randomBytes } from "node:crypto";
import { Logger } from "@nestjs/common";

const MIN_SECRET_LENGTH = 32;
const logger = new Logger("Security");

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production" || ["prod", "production"].includes(process.env.ENV ?? "");
}

let devSecret: string | undefined;

/**
 * Single source of the JWT secret for both signing and verification. Call it at
 * DI time or later — ConfigModule has loaded .env by then.
 *
 * Production refuses to start without a real secret. Elsewhere a missing one is
 * replaced by a random per-process value, so no published constant can ever
 * sign a token (the cost: sessions end when the dev server restarts).
 */
export function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (isProduction()) {
    if (!secret || secret.length < MIN_SECRET_LENGTH) {
      throw new Error(
        `JWT_SECRET must be set to at least ${MIN_SECRET_LENGTH} characters in production (openssl rand -hex 32)`,
      );
    }
    return secret;
  }
  if (secret) return secret;
  if (!devSecret) {
    devSecret = randomBytes(32).toString("hex");
    logger.warn("JWT_SECRET is not set — using a random secret for this process only");
  }
  return devSecret;
}

// Admin web, Expo web, local Caddy, and the Tauri desktop shell (macOS/Linux, Windows).
const DEV_ORIGINS = [
  "http://localhost:3000",
  "http://localhost:8081",
  "http://localhost",
  "tauri://localhost",
  "http://tauri.localhost",
];

/** Browser origins allowed to call the API: CORS_ORIGINS (comma-separated). */
export function corsOrigins(): string[] {
  const configured = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/$/, ""))
    .filter(Boolean);
  if (configured.length) return configured;
  if (!isProduction()) return DEV_ORIGINS;
  logger.warn("CORS_ORIGINS is not set — cross-origin browser requests (admin console) will be blocked");
  return [];
}

/** Number of reverse proxies in front of the API; 0 = X-Forwarded-For is ignored. */
export function trustedProxyHops(): number {
  const hops = Number(process.env.TRUST_PROXY || 0);
  if (!Number.isInteger(hops) || hops < 0) throw new Error("TRUST_PROXY must be a number of proxy hops");
  return hops;
}
