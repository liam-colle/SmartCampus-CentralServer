import { z } from "zod";

/**
 * Card access: the rules a door keeps for the time the server cannot be reached, and the one function that decides from
 * them. The server uses the same function for its online decision, so a door answers the same way with or without the link.
 *
 * Decision on outages (fire safety, issue #4): a door that cannot reach the server decides from the last signed copy of
 * its rules until that copy expires, then refuses every card. The accepted risk is that a card withdrawn during an outage
 * still opens the door until the copy expires. Leaving a room, and releasing doors in a fire, are never decided here:
 * they must be wired in hardware, independently of any software.
 */
export const DOOR_MODES = ["display", "access"] as const;
export type DoorMode = (typeof DOOR_MODES)[number];

export const ACCESS_REASONS = [
  "granted",
  "unknown_card",
  "disabled",
  "no_rule",
  "rate_limited",
  // Only a door deciding on its own can answer these.
  "no_cache",
  "cache_expired",
  "clock_invalid",
] as const;
export type AccessReason = (typeof ACCESS_REASONS)[number];

export const ACCESS_LIMITS = {
  /** Characters of the serialised rules: what still fits in one frame once quoted and encrypted. */
  documentChars: 44_000,
  rules: 100,
  cards: 1_000,
  /** Offline passages sent in one message. */
  eventsPerMessage: 50,
} as const;

/** A door whose clock is further than this behind the date of its own rules does not trust that clock. */
export const ACCESS_CLOCK_SKEW_MS = 5 * 60_000;

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "expected HH:MM");
const instant = z.number().int().nonnegative();

/** Card serial number as stored by the server: upper-case hex of 4, 7 or 10 bytes. */
export const cardUidValue = z.string().regex(/^([0-9A-F]{8}|[0-9A-F]{14}|[0-9A-F]{20})$/);

/** When a rule opens: days of the week (0 is Sunday) and hours. `from` equal to `to` means the whole day. */
export const accessWindow = z.object({
  days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
  from: timeOfDay,
  to: timeOfDay,
  validFrom: instant.optional(),
  validUntil: instant.optional(),
});
export type AccessWindow = z.infer<typeof accessWindow>;

export const accessDocument = z.object({
  v: z.literal(1),
  /** The door these rules are for: a copy moved to another door is refused. */
  deviceId: z.string().min(1).max(40),
  /** IANA zone the days and hours are read in. */
  timeZone: z.string().min(1).max(60),
  issuedAt: instant,
  expiresAt: instant,
  unlockSeconds: z.number().int().min(1).max(60),
  rules: z.array(accessWindow).max(ACCESS_LIMITS.rules),
  /** [card serial number, indexes into `rules`]. Compact on purpose, and without names: a stolen disk lists no people. */
  cards: z.array(z.tuple([cardUidValue, z.array(z.number().int().nonnegative()).max(ACCESS_LIMITS.rules)])).max(ACCESS_LIMITS.cards),
});
export type AccessDocument = z.infer<typeof accessDocument>;

export interface AccessVerdict {
  granted: boolean;
  reason: AccessReason;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MINUTES_PER_HOUR = 60;

/** Day of the week and minutes since midnight of an instant, read in `timeZone`. */
export function localMoment(at: number, timeZone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", weekday: "short", hour: "numeric", minute: "numeric" }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: WEEKDAYS.indexOf(get("weekday")), minutes: Number(get("hour")) * MINUTES_PER_HOUR + Number(get("minute")) };
}

const toMinutes = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return hours! * MINUTES_PER_HOUR + minutes!;
};

export function isWindowOpen(window: AccessWindow, at: number, timeZone: string): boolean {
  if (window.validFrom !== undefined && at < window.validFrom) return false;
  if (window.validUntil !== undefined && at >= window.validUntil) return false;
  const { day, minutes } = localMoment(at, timeZone);
  const from = toMinutes(window.from);
  const to = toMinutes(window.to);
  if (from === to) return window.days.includes(day);
  if (from < to) return window.days.includes(day) && minutes >= from && minutes < to;
  // Crosses midnight: the day listed is the one the window starts on.
  const previousDay = (day + 6) % 7;
  return (window.days.includes(day) && minutes >= from) || (window.days.includes(previousDay) && minutes < to);
}

/** Whether `cardUid` opens the door at `at` according to this copy of the rules. */
export function evaluateAccess(document: AccessDocument, cardUid: string, at: number): AccessVerdict {
  const refuse = (reason: AccessReason): AccessVerdict => ({ granted: false, reason });
  // A clock set back would keep an expired copy alive for ever.
  if (at < document.issuedAt - ACCESS_CLOCK_SKEW_MS) return refuse("clock_invalid");
  if (at >= document.expiresAt) return refuse("cache_expired");
  const card = document.cards.find(([uid]) => uid === cardUid);
  if (!card) return refuse("unknown_card");
  const isOpen = card[1].some((index) => {
    const window = document.rules[index];
    return window !== undefined && isWindowOpen(window, at, document.timeZone);
  });
  return isOpen ? { granted: true, reason: "granted" } : refuse("no_rule");
}
