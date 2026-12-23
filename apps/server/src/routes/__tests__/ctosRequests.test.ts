import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../testing/harness.js";
import { Types } from "mongoose";
import { RoomModel } from "../../models/room.js";
import { UserModel } from "../../models/user.js";
import type { TestDevice } from "../../gateway/__tests__/testDevice.js";

let h: Harness;
let token: string;

const call = (method: string, path: string, body?: unknown) =>
  fetch(`${h.origin}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then(async (res) => {
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  });

beforeAll(async () => {
  h = await startHarness();
}, 120_000);
afterAll(() => h.stop());

async function door(): Promise<{ dev: TestDevice; deviceId: string; desired: Record<string, unknown> }> {
  const { identity, deviceId } = await h.enrollDevice({ type: "door" });
  const dev = h.connectDevice(deviceId, identity);
  await dev.ready;
  const ready = await dev.next("session.ready");
  return { dev, deviceId, desired: ready.payload.desired as Record<string, unknown> };
}

describe("requests to ctOS from a door unit", () => {
  it("offers nothing while ctOS is off, and the requests are refused", async () => {
    const { dev } = await door();
    const sent = dev.send("ctos.request", { kind: "directions", destination: "x" });
    const answer = await dev.next("ctos.request.result");
    expect(answer.payload).toMatchObject({ ref: sent.id, state: "refused" });
    dev.close();
  });

  it("is switched on: doors are told, directions go to ctOS, advanced requests need a card", async () => {
    const admin = await h.login("admin");
    await RoomModel.deleteMany({});
    await RoomModel.create({ building: new Types.ObjectId(), code: "B12", name: "Salle Turing", floor: 1 });
    const { dev, deviceId } = await door();

    expect((await admin.request("PUT", "/ctos-link/enabled", { enabled: true, twoFactorCode: await admin.code() })).status).toBe(200);
    const link = await admin.request("POST", "/ctos-link", { name: "ctOS", twoFactorCode: await admin.code() });
    token = link.body.token;
    const offer = await dev.next("ctos.help.set");
    expect(offer.payload.help?.kinds).toEqual(["directions", "ask", "help"]);
    const place = offer.payload.help!.places.find((p) => p.label.includes("B12"));
    expect(place).toBeTruthy();

    const waiting = call("GET", "/ctos/requests?wait=5");
    const sent = dev.send("ctos.request", { kind: "directions", destination: place!.id });
    expect((await dev.next("ctos.request.result")).payload).toMatchObject({ ref: sent.id, state: "sent" });
    const got = await waiting;
    expect(got.body.requests).toHaveLength(1);
    expect(got.body.requests[0]).toMatchObject({ requestId: sent.id, deviceId, kind: "directions", destination: { id: place!.id } });
    expect(got.body.requests[0].clearedBy).toBeUndefined();

    expect((await call("POST", `/ctos/requests/${sent.id}/answer`, { state: "answered", message: "Second floor, left" })).status).toBe(204);
    expect((await dev.next("ctos.request.result")).payload).toMatchObject({ ref: sent.id, state: "answered", message: "Second floor, left" });
    expect((await call("POST", `/ctos/requests/${sent.id}/answer`, { state: "declined" })).status).toBe(404);

    // The AI is for the cards of administrators and operators only.
    const asked = dev.send("ctos.request", { kind: "ask", text: "Where is the printer?" });
    expect((await dev.next("ctos.request.result")).payload).toMatchObject({ ref: asked.id, state: "refused" });
    expect((await call("GET", "/ctos/requests")).body.requests).toHaveLength(0);

    expect((await h.anonymous.request("GET", "/ctos/requests")).status).toBe(401);
    dev.close();
    await UserModel.deleteMany({ cardUid: { $exists: true } });
  });

  it("refuses a place that is not on the campus", async () => {
    const { dev } = await door();
    dev.send("ctos.request", { kind: "directions", destination: "nowhere" });
    expect((await dev.next("ctos.request.result")).payload.state).toBe("refused");
    dev.close();
  });

  it("tells a door that joins after ctOS was switched on, at once", async () => {
    const { dev, desired } = await door();
    expect((desired.ctosHelp as { kinds: string[] } | null)?.kinds).toEqual(["directions", "ask", "help"]);
    expect(desired.locale).toBeTypeOf("string");
    dev.close();
  });
});
