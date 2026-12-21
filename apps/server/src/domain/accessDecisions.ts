import { evaluateAccess, ulid, type AccessReason, type PayloadOf } from "@smartcampus/protocol";
import { config } from "../config.js";
import { AttemptLimiter } from "../gateway/rateLimit.js";
import { consoleBus } from "../gateway/consoleBus.js";
import { AccessEventModel } from "../models/accessEvent.js";
import { DeviceModel, type DeviceDoc } from "../models/device.js";
import { UserModel, type Group, type UserDoc } from "../models/user.js";
import { isAccessPoint } from "./accessPoints.js";
import { rulesOfRoom, windowOf } from "./accessRules.js";
import { normalizeCardUid } from "./cards.js";
import { activeSessionOf } from "./registration.js";

/** Cards one door may ask about per minute: far above a busy doorway, far below what probing for valid cards needs. */
const TAPS_PER_MINUTE = 60;
const limiter = new AttemptLimiter(TAPS_PER_MINUTE, 60_000);

export type AccessAnswer = Omit<PayloadOf<"access.result">, "ref">;

const answer = (reason: AccessReason, name?: string): AccessAnswer => ({
  granted: reason === "granted",
  reason,
  unlockSeconds: config.ACCESS_UNLOCK_SECONDS,
  ...(name && { name }),
});

/** The same function a door uses offline, applied to the rules as they are now. */
async function verdictFor(user: UserDoc, device: DeviceDoc, cardUid: string): Promise<AccessReason> {
  if (user.disabled) return "disabled";
  const rules = device.room ? await rulesOfRoom(String(device.room)) : [];
  const mine = rules.filter((r) => (r.user ? String(r.user) === user.id : (user.groups as Group[]).includes(r.group as Group)));
  const now = Date.now();
  const windows = mine.map(windowOf);
  return evaluateAccess(
    { v: 1, deviceId: device.deviceId, timeZone: config.CAMPUS_TIMEZONE, issuedAt: now, expiresAt: now + 1, unlockSeconds: config.ACCESS_UNLOCK_SECONDS, rules: windows, cards: [[cardUid, windows.map((_, i) => i)]] },
    cardUid,
    now,
  ).reason;
}

/**
 * Decides whether a card presented to an access point opens it, and records the passage. Returns null when the card is not
 * a request to pass (the device is not an access point, or it is collecting cards for registration): the caller then treats
 * it as any other card.
 *
 * The door never decides while it can ask, so withdrawing a card or a rule takes effect at once.
 */
export async function decideAccess(deviceId: string, rawUid: string): Promise<AccessAnswer | null> {
  const device = await DeviceModel.findOne({ deviceId, status: "active" });
  if (!device || !isAccessPoint(device) || (await activeSessionOf(deviceId))) return null;
  // Not recorded: a flood of cards must not become a flood of journal lines.
  if (!limiter.allow(deviceId)) return answer("rate_limited");
  const cardUid = normalizeCardUid(rawUid);
  if (!cardUid) return answer("unknown_card");

  const user = await UserModel.findOne({ cardUid });
  const reason = user ? await verdictFor(user, device, cardUid) : "unknown_card";
  await recordPassage(device, { id: ulid(), cardUid, at: new Date(), reason, offline: false }, user);
  return answer(reason, reason === "granted" ? user!.name : undefined);
}

interface Passage {
  id: string;
  cardUid: string;
  at: Date;
  reason: AccessReason;
  offline: boolean;
}

async function recordPassage(device: DeviceDoc, passage: Passage, user: UserDoc | null) {
  const result = await AccessEventModel.updateOne(
    { deviceId: device.deviceId, eventId: passage.id },
    {
      $setOnInsert: {
        deviceName: device.name,
        room: device.room,
        cardUid: passage.cardUid,
        userId: user?._id,
        userName: user?.name,
        granted: passage.reason === "granted",
        reason: passage.reason,
        offline: passage.offline,
        at: passage.at,
        receivedAt: new Date(),
      },
    },
    { upsert: true },
  );
  if (result.upsertedCount) consoleBus.emit("access.passage", { deviceId: device.deviceId });
}

/**
 * Stores what a door decided on its own during an outage, and returns the ids it may forget. A passage received twice
 * stays one line. A door that was switched back to showing its room still hands over what it kept.
 */
export async function recordOfflinePassages(deviceId: string, events: PayloadOf<"access.events">["events"]): Promise<string[]> {
  const device = await DeviceModel.findOne({ deviceId, status: "active" });
  if (!device) return [];
  for (const event of events) {
    const user = await UserModel.findOne({ cardUid: event.badgeUid });
    // The journal keeps one source of truth for "granted": the reason.
    const reason: AccessReason = event.granted ? "granted" : event.reason === "granted" ? "no_rule" : event.reason;
    await recordPassage(device, { id: event.id, cardUid: event.badgeUid, at: new Date(event.at), reason, offline: true }, user);
  }
  return events.map((e) => e.id);
}
