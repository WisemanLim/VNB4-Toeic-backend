import { corsOrigins, jwtSecret } from "./security.config";

describe("security config", () => {
  const saved = process.env;
  beforeEach(() => {
    process.env = { ...saved };
    for (const k of ["NODE_ENV", "ENV", "JWT_SECRET", "CORS_ORIGINS"]) delete process.env[k];
  });
  afterAll(() => {
    process.env = saved;
  });

  it.each([{ NODE_ENV: "production" }, { ENV: "prod" }])("requires a real JWT secret in production %j", (env) => {
    Object.assign(process.env, env);
    expect(jwtSecret).toThrow(/JWT_SECRET/);
    process.env.JWT_SECRET = "too-short";
    expect(jwtSecret).toThrow(/JWT_SECRET/);
    process.env.JWT_SECRET = "x".repeat(32);
    expect(jwtSecret()).toBe("x".repeat(32));
  });

  it("uses one random secret per process when unset in development", () => {
    const secret = jwtSecret();
    expect(secret).toHaveLength(64);
    expect(jwtSecret()).toBe(secret);
  });

  it("allows no cross-origin callers in production unless configured", () => {
    process.env.NODE_ENV = "production";
    expect(corsOrigins()).toEqual([]);
    process.env.CORS_ORIGINS = "https://admin.example.com/, https://b.example.com";
    expect(corsOrigins()).toEqual(["https://admin.example.com", "https://b.example.com"]);
  });
});
