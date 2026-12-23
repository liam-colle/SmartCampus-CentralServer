import { describe, expect, it } from "vitest";
import { epitechMyApi, floorNumber } from "./epitechMyApi.js";
import { PortalError } from "../types.js";

// A key has three parts; this one is made up.
const KEY = "aaaaaaaaaa.bbbbbbbbbb.cccccccccc";
const config = epitechMyApi.parseConfig({ apiKey: KEY });
const CTX = { timezone: "Europe/Paris" };

const ME = { cities: [{ id: 10, code: "MAR", name: "Marseille" }] };
const room = (id: number, name: string, floor: { name: string; order: number }, extra: object = {}) => ({ id, name, capacity: 10, floorId: 1, floor, campusId: 10, officeMode: false, ...extra });
const event = (id: number, extra: object = {}) => ({ id, title: "", startDate: "2026-12-23T09:00:00.000Z", endDate: "2026-12-23T10:30:00.000Z", activityName: "Evaluation", unitCode: "G-PRO-510", unitName: "Professional Communication", instructors: [], rooms: [{ id: 344, name: "Pédagogie 2-2" }], ...extra });

/** A portal that answers by address, and remembers what it was asked and with which key. */
function portal(routes: Record<string, unknown | (() => Response)>) {
  const calls: { path: string; key: string | null }[] = [];
  const fetchImpl = (async (url: URL, init: RequestInit) => {
    const path = `${url.pathname}${url.search}`;
    calls.push({ path, key: new Headers(init.headers).get("authorization") });
    const hit = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
    if (!hit) return new Response("{}", { status: 404 });
    return typeof hit[1] === "function" ? (hit[1] as () => Response)() : new Response(JSON.stringify(hit[1]), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, calls };
}

describe("floor names", () => {
  it.each([
    ["Rez de chaussée", 0, 0],
    ["Étage 1", 0, 1],
    ["Étage 2", 1, 2],
    ["Sous-sol", 0, -1],
    ["Sous-sol 2", 0, -2],
    ["Mezzanine", 3, 3],
  ])("%s is floor %i", (name, order, expected) => expect(floorNumber(name, order)).toBe(expected));
});

describe("Epitech MY API settings", () => {
  it("wants a key shaped like a token, and keeps it secret", () => {
    expect(() => epitechMyApi.parseConfig({ apiKey: "short" })).toThrow();
    expect(() => epitechMyApi.parseConfig({ apiKey: "not a token at all, with spaces in it" })).toThrow();
    expect(epitechMyApi.fields.find((f) => f.key === "apiKey")?.secret).toBe(true);
    expect(epitechMyApi.features.map((f) => f.id)).toEqual(["rooms", "agenda"]);
  });
});

describe("the rooms of the campus", () => {
  it("reads the rooms of the campus when the key may, with the floor as a number", async () => {
    const p = portal({ "/api/auth/verify": ME, "/api/campus/rooms/by-user": [room(1, "Pédagogie 1-8", { name: "Étage 1", order: 0 }, { capacity: 30 }), room(2, "Bureau Dev", { name: "Rez de chaussée", order: 0 }, { officeMode: true }), room(9, "Elsewhere", { name: "Étage 1", order: 0 }, { campusId: 99 }), room(8, "Gone", { name: "Étage 1", order: 0 }, { deletedAt: "2026-01-01T00:00:00Z" })] });
    const { campus, rooms } = await epitechMyApi.fetchRooms!(config, { ...CTX, fetch: p.fetch });
    expect(campus).toEqual({ code: "MAR", name: "Marseille" });
    expect(rooms).toEqual([
      { externalId: "1", name: "Pédagogie 1-8", floor: 1, capacity: 30, officeMode: false },
      { externalId: "2", name: "Bureau Dev", floor: 0, capacity: 10, officeMode: true },
    ]);
    expect(p.calls.every((c) => c.key === `Bearer ${KEY}`)).toBe(true);
  });

  it("asks which campus when the key covers several, and refuses one it is not on", async () => {
    const two = portal({ "/api/auth/verify": { cities: [...ME.cities, { id: 11, code: "NCE", name: "Nice" }] } });
    await expect(epitechMyApi.fetchRooms!(config, { ...CTX, fetch: two.fetch })).rejects.toThrow(/several campuses \(MAR, NCE\)/);
    await expect(epitechMyApi.fetchRooms!({ ...config, campus: "PAR" }, { ...CTX, fetch: two.fetch })).rejects.toThrow(/not on a campus coded/);
  });

  it("says what is wrong with the key and never repeats it", async () => {
    for (const [status, words] of [[401, /refused the API key/], [403, /not allowed/]] as const) {
      const p = portal({ "/api/auth/verify": () => new Response("{}", { status }) });
      const failure = await epitechMyApi.fetchRooms!(config, { ...CTX, fetch: p.fetch }).catch((e) => e);
      expect(failure).toBeInstanceOf(PortalError);
      expect(failure.message).toMatch(words);
      expect(failure.message).not.toContain(KEY);
    }
  });
});

describe("the agenda of the campus", () => {
  const window = { from: new Date("2026-12-23T00:00:00Z"), to: new Date("2027-02-20T00:00:00Z") };

  it("reads the whole campus in windows under the 45 days the portal allows, and keeps each session once", async () => {
    const p = portal({ "/api/auth/verify": ME, "/api/events": [event(1), event(2, { title: "Defense", rooms: [] })] });
    const events = await epitechMyApi.fetchEvents!(config, window, { ...CTX, fetch: p.fetch });
    const asked = p.calls.filter((c) => c.path.startsWith("/api/events")).map((c) => new URL(c.path, "https://x").searchParams);
    expect(asked).toHaveLength(2);
    expect(asked.every((q) => q.get("audience") === "all" && q.get("campus") === "MAR")).toBe(true);
    for (const q of asked) expect((Date.parse(q.get("endDate")!) - Date.parse(q.get("startDate")!)) / 86_400_000).toBeLessThanOrEqual(44);
    // The same two sessions come back in both windows: one of each.
    expect(events.map((e) => e.externalId).sort()).toEqual(["my-1", "my-2"]);
  });

  it("turns a session into an event with its room, its module and its teachers", async () => {
    const p = portal({
      "/api/auth/verify": ME,
      "/api/events": [
        event(7, { title: "Point Synchro", activityName: "Point Synchro", instructors: [{ login: "jane.doe@epitech.eu", firstname: "Jane", lastname: "Doe" }, { login: "bob@gmail.com", firstname: "Bob", lastname: "Roe" }], sessionLeaderLogin: "bob@gmail.com" }),
        event(8, { title: "Day 2", activityName: "Bootcamp", instructors: [{ login: "solo@epitech.eu", firstname: "Solo" }] }),
      ],
    });
    const events = await epitechMyApi.fetchEvents!(config, { from: window.from, to: new Date("2026-12-30T00:00:00Z") }, { ...CTX, fetch: p.fetch });
    const [synchro, day] = events.sort((a, b) => a.externalId.localeCompare(b.externalId));
    expect(synchro).toMatchObject({ title: "Point Synchro", category: "G-PRO-510", locations: ["Pédagogie 2-2"], cancelled: false, allDay: false });
    expect(synchro!.description).toContain("Professional Communication");
    expect(synchro!.people).toEqual([
      { name: "Jane Doe", email: "jane.doe@epitech.eu", role: "attendee" },
      { name: "Bob Roe", email: "bob@gmail.com", role: "organizer" },
    ]);
    expect(day).toMatchObject({ title: "Bootcamp – Day 2" });
    expect(day!.people).toEqual([{ name: "Solo", email: "solo@epitech.eu", role: "organizer" }]);
  });
});
