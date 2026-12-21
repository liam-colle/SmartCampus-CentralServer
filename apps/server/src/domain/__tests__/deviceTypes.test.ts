import { generateIdentity } from "@smartcampus/handshake";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type ApiClient, type Harness } from "../../testing/harness.js";
import { DeviceModel } from "../../models/device.js";
import { DeviceTypeSettingsModel } from "../../models/deviceTypeSettings.js";

let h: Harness;
let admin: ApiClient;
let operator: ApiClient;

beforeAll(async () => {
  h = await startHarness();
  [admin, operator] = await Promise.all([h.login("admin"), h.login("operator")]);
}, 120_000);
afterAll(() => h.stop());

beforeEach(async () => {
  await Promise.all([DeviceModel.deleteMany({}), DeviceTypeSettingsModel.deleteMany({})]);
});

describe("device types", () => {
  it("lists every type with its capabilities", async () => {
    const res = await operator.request("GET", "/device-types");
    expect(res.body.items.map((t: { type: string }) => t.type)).toEqual(["door", "display", "access"]);
    expect(res.body.items[2]).toMatchObject({ capabilities: ["access"], approval: "admins", enrollmentOpen: true, offlineAlertSeconds: null });
  });

  it("lets only an administrator tune a type", async () => {
    expect((await operator.request("PATCH", "/device-types/door", { enrollmentOpen: false })).status).toBe(403);
    const res = await admin.request("PATCH", "/device-types/door", { offlineAlertSeconds: 600 });
    expect(res.body).toEqual({ enrollmentOpen: true, offlineAlertSeconds: 600 });
  });

  it("refuses requests of a closed type and keeps the others open", async () => {
    await admin.request("PATCH", "/device-types/door", { enrollmentOpen: false });
    const ask = (type: string) => h.anonymous.request("POST", "/enroll", { type, publicKey: generateIdentity().publicKey });
    expect((await ask("door")).status).toBe(403);
    expect((await ask("display")).status).toBe(201);
  });

  it("keeps the approval of an access unit for administrators", async () => {
    const request = await h.anonymous.request("POST", "/enroll", { type: "access", publicKey: generateIdentity().publicKey });
    const path = `/devices/requests/${request.body.deviceId}/approve`;
    expect((await operator.request("POST", path, {})).status).toBe(403);
    expect((await admin.request("POST", path, {})).status).toBe(200);
  });
});
