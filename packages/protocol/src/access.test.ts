import { describe, expect, it } from "vitest";
import { ACCESS_CLOCK_SKEW_MS, accessDocument, evaluateAccess, isWindowOpen, type AccessDocument } from "./access.js";

const PARIS = "Europe/Paris";
const CARD = "04A22B1C";
/** Monday 7 December 2026, 10:00 in Paris (UTC+1). */
const MONDAY_10H = Date.UTC(2026, 11, 7, 9, 0);
const HOUR = 3_600_000;

const document = (overrides: Partial<AccessDocument> = {}): AccessDocument => ({
  v: 1,
  deviceId: "door-1",
  timeZone: PARIS,
  issuedAt: MONDAY_10H - HOUR,
  expiresAt: MONDAY_10H + 23 * HOUR,
  unlockSeconds: 5,
  rules: [{ days: [1], from: "08:00", to: "18:00" }],
  cards: [[CARD, [0]]],
  ...overrides,
});

describe("access windows", () => {
  const open = (window: Parameters<typeof isWindowOpen>[0], at = MONDAY_10H) => isWindowOpen(window, at, PARIS);

  it("opens inside the hours of a listed day, in the campus time zone", () => {
    expect(open({ days: [1], from: "10:00", to: "11:00" })).toBe(true);
    expect(open({ days: [1], from: "09:00", to: "10:00" })).toBe(false);
    expect(open({ days: [2], from: "08:00", to: "18:00" })).toBe(false);
  });

  it("reads a window that crosses midnight from the day it starts", () => {
    const night = { days: [1], from: "22:00", to: "06:00" };
    expect(open(night, MONDAY_10H + 13 * HOUR)).toBe(true); // Monday 23:00
    expect(open(night, MONDAY_10H + 18 * HOUR)).toBe(true); // Tuesday 04:00
    expect(open(night, MONDAY_10H - 6 * HOUR)).toBe(false); // Monday 04:00 belongs to Sunday
  });

  it("takes equal hours as the whole day", () => {
    expect(open({ days: [1], from: "00:00", to: "00:00" })).toBe(true);
  });

  it("respects the dates a rule is valid between", () => {
    expect(open({ days: [1], from: "00:00", to: "00:00", validFrom: MONDAY_10H + 1 })).toBe(false);
    expect(open({ days: [1], from: "00:00", to: "00:00", validUntil: MONDAY_10H })).toBe(false);
  });

  it("follows daylight saving time", () => {
    const summerMonday10h = Date.UTC(2027, 6, 5, 8, 0); // UTC+2
    expect(isWindowOpen({ days: [1], from: "10:00", to: "10:01" }, summerMonday10h, PARIS)).toBe(true);
  });
});

describe("access decision from a copy of the rules", () => {
  it("grants a listed card inside its window", () => {
    expect(evaluateAccess(document(), CARD, MONDAY_10H)).toEqual({ granted: true, reason: "granted" });
  });

  it("refuses an unknown card and a known one outside its hours", () => {
    expect(evaluateAccess(document(), "FFFFFFFF", MONDAY_10H).reason).toBe("unknown_card");
    expect(evaluateAccess(document(), CARD, MONDAY_10H + 12 * HOUR).reason).toBe("no_rule");
  });

  it("refuses every card once the copy has expired", () => {
    expect(evaluateAccess(document({ expiresAt: MONDAY_10H }), CARD, MONDAY_10H).reason).toBe("cache_expired");
  });

  it("refuses when the clock is behind the date of the rules", () => {
    const issuedAt = MONDAY_10H + ACCESS_CLOCK_SKEW_MS + 1;
    expect(evaluateAccess(document({ issuedAt }), CARD, MONDAY_10H).reason).toBe("clock_invalid");
  });

  it("ignores an index that points to no rule", () => {
    expect(evaluateAccess(document({ cards: [[CARD, [7]]] }), CARD, MONDAY_10H).granted).toBe(false);
  });

  it("is validated by its schema", () => {
    expect(accessDocument.safeParse(document()).success).toBe(true);
    expect(accessDocument.safeParse(document({ cards: [["not-a-card", [0]]] })).success).toBe(false);
  });
});
