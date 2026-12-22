import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type ApiClient, type Harness } from "../../testing/harness.js";
import { chimeWav } from "../../lib/chimes.js";
import { readWav } from "../../lib/wav.js";
import { AssetModel } from "../../models/asset.js";
import { ChimeSettingsModel } from "../../models/chimeSettings.js";
import { CommandModel } from "../../models/command.js";
import { DeviceModel } from "../../models/device.js";

let h: Harness;
let admin: ApiClient;
let operator: ApiClient;
let staff: ApiClient;

beforeAll(async () => {
  h = await startHarness();
  [admin, operator, staff] = await Promise.all([h.login("admin"), h.login("operator"), h.login("staff")]);
}, 120_000);
afterAll(() => h.stop());

beforeEach(async () => {
  await Promise.all([DeviceModel.deleteMany({}), CommandModel.deleteMany({}), ChimeSettingsModel.deleteMany({}), AssetModel.deleteMany({})]);
});

const peak = (wav: Buffer) => readWav(wav)!.samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);

describe("chimes by level", () => {
  it("starts with a mapping for every level", async () => {
    const res = await operator.request("GET", "/intercom/chime-settings");
    expect(res.body).toMatchObject({ info: { chime: "campus-info" }, important: { chime: "campus-warning" }, urgent: { chime: "campus-critical", volume: 100 }, emergency: { chime: "by-kind" } });
  });

  it("changes only the levels given and refuses a quiet or missing emergency chime", async () => {
    const ok = await operator.request("PUT", "/intercom/chime-settings", { info: { chime: "none", volume: 0 } });
    expect(ok.body.info.chime).toBe("none");
    expect(ok.body.urgent.chime).toBe("campus-critical");
    expect((await operator.request("PUT", "/intercom/chime-settings", { emergency: { chime: "none", volume: 100 } })).status).toBe(400);
    expect((await operator.request("PUT", "/intercom/chime-settings", { emergency: { chime: "by-kind", volume: 10 } })).status).toBe(400);
  });

  it("is closed to staff", async () => {
    expect((await staff.request("GET", "/intercom/chime-settings")).status).toBe(403);
  });

  it("pre-listens at the dedicated volume", async () => {
    expect(peak(chimeWav("info-doop", 8000, 50))).toBeLessThan(peak(chimeWav("info-doop", 8000, 100)));
    const res = await admin.raw("GET", "/intercom/chimes/info-doop?volume=50");
    expect(res.status).toBe(200);
    expect((await admin.raw("GET", "/intercom/chimes/info-doop?volume=150")).status).toBe(400);
  });
});

describe("chime before a shown announcement", () => {
  const announce = (extra: object) => admin.request("POST", "/announcements", { text: "Lunch is served", priority: "urgent", targets: { all: true }, ...extra });

  it("plays the chime of the priority as ordinary audio, so quiet hours apply", async () => {
    await h.enrollDevice({ type: "display" });
    expect((await announce({ chime: true })).status).toBe(201);
    const audio = await CommandModel.find({ type: "audio.play" }).lean();
    expect(audio).toHaveLength(1);
    expect((audio[0]!.payload as { urgent?: boolean }).urgent).toBe(false);
  });

  it("stores the same chime once", async () => {
    await h.enrollDevice({ type: "display" });
    await announce({ chime: true });
    await announce({ chime: true });
    expect(await AssetModel.countDocuments({ kind: "audio" })).toBe(1);
  });

  it("stays silent without being asked, or when the level has no chime", async () => {
    await h.enrollDevice({ type: "display" });
    await announce({});
    await admin.request("PUT", "/intercom/chime-settings", { urgent: { chime: "none", volume: 100 } });
    await announce({ chime: true });
    expect(await CommandModel.countDocuments({ type: "audio.play" })).toBe(0);
  });

  it("drops the unsent chime when the announcement is cancelled", async () => {
    await h.enrollDevice({ type: "display" });
    const created = await announce({ chime: true });
    await admin.request("DELETE", `/announcements/${created.body.id}`);
    expect(await CommandModel.countDocuments({ type: "audio.play", status: "pending" })).toBe(0);
  });
});

describe("chime before a recorded sound", () => {
  it("joins a WAV recording and refuses a compressed one", async () => {
    await h.enrollDevice({ type: "display" });
    const upload = (data: Buffer) => admin.raw("POST", "/assets?name=sound", { body: data, headers: { "content-type": "application/octet-stream" } });
    const wav = await (await upload(chimeWav("info-bloop", 8000))).json();
    const sent = await admin.request("POST", "/intercom/broadcasts", { assetId: wav.id, chime: "auto", level: "important", targets: { all: true } });
    expect(sent.status).toBe(201);
    const [command] = await CommandModel.find({ type: "audio.play" }).lean();
    expect((command!.payload as { assetId: string }).assetId).not.toBe(wav.id);

    const mp3 = await (await upload(Buffer.concat([Buffer.from("ID3"), Buffer.alloc(200)]))).json();
    const refused = await admin.request("POST", "/intercom/broadcasts", { assetId: mp3.id, chime: "info-doop", targets: { all: true } });
    expect(refused.status).toBe(400);
  });
});
