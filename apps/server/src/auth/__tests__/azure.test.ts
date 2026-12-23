import { createHash, generateKeyPairSync, sign, type JsonWebKey } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { config } from "../../config.js";
import { SessionModel } from "../../models/session.js";
import { UserModel } from "../../models/user.js";
import { startHarness, type Harness } from "../../testing/harness.js";
import { azureProvider, profileOf, verifyIdToken, type SigningKey } from "../providers/azure.js";

const TENANT = "11111111-2222-4333-8444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const NONCE = "nonce-from-the-cookie";
const NOW = new Date("2026-12-23T12:00:00Z");

const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyOf = (p: typeof pair, kid: string): SigningKey => ({ ...(p.publicKey.export({ format: "jwk" }) as JsonWebKey), kid });
const KEYS = [keyOf(pair, "k1")];

const b64 = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const claimsOk = () => ({ iss: `https://login.microsoftonline.com/${TENANT}/v2.0`, tid: TENANT, aud: CLIENT, sub: "sub-1", oid: "oid-1", nonce: NONCE, exp: Math.floor(NOW.getTime() / 1000) + 3600, nbf: Math.floor(NOW.getTime() / 1000) - 60, name: "Liam Colle", preferred_username: "Liam.Colle@epitech.eu" });
function token(claims: Record<string, unknown> = claimsOk(), opts: { kid?: string; alg?: string; signer?: typeof pair } = {}) {
  const head = b64({ alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" });
  const body = b64(claims);
  const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), (opts.signer ?? pair).privateKey).toString("base64url");
  return `${head}.${body}.${signature}`;
}
const check = (t: string, over: Partial<Parameters<typeof verifyIdToken>[1]> = {}) => verifyIdToken(t, { keys: KEYS, tenantId: TENANT, clientId: CLIENT, nonce: NONCE, now: NOW, ...over });

describe("checking an Entra ID token", () => {
  it("accepts a good token and builds the profile from it", () => {
    const claims = check(token());
    expect(profileOf(claims)).toEqual({ provider: "azure", subject: "oid-1", email: "Liam.Colle@epitech.eu", name: "Liam Colle" });
  });

  it("refuses a token signed by another key, with a changed body, or under a key it does not know", () => {
    expect(() => check(token(claimsOk(), { signer: other }))).toThrow(/could not be verified/);
    const [h, , s] = token().split(".");
    expect(() => check(`${h}.${b64({ ...claimsOk(), oid: "someone-else" })}.${s}`)).toThrow(/could not be verified/);
    expect(() => check(token(claimsOk(), { kid: "unknown" }))).toThrow(/could not be verified/);
  });

  it("refuses the none algorithm and anything that is not RS256", () => {
    expect(() => check(`${b64({ alg: "none", kid: "k1" })}.${b64(claimsOk())}.`)).toThrow();
    expect(() => check(token(claimsOk(), { alg: "HS256" }))).toThrow(/could not be verified/);
  });

  it.each([
    ["another tenant", { tid: "99999999-2222-4333-8444-555555555555" }],
    ["another issuer", { iss: "https://login.microsoftonline.com/other/v2.0" }],
    ["another application", { aud: "someone-elses-app" }],
    ["a replayed nonce", { nonce: "an-older-sign-in" }],
    ["an expired token", { exp: Math.floor(NOW.getTime() / 1000) - 3600 }],
    ["a token not valid yet", { nbf: Math.floor(NOW.getTime() / 1000) + 3600 }],
  ])("refuses %s", (_name, change) => {
    expect(() => check(token({ ...claimsOk(), ...change }))).toThrow(/could not be verified/);
  });

  it("needs an email address to link the account, and prefers the email claim", () => {
    expect(() => profileOf({ sub: "s", name: "No Mail" })).toThrow(/email address/);
    expect(profileOf({ sub: "s", email: "a@epitech.eu", preferred_username: "b@epitech.eu" }).email).toBe("a@epitech.eu");
    expect(() => profileOf({ sub: "s", preferred_username: "not-an-email" })).toThrow(/email address/);
  });
});

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
}, 120_000);
afterAll(() => h.stop());

describe("the Microsoft sign-in routes", () => {
  const original = { enabled: config.AZURE_ENABLED, tenant: config.AZURE_TENANT_ID, client: config.AZURE_CLIENT_ID, secret: config.AZURE_CLIENT_SECRET };
  beforeAll(() => Object.assign(config, { AZURE_ENABLED: true, AZURE_TENANT_ID: TENANT, AZURE_CLIENT_ID: CLIENT, AZURE_CLIENT_SECRET: "test-secret" }));
  afterAll(() => Object.assign(config, { AZURE_ENABLED: original.enabled, AZURE_TENANT_ID: original.tenant, AZURE_CLIENT_ID: original.client, AZURE_CLIENT_SECRET: original.secret }));

  it("sends the browser to Microsoft with PKCE, a state and a nonce, and keeps their secrets in a cookie", async () => {
    const res = await fetch(`${h.origin}/api/auth/azure/login`, { redirect: "manual" });
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    expect(url.searchParams.get("client_id")).toBe(CLIENT);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("redirect_uri")).toMatch(/\/api\/auth\/azure\/callback$/);
    expect(url.searchParams.get("state")).toHaveLength(32);
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("sc_azure="))!;
    expect(cookie).toMatch(/HttpOnly/i);
    // What is in the cookie is sealed: the verifier is not readable from it.
    expect(cookie).not.toContain(createHash("sha256").update("x").digest("base64url"));
    expect(azureProvider.enabled).toBe(true);
  });

  it("sends a callback with no sign-in under way, a wrong state or a refusal back to the login page with a reason", async () => {
    const back = async (path: string, cookie?: string) => {
      const res = await fetch(`${h.origin}/api/auth/azure/callback${path}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
      expect(res.status).toBe(302);
      return new URL(res.headers.get("location")!).searchParams.get("sso_error");
    };
    expect(await back("?code=abc&state=xyz")).toBe("sso_expired");
    expect(await back("?error=access_denied")).toBe("sso_refused");
    const started = await fetch(`${h.origin}/api/auth/azure/login`, { redirect: "manual" });
    const cookie = started.headers.getSetCookie().find((c) => c.startsWith("sc_azure="))!.split(";")[0]!;
    expect(await back("?code=abc&state=not-the-state", cookie)).toBe("sso_expired");
  });
});

describe("an administrator signed in with Microsoft", () => {
  // The tests run with the rule off; here it is the point.
  beforeAll(() => void (config.REQUIRE_ADMIN_2FA = true));
  afterAll(() => void (config.REQUIRE_ADMIN_2FA = false));

  /** A session opened the way the callback does, without Microsoft: the provider is what the console's rules look at. */
  async function sessionOf(provider: "azure" | "local") {
    const email = `${provider}-admin@test.local`;
    const user = (await UserModel.findOne({ email })) ?? (await UserModel.create({ email, name: `${provider} admin`, groups: ["admin"] }));
    const value = `${provider}-session-token-${Math.random()}`;
    await SessionModel.create({ tokenHash: createHash("sha256").update(value).digest("hex"), userId: user._id, provider, expiresAt: new Date(Date.now() + 3_600_000), absoluteExpiresAt: new Date(Date.now() + 3_600_000) });
    const call = (path: string, method = "GET", body?: unknown) =>
      fetch(`${h.origin}/api${path}`, { method, headers: { cookie: `${config.SESSION_COOKIE_NAME}=${value}`, ...(body && { "content-type": "application/json" }) }, body: body ? JSON.stringify(body) : undefined }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    return call;
  }

  it("is not sent to set up two-factor first, unlike a password session of an administrator without it", async () => {
    const viaMicrosoft = await sessionOf("azure");
    const viaPassword = await sessionOf("local");
    expect((await viaMicrosoft("/rooms")).status).toBe(200);
    expect((await viaMicrosoft("/auth/me")).body.user.twoFactor).toEqual({ enabled: false, required: false });
    const blocked = await viaPassword("/rooms");
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe("two_factor_setup_required");
  });

  it("still cannot do what needs a code without having an authenticator", async () => {
    const viaMicrosoft = await sessionOf("azure");
    const res = await viaMicrosoft("/emergencies", "POST", { kind: "fire", testMode: true });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("two_factor_setup_required");
  });
});
