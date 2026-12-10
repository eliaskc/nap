import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * Cloudflare Access on the root domain. Access puts a signed JWT on every request it lets through
 * (Cf-Access-Jwt-Assertion), and the email header next to it. The Worker checks the JWT itself, so
 * a path that is ever left outside Access (a missing application, a bypass URL) cannot be used to
 * claim to be someone by sending the header.
 */
export type AccessCheck = { issuer: string; audience: string };

/** Headers that say who someone is. Only a checked JWT may set them on the root. */
export const IDENTITY_HEADERS = [
  "cf-access-authenticated-user-email",
  "cf-access-authenticated-user-name",
  "cf-access-jwt-assertion",
  "x-nap-dev-email",
] as const;

const keySets = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function keySet(issuer: string) {
  let keys = keySets.get(issuer);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    keySets.set(issuer, keys);
  }
  return keys;
}

/** The request without any header that says who someone is. */
export function withoutIdentity(request: Request) {
  if (!IDENTITY_HEADERS.some((name) => request.headers.has(name))) return request;
  const headers = new Headers(request.headers);
  for (const name of IDENTITY_HEADERS) headers.delete(name);
  return new Request(request, { headers });
}

/**
 * Checks the Access JWT and returns the request with only the identity it proves: the email from
 * the token (and the name header Access sent with it). Null when there is no valid token for this
 * application, or it names no person (a service token).
 */
export async function verifiedAccessRequest(
  request: Request,
  check: AccessCheck,
): Promise<Request | null> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return null;
  let email: unknown;
  try {
    const { payload } = await jwtVerify(token, keySet(check.issuer), {
      issuer: check.issuer,
      audience: check.audience,
      algorithms: ["RS256"],
    });
    email = payload.email;
  } catch {
    return null;
  }
  if (typeof email !== "string" || !email.includes("@")) return null;
  const name = request.headers.get("cf-access-authenticated-user-name");
  const clean = withoutIdentity(request);
  const headers = new Headers(clean.headers);
  headers.set("cf-access-authenticated-user-email", email);
  headers.set("cf-access-jwt-assertion", token);
  if (name) headers.set("cf-access-authenticated-user-name", name);
  return new Request(clean, { headers });
}
