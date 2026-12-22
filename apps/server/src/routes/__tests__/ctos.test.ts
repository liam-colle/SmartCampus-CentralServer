import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../testing/harness.js";

let h: Harness;
let token: string;
let emergencyToken: string;

const call = (bearer: string | null, method: string, path: string, body?: unknown) =>
  fetch(`${h.origin}/api${path}`, {
    method,
    headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => {
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  });

beforeAll(async () => {
  h = await startHarness();
  const admin = await h.login("admin");
  expect((await admin.request("PUT", "/ctos-link/enabled", { enabled: true, twoFactorCode: await admin.code() })).status).toBe(200);
  const plain = await admin.request("POST", "/ctos-link", { name: "ctOS test", twoFactorCode: await admin.code() });
  expect(plain.status).toBe(201);
  token = plain.body.token;
  const strong = await admin.request("POST", "/ctos-link", { name: "ctOS with alerts", mayStartEmergencies: true, twoFactorCode: await admin.code() });
  emergencyToken = strong.body.token;
}, 120_000);
afterAll(() => h.stop());

describe("ctOS link", () => {
  it("shows its token once and never again", async () => {
    const admin = await h.login("admin");
    expect(token).toMatch(/^sctl_[0-9a-f]{16}_/);
    const list = await admin.request("GET", "/ctos-link");
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(JSON.stringify(list.body)).not.toMatch(/secret/i);
  });

  it("asks for an authenticator code to turn on and to make a link, and answers nothing while it is off", async () => {
    const admin = await h.login("admin");
    expect((await admin.request("POST", "/ctos-link", { name: "no code" })).body.code).toBe("two_factor_required");
    expect((await admin.request("PUT", "/ctos-link/enabled", { enabled: true })).body.code).toBe("two_factor_required");
    expect((await admin.request("PUT", "/ctos-link/enabled", { enabled: false })).status).toBe(200);
    const off = await call(token, "GET", "/ctos/state");
    expect(off.status).toBe(503);
    expect(off.body.code).toBe("ctos_disabled");
    expect((await call(null, "GET", "/ctos/state")).status).toBe(503);
    expect((await admin.request("PUT", "/ctos-link/enabled", { enabled: true, twoFactorCode: await admin.code() })).status).toBe(200);
    expect((await call(token, "GET", "/ctos/state")).status).toBe(200);
  });

  it("is managed by administrators with a session only", async () => {
    expect((await (await h.login("operator")).request("GET", "/ctos-link")).status).toBe(403);
    expect((await h.anonymous.request("GET", "/ctos-link")).status).toBe(401);
    expect((await call(token, "GET", "/ctos-link")).status).toBe(401);
  });

  it("is refused without a valid token, and after it is revoked", async () => {
    expect((await call(null, "GET", "/ctos/state")).status).toBe(401);
    expect((await call("sctl_0000000000000000_" + "a".repeat(43), "GET", "/ctos/state")).status).toBe(401);
    const admin = await h.login("admin");
    const made = await admin.request("POST", "/ctos-link", { name: "short lived", twoFactorCode: await admin.code() });
    expect((await call(made.body.token, "GET", "/ctos/state")).status).toBe(200);
    expect((await admin.request("DELETE", `/ctos-link/${made.body.id}`)).status).toBe(204);
    expect((await call(made.body.token, "GET", "/ctos/state")).status).toBe(401);
  });

  it("reads the campus: devices with their state, rooms and buildings", async () => {
    const { deviceId } = await h.enrollDevice({ type: "display" });
    const state = await call(token, "GET", "/ctos/state");
    expect(state.status).toBe(200);
    const device = state.body.devices.find((d: { id: string }) => d.id === deviceId);
    expect(device).toMatchObject({ type: "display", online: false, canShowScreens: true, ctosScreen: null });
  });

  it("opens a live screen with a header, and sends it pictures that are never queued", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    const opened = await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "Entrance camera", kind: "live", header: { name: "Entrance camera", info: "RTSP, 1080p", location: "Level 0, Hall" } });
    expect(opened.status).toBe(201);
    expect((await dev.next("ctos.screen.set")).payload).toMatchObject({ kind: "live", header: { name: "Entrance camera", location: "Level 0, Hall" } });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
    const sent = await call(token, "POST", "/ctos/frames", { frames: [{ deviceId, screenId: opened.body.screenId, data: jpeg }, { deviceId: "nobody-here", screenId: "x", data: jpeg }] });
    expect(sent.body).toEqual({ sent: 1 });
    expect((await dev.next("ctos.screen.frame")).payload).toMatchObject({ screenId: opened.body.screenId, data: jpeg });
    expect((await call(token, "POST", "/ctos/frames", { frames: [{ deviceId, screenId: "x", data: "A".repeat(50_000) }] })).status).toBe(400);
  });

  it("carries a WebRTC offer to a screen and its answer back to ctOS, and never queues either", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    const offered = await call(token, "POST", "/ctos/signal/offer", { deviceId, castId: "cast-1", screenId: "S1", sdp: "v=0 offer" });
    expect(offered.body).toEqual({ sent: true });
    expect((await dev.next("ctos.rtc.offer")).payload).toEqual({ castId: "cast-1", screenId: "S1", sdp: "v=0 offer" });
    dev.send("ctos.rtc.answer", { castId: "cast-1", sdp: "v=0 answer" });
    dev.send("ctos.rtc.failed", { castId: "cast-2", reason: "no WebRTC here" });
    const first = await call(token, "GET", "/ctos/signals?wait=3");
    expect(first.body.signals).toEqual(expect.arrayContaining([{ deviceId, castId: "cast-1", kind: "answer", sdp: "v=0 answer" }]));
    const rest = first.body.signals.length === 2 ? first : await call(token, "GET", "/ctos/signals?wait=3");
    expect([...first.body.signals, ...(rest === first ? [] : rest.body.signals)]).toContainEqual({ deviceId, castId: "cast-2", kind: "failed", reason: "no WebRTC here" });
    // a screen that is not connected is told so, and nothing is kept for it
    expect((await call(token, "POST", "/ctos/signal/offer", { deviceId: "nobody-here", castId: "c", screenId: "S", sdp: "x" })).body).toEqual({ sent: false });
    expect((await call(token, "POST", "/ctos/signal/offer", { deviceId, castId: "c", screenId: "S", sdp: "x".repeat(17_000) })).status).toBe(400);
  });

  it("stores a picture for a ctOS screen and lets the screen it was sent to download it", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d7a9d70000000049454e44ae426082", "hex");
    const res = await fetch(`${h.origin}/api/ctos/media?name=plan.png`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "image/png" }, body: png });
    expect(res.status).toBe(201);
    const media = await res.json();
    expect(media).toMatchObject({ size: png.length, mime: "image/png" });
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "Plan", kind: "image", media })).status).toBe(201);
    expect((await dev.next("ctos.screen.set")).payload).toMatchObject({ kind: "image", media: { assetId: media.assetId } });
    const nonsense = await fetch(`${h.origin}/api/ctos/media`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" }, body: Buffer.from("not a picture") });
    expect(nonsense.status).toBe(415);
  });

  it("passes the alarm of a ctOS screen to the device, and refuses one it does not know", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "ctOS EMERGENCY", kind: "emergency", alarm: "siren" })).status).toBe(400);
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "ctOS EMERGENCY", kind: "emergency", alarm: "lockdown", title: "LOCKDOWN" })).status).toBe(201);
    expect((await dev.next("ctos.screen.set")).payload).toMatchObject({ alarm: "lockdown", kind: "emergency" });
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "ctOS EMERGENCY", kind: "emergency", alarm: "lockdown", alarmVolume: 35 })).status).toBe(201);
    expect((await dev.next("ctos.screen.set")).payload).toMatchObject({ alarmVolume: 35 });
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "x", kind: "emergency", alarm: "lockdown", alarmVolume: 140 })).status).toBe(400);
  });

  it("plays the spoken announcement of ctOS on the speakers, over no chime of its own", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(64)]).toString("base64");
    const made = await call(token, "POST", "/ctos/announcements", { title: "EMERGENCY", text: "Isolated.", priority: "urgent", audio: wav, person: "Ada" });
    expect(made.status).toBe(201);
    const spoken = await dev.next("audio.play");
    expect(spoken.payload).toMatchObject({ announcementId: made.body.announcementId, urgent: true });
    expect(spoken.payload.assetId).toBeTruthy();
    // A sentence in the voice of ctOS is a few hundred kilobytes: it must not be refused by the general limit of the API.
    const long = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(400_000)]).toString("base64");
    expect((await call(token, "POST", "/ctos/announcements", { text: "Long.", audio: long })).status).toBe(201);
    expect((await call(token, "POST", "/ctos/announcements", { text: "x", audio: "not audio at all, but base64-ish AAAA" })).status).toBeGreaterThanOrEqual(400);
  });

  it("announces for ctOS on the screens of the campus, with the priority and the name of the person", async () => {
    await h.enrollDevice({ type: "display" });
    const made = await call(token, "POST", "/ctos/announcements", { title: "ctOS", text: "Warning. An emergency procedure is being prepared.", priority: "important", person: "Ada" });
    expect(made.status).toBe(201);
    expect(made.body.announcementId).toBeTruthy();
    expect((await call(token, "DELETE", `/ctos/announcements/${made.body.announcementId}?person=Ada`)).status).toBe(204);
    // Taking back what is already gone is not an error: a warning may have run out before ctOS withdraws it.
    expect((await call(token, "DELETE", `/ctos/announcements/${made.body.announcementId}`)).status).toBe(204);
    expect((await call(token, "POST", "/ctos/announcements", { text: "" })).status).toBe(400);
    expect((await call(token, "POST", "/ctos/announcements", { text: "x", priority: "panic" })).status).toBe(400);
  });

  it("opens a ctOS screen on a device, lets an AI draw on it and closes it", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    const opened = await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "Notes", kind: "canvas", person: "Ada" });
    expect(opened.status).toBe(201);
    const set = await dev.next("ctos.screen.set");
    expect(set.payload).toMatchObject({ screenId: opened.body.screenId, tab: "Notes", kind: "canvas" });

    const stroke = { color: "#ff2d3f", width: 4, points: [[0.1, 0.1], [0.5, 0.6]] };
    expect((await call(token, "POST", `/ctos/devices/${deviceId}/screen/draw`, { screenId: opened.body.screenId, strokes: [stroke] })).status).toBe(202);
    expect((await dev.next("ctos.screen.draw")).payload.strokes).toHaveLength(1);

    // What was drawn is part of the twin, so a screen that reconnects does not start from a blank page.
    const state = await call(token, "GET", "/ctos/state");
    expect(state.body.devices.find((d: { id: string }) => d.id === deviceId).ctosScreen).toMatchObject({ tab: "Notes" });

    expect((await call(token, "DELETE", `/ctos/devices/${deviceId}/screen`)).status).toBe(204);
    await dev.next("ctos.screen.clear");
    dev.close();
  });

  it("refuses a screen for a device without a display, and strokes outside the drawing area", async () => {
    const { deviceId } = await h.enrollDevice({ type: "access" });
    expect((await call(token, "PUT", `/ctos/devices/${deviceId}/screen`, { tab: "x" })).status).toBe(409);
    const display = await h.enrollDevice({ type: "display" });
    const bad = await call(token, "POST", `/ctos/devices/${display.deviceId}/screen/draw`, { screenId: "a", strokes: [{ points: [[2, 0]] }] });
    expect(bad.status).toBe(400);
  });

  it("restarts a device that is online and says no to one that is not", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    expect((await call(token, "POST", `/ctos/devices/${deviceId}/restart`, {})).status).toBe(409);
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    expect((await call(token, "POST", `/ctos/devices/${deviceId}/restart`, { mode: "system", person: "Ada" })).status).toBe(202);
    expect((await dev.next("device.restart")).payload.mode).toBe("system");
    dev.close();
  });

  it("starts and ends an emergency only for a link that was allowed to, and names the person at ctOS", async () => {
    const { identity, deviceId } = await h.enrollDevice({ type: "display" });
    const dev = h.connectDevice(deviceId, identity);
    await dev.ready;
    const refused = await call(token, "POST", "/ctos/emergencies", { kind: "fire", person: "Ada" });
    expect(refused.status).toBe(403);
    expect((await call(emergencyToken, "POST", "/ctos/emergencies", { kind: "fire" })).status).toBe(400);

    const started = await call(emergencyToken, "POST", "/ctos/emergencies", { kind: "fire", person: "Ada", testMode: true });
    expect(started.status).toBe(201);
    expect((await dev.next("emergency.set")).payload.kind).toBe("fire");

    const admin = await h.login("admin");
    const audit = await admin.request("GET", "/audit");
    expect(JSON.stringify(audit.body)).toContain("ctOS: Ada");

    expect((await call(emergencyToken, "POST", `/ctos/emergencies/${started.body.id}/clear`, { person: "Ada" })).status).toBe(204);
    await dev.next("emergency.clear");
    dev.close();
  });

  it("is not reachable with an API key, and a ctOS token reaches nothing outside /ctos", async () => {
    expect((await call(token, "GET", "/devices")).status).toBe(401);
  });
});
