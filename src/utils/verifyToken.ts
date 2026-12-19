import { createRemoteJWKSet, jwtVerify } from "jose";

// The Next.js auth server issues the JWT. Its JWKS URL, issuer and audience all
// come from the same base URL (BETTER_AUTH_URL on frontend, FRONTEND_URL here).
const issuer = process.env.FRONTEND_URL ?? "http://localhost:3000";
const JWKS = createRemoteJWKSet(new URL(`${issuer}/api/auth/jwks`));

export interface TokenPayload {
  userId: string;
  email: string;
}

export async function verifyBearerToken(token: string): Promise<TokenPayload> {
  const { payload } = await jwtVerify(token, JWKS, {
    issuer,
    audience: issuer,
  });

  if (!payload.sub) {
    throw new Error("JWT is missing a subject");
  }

  return {
    userId: payload.sub,
    email: typeof payload.email === "string" ? payload.email : "",
  };
}
