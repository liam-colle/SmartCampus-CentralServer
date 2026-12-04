import { ACCESS_RULES_PURPOSE, verifyDocument, generateIdentity } from "@smartcampus/handshake";
import { accessDocument, ulid } from "@smartcampus/protocol";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type ApiClient, type Harness } from "../../testing/harness.js";
import { AccessEventModel } from "../../models/accessEvent.js";
import { AccessRuleModel } from "../../models/accessRule.js";
import { AuditLogModel } from "../../models/auditLog.js";
import { BuildingModel } from "../../models/building.js";
import { CommandModel } from "../../models/command.js";
import { DeviceModel } from "../../models/device.js";
import { RoomModel } from "../../models/room.js";
import { UserModel } from "../../models/user.js";
import { refreshAccessCaches } from "../accessCache.js";

let h: Harness;
let admin: ApiClient;
let staff: ApiClient;
let serverPublicKey: string;
let roomId: string;

beforeAll(async () => {
  h = await startHarness();
  [admin, staff] = await Promise.all([h.login("admin"), h.login("staff")]);
  serverPublicKey = (await h.anonymous.request("GET", "/server-key")).body.publicKey;
}, 120_000);
afterAll(() => h.stop());

const ALICE = "04A22B1C";
const BOB = "04B33C2D";
const EVERY_DAY = { days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "00:00" };

beforeEach(async () => {
  await Promise.all([
    DeviceModel.deleteMany({}),
    CommandModel.deleteMany({}),
    AccessRuleModel.deleteMany({}),
    AccessEventModel.deleteMany({}),
    AuditLogModel.deleteMany({}),
    RoomModel.deleteMany({}),
    BuildingModel.deleteMany({}),
    UserModel.deleteMany({ cardUid: { $exists: true } }),
  ]);
  const building = await BuildingModel.create({ code: "B", name: "Building B" });
  roomId = (await RoomModel.create({ building: building._id, code: "B.1", floor: 1 })).id;
  await UserModel.create([
    { name: "Alice", cardUid: ALICE, groups: ["student"] },
    { name: "Bob", cardUid: BOB, groups: [] },
  ]);
});

const rule = (extra: object = {}) => admin.request("POST", "/access/rules", { name: "Students", room: roomId, group: "student", ...EVERY_DAY, ...extra });

async function accessUnit() {
  const { identity, deviceId } = await h.enrollDevice({ type: "access", room: roomId });
  const dev = h.connectDevice(deviceId, identity);
  await dev.ready;
  await dev.next("session.ready");
  return { dev, deviceId };
}

const tap = async (dev: Awaited<ReturnType<typeof accessUnit>>["dev"], badgeUid: string) => {
  const ref = dev.send("event.badge", { badgeUid, at: Date.now() }).id;
  const result = await dev.next("access.result");
  expect(result.payload.ref).toBe(ref);
  return result.payload;
};

/** The newest copy of the rules queued for a device, checked the way a door checks it. */
async function latestRules(deviceId: string) {
  const command = await CommandModel.findOne({ deviceId, type: "access.acl.sync" }).sort({ commandId: -1 }).lean();
  const { document, signature } = command!.payload as { document: string; signature: string };
  expect(verifyDocument(ACCESS_RULES_PURPOSE, document, signature, serverPublicKey)).toBe(true);
  expect(verifyDocument(ACCESS_RULES_PURPOSE, document, signature, generateIdentity().publicKey)).toBe(false);
  return accessDocument.parse(JSON.parse(document));
}

describe("access rules", () => {
  it("are managed by admins and operators, and every change is audited", async () => {
    expect((await staff.request("GET", "/access/rules")).status).toBe(403);
    const created = await rule();
    expect(created.status).toBe(201);
    expect((await admin.request("DELETE", `/access/rules/${created.body.id}`)).status).toBe(204);
    expect(await AuditLogModel.countDocuments({ action: { $in: ["access.rule.create", "access.rule.delete"] } })).toBe(2);
  });

  it("need exactly one subject, a known room and ordered dates", async () => {
    expect((await rule({ group: null })).status).toBe(400);
    expect((await rule({ room: "0123456789abcdef01234567" })).status).toBe(400);
    expect((await rule({ validFrom: "2027-01-02", validUntil: "2027-01-01" })).status).toBe(400);
  });
});

describe("a card at an access point", () => {
  it("opens for a person a rule covers, and the passage is recorded", async () => {
    await rule();
    const { dev } = await accessUnit();
    expect(await tap(dev, "04:a2:2b:1c")).toMatchObject({ granted: true, reason: "granted", name: "Alice" });
    const events = (await admin.request("GET", "/access/events")).body.items;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ granted: true, userName: "Alice", offline: false });
    dev.ws.close();
  });

  it("refuses without a rule, for an unknown card and for a disabled account, without naming anyone", async () => {
    await rule();
    const { dev } = await accessUnit();
    const refused = await tap(dev, BOB);
    expect(refused).toMatchObject({ granted: false, reason: "no_rule" });
    expect(refused.name).toBeUndefined();
    expect((await tap(dev, "DEADBEEF")).reason).toBe("unknown_card");
    await UserModel.updateOne({ cardUid: ALICE }, { disabled: true });
    expect((await tap(dev, ALICE)).reason).toBe("disabled");
    expect(await AccessEventModel.countDocuments({ granted: false })).toBe(3);
    dev.ws.close();
  });

  it("lets an administrator reach the menu of a door in access mode only when they ask for it", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "door", room: roomId });
    expect((await admin.request("PUT", `/devices/${deviceId}/mode`, { mode: "access" })).status).toBe(200);
    await UserModel.create({ name: "Olga", cardUid: "04C44D3E", groups: ["operator"] });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    expect((await tap(dev, "04C44D3E")).reason).toBe("no_rule");
    dev.send("event.badge", { badgeUid: "04C44D3E", at: Date.now(), intent: "menu" });
    expect((await dev.next("card.result")).payload.maintenance).toBe(true);
    dev.ws.close();
  });
});

describe("door mode", () => {
  it("needs a door unit with a room", async () => {
    const unlinked = await h.enrollDevice({ type: "door" });
    expect((await admin.request("PUT", `/devices/${unlinked.deviceId}/mode`, { mode: "access" })).status).toBe(400);
    const screen = await h.enrollDevice({ type: "display", room: roomId });
    expect((await admin.request("PUT", `/devices/${screen.deviceId}/mode`, { mode: "access" })).status).toBe(400);
  });

  it("is kept in the desired state, sends the rules and is audited", async () => {
    await rule();
    const { deviceId } = await h.enrollDevice({ type: "door", room: roomId });
    const res = await admin.request("PUT", `/devices/${deviceId}/mode`, { mode: "access" });
    expect(res.body).toMatchObject({ mode: "access", desired: { mode: "access" } });
    expect((await latestRules(deviceId)).cards).toEqual([[ALICE, [0]]]);
    expect(await AuditLogModel.countDocuments({ action: "device.mode" })).toBe(1);
  });
});

describe("the offline copy of the rules", () => {
  it("lists only the cards that have a rule, signed, for this door, with an expiry", async () => {
    const { deviceId } = await h.enrollDevice({ type: "access", room: roomId });
    await rule();
    const document = await latestRules(deviceId);
    expect(document.deviceId).toBe(deviceId);
    expect(document.cards.map(([uid]) => uid)).toEqual([ALICE]);
    expect(document.expiresAt - document.issuedAt).toBe(24 * 3_600_000);
    expect(JSON.stringify(document)).not.toContain("Alice");
  });

  it("is sent again when a person changes, and not when nothing did", async () => {
    const { deviceId } = await h.enrollDevice({ type: "access", room: roomId });
    await rule();
    const sent = () => CommandModel.countDocuments({ deviceId, type: "access.acl.sync" });
    const before = await sent();
    await refreshAccessCaches();
    expect(await sent()).toBe(before);
    const alice = await UserModel.findOne({ cardUid: ALICE });
    await admin.request("PATCH", `/users/${alice!.id}`, { disabled: true });
    expect(await sent()).toBe(before + 1);
    expect((await latestRules(deviceId)).cards).toEqual([]);
  });

  it("is not sent to a door that only shows its room", async () => {
    const { deviceId } = await h.enrollDevice({ type: "door", room: roomId });
    await rule();
    expect(await CommandModel.countDocuments({ deviceId, type: "access.acl.sync" })).toBe(0);
  });
});

describe("passages decided offline", () => {
  const passage = { id: ulid(), badgeUid: ALICE, at: Date.now() - 60_000, granted: true, reason: "granted" as const };

  it("are recorded once however often they are sent, and acknowledged", async () => {
    const { dev } = await accessUnit();
    for (let i = 0; i < 2; i++) {
      dev.send("access.events", { events: [passage] });
      expect((await dev.next("access.events.ack")).payload.ids).toEqual([passage.id]);
    }
    const events = (await admin.request("GET", "/access/events?granted=true")).body.items;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ offline: true, userName: "Alice" });
    dev.ws.close();
  });

  it("are exported as CSV", async () => {
    const { dev } = await accessUnit();
    dev.send("access.events", { events: [passage] });
    await dev.next("access.events.ack");
    const csv = await (await admin.raw("GET", "/access/events.csv")).text();
    expect(csv).toContain("Alice;04A22B1C;granted;granted;offline");
    dev.ws.close();
  });
});
