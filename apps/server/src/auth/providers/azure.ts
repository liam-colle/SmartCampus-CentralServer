import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type JsonWebKey } from "node:crypto";
import type { Request, Response } from "express";
import { config } from "../../config.js";
import { HttpError } from "../../lib/errors.js";
import { open, seal } from "../../lib/secretBox.js";
import type { ExternalProfile } from "../identity.js";

/**
 * Microsoft Entra ID sign-in: the authorization code flow with PKCE, against one tenant.
 *
 * The browser goes to Microsoft with a `state`, a `nonce` and a PKCE challenge; the three secrets that must come back are kept in
 * a short-lived sealed cookie. On the way back the server swaps the code for tokens itself (with the client secret), checks the
 * ID token (signature, issuer, tenant, audience, nonce, expiry) and turns its claims into an ExternalProfile. Everything after
 * that (linking to an account, the session) is shared with every other way to sign in.
 *
 * Register `<APP_URL>/api/auth/azure/callback` as a Web redirect URI of the app registration (or set AZURE_REDIRECT_URI).
 */
const COOKIE = "sc_azure";
const COOKIE_MAX_AGE_MS = 10 * 60_000;
const TIMEOUT_MS = 10_000;
const CLOCK_SKEW_SECONDS = 120;

const authority = () => `https://login.microsoftonline.com/${config.AZURE_TENANT_ID}`;
const redirectUri = () => config.AZURE_REDIRECT_URI ?? new URL("/api/auth/azure/callback", config.APP_URL).toString();

const b64url = (buf: Buffer) => buf.toString("base64url");
const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- Checking the ID token ---------------------------------------------------------------------

export type SigningKey = JsonWebKey & { kid?: string };

export interface IdTokenChecks {
  /** The signing keys of the tenant (JWKS). */
  keys: SigningKey[];
  tenantId: string;
  clientId: string;
  nonce: string;
  now?: Date;
}

export interface IdTokenClaims {
  oid?: string;
  sub: string;
  name?: string;
  email?: string;
  preferred_username?: string;
  [claim: string]: unknown;
}

const decodePart = (part: string): Record<string, unknown> => {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(401, "The Microsoft sign-in could not be verified", "sso_invalid_token");
  }
};

/** Verifies an ID token and returns its claims. Anything that does not add up is refused with the same plain 401. */
export function verifyIdToken(idToken: string, checks: IdTokenChecks): IdTokenClaims {
  const refuse = () => new HttpError(401, "The Microsoft sign-in could not be verified", "sso_invalid_token");
  const parts = idToken.split(".");
  if (parts.length !== 3) throw refuse();
  const [head, body, signature] = parts as [string, string, string];
  const header = decodePart(head);
  // Only RS256 is accepted: never `none`, never a symmetric algorithm that would let the public key act as a secret.
  if (header.alg !== "RS256") throw refuse();
  const jwk = checks.keys.find((k) => k.kid === header.kid);
  if (!jwk) throw refuse();
  const valid = verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(signature, "base64url"));
  if (!valid) throw refuse();

  const claims = decodePart(body) as IdTokenClaims & { iss?: string; aud?: string; tid?: string; exp?: number; nbf?: number; nonce?: string };
  const now = Math.floor((checks.now ?? new Date()).getTime() / 1000);
  if (claims.iss !== `https://login.microsoftonline.com/${checks.tenantId}/v2.0`) throw refuse();
  if (claims.tid !== checks.tenantId) throw refuse();
  if (claims.aud !== checks.clientId) throw refuse();
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_SECONDS < now) throw refuse();
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_SECONDS > now) throw refuse();
  if (typeof claims.nonce !== "string" || !sameText(claims.nonce, checks.nonce)) throw refuse();
  if (typeof claims.sub !== "string" || !claims.sub) throw refuse();
  return claims;
}

/** The profile the rest of the app works with. Only a verified token gets here; the email is what links it to an account. */
export function profileOf(claims: IdTokenClaims): ExternalProfile {
  const email = [claims.email, claims.preferred_username].find((v): v is string => typeof v === "string" && v.includes("@"));
  if (!email) throw new HttpError(403, "Microsoft did not give an email address for this account", "sso_no_email");
  return { provider: "azure", subject: claims.oid ?? claims.sub, email, name: claims.name ?? email };
}

// ---- Keys of the tenant ------------------------------------------------------------------------

let cachedKeys: { at: number; keys: SigningKey[] } | null = null;
const KEYS_TTL_MS = 60 * 60_000;

async function signingKeys(forceRefresh: boolean): Promise<SigningKey[]> {
  if (!forceRefresh && cachedKeys && Date.now() - cachedKeys.at < KEYS_TTL_MS) return cachedKeys.keys;
  const res = await fetch(`${authority()}/discovery/v2.0/keys`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" }).catch(() => null);
  if (!res?.ok) throw new HttpError(502, "Microsoft could not be reached to check the sign-in");
  const body = (await res.json()) as { keys?: SigningKey[] };
  cachedKeys = { at: Date.now(), keys: body.keys ?? [] };
  return cachedKeys.keys;
}

// ---- The provider ------------------------------------------------------------------------------

const cookieOptions = () => ({ httpOnly: true, sameSite: "lax" as const, secure: config.COOKIE_SECURE, path: "/api/auth/azure" });

export const azureProvider = {
  id: "azure" as const,

  get enabled(): boolean {
    return config.AZURE_ENABLED;
  },

  assertEnabled(): void {
    if (!config.AZURE_ENABLED) throw new HttpError(404, "Microsoft sign-in is not enabled");
    if (!config.AZURE_TENANT_ID || !config.AZURE_CLIENT_ID || !config.AZURE_CLIENT_SECRET) {
      throw new HttpError(500, "Microsoft sign-in is enabled but AZURE_TENANT_ID, AZURE_CLIENT_ID or AZURE_CLIENT_SECRET is missing");
    }
  },

  async getAuthorizationUrl(_req: Request, res: Response): Promise<string> {
    this.assertEnabled();
    const state = b64url(randomBytes(24));
    const nonce = b64url(randomBytes(24));
    const verifier = b64url(randomBytes(48));
    res.cookie(COOKIE, seal(JSON.stringify({ state, nonce, verifier, exp: Date.now() + COOKIE_MAX_AGE_MS })), { ...cookieOptions(), maxAge: COOKIE_MAX_AGE_MS });
    const url = new URL(`${authority()}/oauth2/v2.0/authorize`);
    url.search = new URLSearchParams({
      client_id: config.AZURE_CLIENT_ID!,
      response_type: "code",
      redirect_uri: redirectUri(),
      response_mode: "query",
      scope: "openid profile email",
      state,
      nonce,
      code_challenge: b64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    return url.toString();
  },

  async handleCallback(req: Request, res: Response): Promise<ExternalProfile> {
    this.assertEnabled();
    const sealed = req.cookies?.[COOKIE];
    // One try per cookie: whatever happens next, it is gone.
    res.clearCookie(COOKIE, cookieOptions());
    if (typeof req.query.error === "string") throw new HttpError(403, "Microsoft refused the sign-in", "sso_refused");

    let pending: { state: string; nonce: string; verifier: string; exp: number };
    try {
      pending = JSON.parse(open(String(sealed)));
    } catch {
      throw new HttpError(400, "This sign-in expired. Start again.", "sso_expired");
    }
    const { state, code } = req.query;
    if (pending.exp < Date.now() || typeof state !== "string" || typeof code !== "string" || !sameText(state, pending.state)) {
      throw new HttpError(400, "This sign-in expired. Start again.", "sso_expired");
    }

    const tokenRes = await fetch(`${authority()}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.AZURE_CLIENT_ID!,
        client_secret: config.AZURE_CLIENT_SECRET!,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri(),
        code_verifier: pending.verifier,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    }).catch(() => null);
    if (!tokenRes) throw new HttpError(502, "Microsoft could not be reached to finish the sign-in");
    // Microsoft's own error text is not passed on: it can name the app and the tenant.
    if (!tokenRes.ok) throw new HttpError(401, "Microsoft refused to finish the sign-in", "sso_refused");
    const idToken = ((await tokenRes.json()) as { id_token?: string }).id_token;
    if (!idToken) throw new HttpError(401, "Microsoft did not send an identity", "sso_invalid_token");

    const checks = { tenantId: config.AZURE_TENANT_ID!, clientId: config.AZURE_CLIENT_ID!, nonce: pending.nonce };
    let claims: IdTokenClaims;
    try {
      claims = verifyIdToken(idToken, { ...checks, keys: await signingKeys(false) });
    } catch (err) {
      // A key missing from the cached list may be a new one: look once more before refusing.
      if (!(err instanceof HttpError) || err.status !== 401) throw err;
      claims = verifyIdToken(idToken, { ...checks, keys: await signingKeys(true) });
    }
    return profileOf(claims);
  },
};
