import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { HttpError } from "../lib/errors.js";
import { recordAudit } from "../lib/audit.js";
import { CtosLinkModel } from "../models/ctosLink.js";
import { CtosSettingsModel } from "../models/ctosSettings.js";
import type { PublicUser } from "../models/user.js";

type Actor = Pick<PublicUser, "id" | "name">;

const TOKEN_PREFIX = "sctl";
const TOKEN_SHAPE = new RegExp(`^${TOKEN_PREFIX}_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$`);

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));

/** `sctl_<id>_<secret>`: the id finds the record, the secret is checked against its hash. Shown once. */
export async function createCtosLink(input: { name: string; mayStartEmergencies: boolean }, actor: Actor) {
  const linkId = randomBytes(8).toString("hex");
  const secret = randomBytes(32).toString("base64url");
  const token = `${TOKEN_PREFIX}_${linkId}_${secret}`;
  const link = await CtosLinkModel.create({
    linkId,
    name: input.name,
    secretHash: sha(secret),
    prefix: token.slice(0, 13),
    mayStartEmergencies: input.mayStartEmergencies,
    createdById: actor.id,
    createdByName: actor.name,
  });
  await recordAudit(actor, "ctos-link.create", { type: "ctos-link", id: linkId }, { name: input.name, mayStartEmergencies: input.mayStartEmergencies });
  return { link, token };
}

export async function revokeCtosLink(linkId: string, actor: Actor) {
  const link = await CtosLinkModel.findOneAndUpdate(
    { linkId, revokedAt: { $exists: false } },
    { $set: { revokedAt: new Date(), revokedByName: actor.name } },
    { new: true },
  );
  if (!link) throw new HttpError(404, "Link not found, or already revoked");
  await recordAudit(actor, "ctos-link.revoke", { type: "ctos-link", id: linkId }, { name: link.name });
  return link;
}

export interface AuthenticatedLink {
  linkId: string;
  name: string;
  mayStartEmergencies: boolean;
}

/** Checks a presented token. Every failure answers the same, so a caller learns nothing about which links exist. */
export async function authenticateCtosLink(token: string, ip?: string): Promise<AuthenticatedLink> {
  const bad = () => new HttpError(401, "Invalid ctOS link", "invalid_ctos_link");
  const parsed = TOKEN_SHAPE.exec(token);
  if (!parsed) throw bad();
  const [, linkId, secret] = parsed as unknown as [string, string, string];
  const link = await CtosLinkModel.findOne({ linkId });
  // Compared even when the link is unknown, so the time taken does not say whether the id exists.
  const ok = same(sha(secret), link?.secretHash ?? sha("x"));
  if (!link || !ok || link.revokedAt) throw bad();
  void CtosLinkModel.updateOne({ linkId }, { $set: { lastUsedAt: new Date(), ...(ip && { lastUsedIp: ip }) }, $inc: { useCount: 1 } }).catch(() => undefined);
  return { linkId, name: link.name, mayStartEmergencies: link.mayStartEmergencies };
}

/** Who the audit log names for what ctOS did: the link, and the person at ctOS who asked when it says so. */
export const actorOfLink = (link: AuthenticatedLink, person?: string): Actor => ({
  id: `ctos-link:${link.linkId}`,
  name: person ? `ctOS: ${person}` : `ctOS: ${link.name}`,
});

const SETTINGS_KEY = "ctos";

/** Off until an administrator turns it on: a campus that does not use ctOS exposes nothing for it. */
export async function isCtosEnabled(): Promise<boolean> {
  return (await CtosSettingsModel.findOne({ key: SETTINGS_KEY }))?.enabled === true;
}

export async function setCtosEnabled(enabled: boolean, actor: Actor): Promise<void> {
  await CtosSettingsModel.findOneAndUpdate({ key: SETTINGS_KEY }, { $set: { enabled, changedByName: actor.name, changedAt: new Date() } }, { upsert: true });
  await recordAudit(actor, enabled ? "ctos-integration.enable" : "ctos-integration.disable", { type: "ctos-integration", id: SETTINGS_KEY }, {});
}
