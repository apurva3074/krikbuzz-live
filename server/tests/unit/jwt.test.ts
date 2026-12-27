import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { env } from "../../src/config/env.js";
import {
  InvalidTokenError,
  JWT_AUDIENCE,
  JWT_ISSUER,
  signAccessToken,
  verifyAccessToken,
} from "../../src/lib/jwt.js";

const secret = env.JWT_SECRET; // unit-test-only value from vitest.config.ts
const userId = randomUUID();
const nowSeconds = () => Math.floor(Date.now() / 1000);

/**
 * Signs an arbitrary token, for crafting invalid ones. Passing an option as
 * `undefined` omits it entirely (jsonwebtoken rejects explicit undefined).
 */
function craft(
  payload: Record<string, unknown>,
  options: jwt.SignOptions = {},
  key: string = secret,
): string {
  const merged: jwt.SignOptions = {
    algorithm: "HS256",
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    subject: userId,
    expiresIn: "1h",
    ...options,
  };
  const defined = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as jwt.SignOptions;
  return jwt.sign(payload, key, defined);
}

function expectInvalid(token: string, reason: "invalid" | "expired" = "invalid"): void {
  let caught: unknown;
  try {
    verifyAccessToken(token);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(InvalidTokenError);
  expect((caught as InvalidTokenError).reason).toBe(reason);
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

afterEach(() => {
  vi.useRealTimers();
});

describe("signAccessToken / verifyAccessToken", () => {
  it("round-trips: a signed token verifies and yields the user id as sub", () => {
    const token = signAccessToken(userId);
    const claims = verifyAccessToken(token);

    expect(claims.sub).toBe(userId);
    expect(Object.keys(claims).sort()).toEqual(["exp", "iat", "sub"]);
  });

  it("uses an HS256 header and embeds only registered claims (no personal data)", () => {
    const [header, payload] = signAccessToken(userId).split(".");

    expect(decodeSegment(header!)).toEqual({ alg: "HS256", typ: "JWT" });
    const claims = decodeSegment(payload!);
    expect(Object.keys(claims).sort()).toEqual(["aud", "exp", "iat", "iss", "sub"]);
    expect(claims).toMatchObject({ sub: userId, iss: "krikbuzz-api", aud: "krikbuzz-client" });
  });

  it("expires JWT_EXPIRES_IN (24h) after issue", () => {
    const { iat, exp } = verifyAccessToken(signAccessToken(userId));
    expect(env.JWT_EXPIRES_IN).toBe("24h");
    expect(exp - iat).toBe(24 * 3600);
  });

  it("is valid just before expiry and rejected as expired just after", () => {
    vi.useFakeTimers({ now: new Date("2026-12-25T10:00:00.000Z") });
    const token = signAccessToken(userId);

    vi.setSystemTime(new Date("2026-12-26T09:59:59.000Z"));
    expect(verifyAccessToken(token).sub).toBe(userId);

    vi.setSystemTime(new Date("2026-12-26T10:00:01.000Z"));
    expectInvalid(token, "expired");
  });

  it("refuses to sign for a non-uuid user id", () => {
    expect(() => signAccessToken("")).toThrow(TypeError);
    expect(() => signAccessToken("not-a-uuid")).toThrow(TypeError);
  });
});

describe("verifyAccessToken rejects", () => {
  it("an already-expired token", () => {
    const past = nowSeconds() - 7200;
    expectInvalid(craft({ iat: past, exp: past + 3600 }, { expiresIn: undefined }), "expired");
  });

  it("a token with a tampered payload", () => {
    const [header, , signature] = signAccessToken(userId).split(".");
    const forged = Buffer.from(
      JSON.stringify({ sub: randomUUID(), iat: nowSeconds(), exp: nowSeconds() + 3600, iss: JWT_ISSUER, aud: JWT_AUDIENCE }),
    ).toString("base64url");
    expectInvalid(`${header}.${forged}.${signature}`);
  });

  it("a token with a tampered signature", () => {
    const [header, payload, signature] = signAccessToken(userId).split(".");
    const middle = Math.floor(signature!.length / 2);
    const flipped = signature![middle] === "A" ? "B" : "A";
    const tampered = signature!.slice(0, middle) + flipped + signature!.slice(middle + 1);
    expectInvalid(`${header}.${payload}.${tampered}`);
  });

  it("a token signed with a different secret", () => {
    expectInvalid(craft({}, {}, "a-completely-different-secret-of-sufficient-length"));
  });

  it("a token with the wrong issuer", () => {
    expectInvalid(craft({}, { issuer: "someone-else" }));
  });

  it("a token with the wrong audience", () => {
    expectInvalid(craft({}, { audience: "another-client" }));
  });

  it("a token without an issuer or audience", () => {
    expectInvalid(craft({}, { issuer: undefined }));
    expectInvalid(craft({}, { audience: undefined }));
  });

  describe("HS256 enforcement", () => {
    it("rejects HS384 and HS512 even with the correct secret", () => {
      expectInvalid(craft({}, { algorithm: "HS384" }));
      expectInvalid(craft({}, { algorithm: "HS512" }));
    });

    it('rejects an unsigned alg "none" token', () => {
      const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
      const payload = Buffer.from(
        JSON.stringify({ sub: userId, iat: nowSeconds(), exp: nowSeconds() + 3600, iss: JWT_ISSUER, aud: JWT_AUDIENCE }),
      ).toString("base64url");
      expectInvalid(`${header}.${payload}.`);
    });
  });

  describe("invalid payload shape", () => {
    it("missing sub", () => {
      expectInvalid(craft({}, { subject: undefined }));
    });

    it("non-uuid sub", () => {
      expectInvalid(craft({}, { subject: "admin" }));
    });

    it("missing exp", () => {
      expectInvalid(craft({}, { expiresIn: undefined }));
    });

    it("extra claims (e.g. a smuggled role)", () => {
      expectInvalid(craft({ role: "ADMIN" }));
      expectInvalid(craft({ email: "apurva@example.com" }));
    });

    it("is enforced by the claim-shape check, not only by jsonwebtoken", () => {
      // These tokens pass jsonwebtoken's own verification with our options...
      const libraryAccepted = [
        craft({}, { subject: undefined }),
        craft({}, { subject: "admin" }),
        craft({}, { expiresIn: undefined }),
        craft({ role: "ADMIN" }),
      ];
      for (const token of libraryAccepted) {
        expect(() =>
          jwt.verify(token, secret, { algorithms: ["HS256"], issuer: JWT_ISSUER, audience: JWT_AUDIENCE }),
        ).not.toThrow();
        // ...and are still rejected by verifyAccessToken.
        expectInvalid(token);
      }
    });

    it("a lifetime longer than JWT_EXPIRES_IN, even if exp is in the future", () => {
      const iat = nowSeconds() - (24 * 3600 + 100);
      expectInvalid(craft({ iat, exp: iat + 7 * 24 * 3600 }, { expiresIn: undefined }), "expired");
    });
  });

  it.each([
    ["empty string", ""],
    ["random text", "not-a-token"],
    ["three junk segments", "a.b.c"],
    ["a valid token with leading whitespace", ` ${signAccessToken(userId)}`],
    ["a valid token with a fourth segment", `${signAccessToken(userId)}.extra`],
  ])("malformed input: %s", (_label, token) => {
    expectInvalid(token);
  });

  it("with generic, non-revealing error messages", () => {
    expect(new InvalidTokenError("invalid").message).toBe("Access token is invalid");
    expect(new InvalidTokenError("expired").message).toBe("Access token has expired");
  });
});
