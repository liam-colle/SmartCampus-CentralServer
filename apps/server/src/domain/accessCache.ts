import { createHash } from "node:crypto";
import { ACCESS_LIMITS, type AccessDocument, type AccessWindow } from "@smartcampus/protocol";
import { ACCESS_RULES_PURPOSE } from "@smartcampus/handshake";
import { config } from "../config.js";
import { signForDevices } from "../infra/documentSigner.js";
import { DeviceModel, type DeviceDoc } from "../models/device.js";
import { UserModel } from "../models/user.js";
import { isAccessPoint } from "./accessPoints.js";
import { rulesOfRoom, windowOf } from "./accessRules.js";
import { enqueueCommand } from "./commands.js";

const HOUR_MS = 3_600_000;
/** A copy is renewed well before it expires, so an outage starts with most of its lifetime ahead. */
const RENEW_FRACTION = 4;

interface Content {
  rules: AccessWindow[];
  cards: AccessDocument["cards"];
  /** Cards that did not fit: they are refused while the door is offline. */
  omittedCards: number;
}

/** Every card that has a rule for this room, with the rules it has. Sorted, so unchanged rules give identical text. */
async function contentFor(roomId: string | null): Promise<Content> {
  const rules = roomId ? await rulesOfRoom(roomId) : [];
  const windows: AccessWindow[] = [];
  const byCard = new Map<string, number[]>();
  for (const rule of rules) {
    const index = windows.push(windowOf(rule)) - 1;
    const subject = rule.user ? { _id: rule.user } : { groups: rule.group };
    const holders = await UserModel.find({ ...subject, disabled: false, cardUid: { $type: "string" } }, { cardUid: 1 }).lean();
    for (const { cardUid } of holders) byCard.set(cardUid!, [...(byCard.get(cardUid!) ?? []), index]);
  }
  const cards = [...byCard].sort(([a], [b]) => a.localeCompare(b));
  return { rules: windows, cards, omittedCards: 0 };
}

/** Drops cards from the end until the text fits in a frame. A door never receives a truncated, unreadable copy. */
function fit(header: Omit<AccessDocument, "rules" | "cards">, content: Content): { text: string; cards: number; omittedCards: number } {
  let kept = Math.min(content.cards.length, ACCESS_LIMITS.cards);
  const serialise = () => JSON.stringify({ ...header, rules: content.rules, cards: content.cards.slice(0, kept) });
  let text = serialise();
  while (text.length > ACCESS_LIMITS.documentChars && kept > 0) {
    kept = Math.floor(kept * 0.9);
    text = serialise();
  }
  return { text, cards: kept, omittedCards: content.cards.length - kept };
}

/**
 * Sends an access point the signed copy of its rules, when they changed or the copy it has is getting old. Devices that
 * are offline get the newest copy when they come back.
 */
export async function pushAccessCache(device: DeviceDoc, options: { force?: boolean } = {}): Promise<void> {
  if (device.status !== "active" || !isAccessPoint(device)) return;
  const content = await contentFor(device.room ? String(device.room) : null);
  const hash = createHash("sha256").update(JSON.stringify([content.rules, content.cards, config.CAMPUS_TIMEZONE])).digest("hex");
  const ttlMs = config.ACCESS_CACHE_TTL_HOURS * HOUR_MS;
  const now = Date.now();
  const previous = device.accessCache;
  const isFresh = previous?.hash === hash && now - (previous.issuedAt?.getTime() ?? 0) < ttlMs / RENEW_FRACTION;
  if (isFresh && !options.force) return;

  const header = { v: 1 as const, deviceId: device.deviceId, timeZone: config.CAMPUS_TIMEZONE, issuedAt: now, expiresAt: now + ttlMs, unlockSeconds: config.ACCESS_UNLOCK_SECONDS };
  const { text, cards, omittedCards } = fit(header, content);
  if (omittedCards) console.warn(`access rules of device ${device.deviceId}: ${omittedCards} cards do not fit and will be refused while it is offline`);
  await enqueueCommand(device.deviceId, "access.acl.sync", { document: text, signature: signForDevices(ACCESS_RULES_PURPOSE, text) }, ttlMs / 1000);
  await DeviceModel.updateOne({ deviceId: device.deviceId }, { $set: { accessCache: { hash, issuedAt: new Date(now), expiresAt: new Date(header.expiresAt), cards, omittedCards } } });
}

/**
 * Brings every access point up to date. Called after a change of rules, people or rooms, and on a timer, which renews
 * copies before they expire and catches any change that did not call it. Never throws: the change itself has happened.
 */
export async function refreshAccessCaches(options: { force?: boolean } = {}): Promise<void> {
  try {
    for (const device of await DeviceModel.find({ status: "active", $or: [{ type: "access" }, { mode: "access" }] })) {
      await pushAccessCache(device, options);
    }
  } catch (err) {
    console.error("access rules refresh failed", err instanceof Error ? err.message : err);
  }
}

/** A reconnecting access point gets a fresh copy: the one it has may be about to expire. */
export async function refreshAccessOnConnect(deviceId: string): Promise<void> {
  const device = await DeviceModel.findOne({ deviceId, status: "active" });
  if (device) await pushAccessCache(device, { force: true });
}
