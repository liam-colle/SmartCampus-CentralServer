import { ulid, type CtosRequestKind } from "@smartcampus/protocol";
import { registry } from "../gateway/registry.js";
import { recordAudit } from "../lib/audit.js";
import { HttpError } from "../lib/errors.js";
import { DeviceModel } from "../models/device.js";
import { ctosHelpOffer } from "./ctosHelp.js";
import { ctosClearance } from "./maintenance.js";

/**
 * What visitors ask of ctOS from a door unit. ctOS polls SmartCampus and SmartCampus never calls it, so a request waits here until
 * ctOS collects it with `waitForRequests`, and ctOS answers by opening a screen on the door (the way it shows anything there) and
 * by saying here that it did. Nothing is kept in the database: a request nobody collected in a few minutes is one the visitor has
 * walked away from. What was asked is in the audit log.
 */
export interface CtosRequest {
  requestId: string;
  deviceId: string;
  deviceName: string;
  kind: CtosRequestKind;
  /** `directions`: the place asked for. */
  destination?: { id: string; label: string };
  /** `ask` and `help`: the words typed on the terminal. */
  text?: string;
  /** Who held the card that allowed an advanced request. Absent for directions, which anyone may ask. */
  clearedBy?: string;
}

const KEEP_MS = 5 * 60_000;
const MAX_WAITING = 200;
/** Per terminal, so one door cannot flood ctOS. */
const PER_MINUTE = 6;

let waiting: Array<CtosRequest & { at: number }> = [];
const known = new Map<string, { deviceId: string; at: number }>();
let wake: Array<() => void> = [];
const recent = new Map<string, number[]>();

const prune = (now: number) => {
  waiting = waiting.filter((r) => now - r.at < KEEP_MS);
  for (const [id, entry] of known) if (now - entry.at >= KEEP_MS) known.delete(id);
};

export interface Submitted {
  state: "sent" | "refused";
  message?: string;
}

/**
 * A terminal asks. Everything is checked here and not on the terminal: that ctOS is on, that the place is one of the campus's, and
 * for the advanced kinds that a card of an administrator or operator was read on this very terminal a moment ago.
 */
export async function submitCtosRequest(
  deviceId: string,
  requestId: string,
  input: { kind: CtosRequestKind; destination?: string; text?: string },
  now = Date.now(),
): Promise<Submitted> {
  const refuse = (message: string): Submitted => ({ state: "refused", message });
  const offer = await ctosHelpOffer();
  if (!offer || !offer.kinds.includes(input.kind)) return refuse("ctOS is not available here");

  const stamps = (recent.get(deviceId) ?? []).filter((t) => now - t < 60_000);
  if (stamps.length >= PER_MINUTE) return refuse("Too many requests, wait a moment");

  let destination: CtosRequest["destination"];
  if (input.kind === "directions") {
    destination = offer.places.find((p) => p.id === input.destination);
    if (!destination) return refuse("Unknown place");
  } else if (!input.text) {
    return refuse("Write what you need first");
  }

  let clearedBy: string | undefined;
  if (input.kind !== "directions") {
    const cleared = await ctosClearance(deviceId, now);
    if (!cleared.ok) return refuse(cleared.error);
    clearedBy = cleared.actor.name;
  }

  const device = await DeviceModel.findOne({ deviceId, status: "active" }, { name: 1 });
  if (!device) return refuse("Unknown terminal");
  recent.set(deviceId, [...stamps, now]);
  prune(now);
  const request: CtosRequest = { requestId, deviceId, deviceName: device.name, kind: input.kind, ...(destination && { destination }), ...(input.text && { text: input.text }), ...(clearedBy && { clearedBy }) };
  waiting = [...waiting, { ...request, at: now }].slice(-MAX_WAITING);
  known.set(requestId, { deviceId, at: now });
  const woken = wake;
  wake = [];
  woken.forEach((resolve) => resolve());
  await recordAudit({ id: `device:${deviceId}`, name: clearedBy ?? device.name }, "ctos.request", { type: "device", id: deviceId }, { kind: input.kind, ...(destination && { destination: destination.label }), ...(input.text && { text: input.text }) });
  return { state: "sent" };
}

/** Takes what is waiting for ctOS; if nothing is, holds the call for up to `waitMs` for the next request. */
export async function waitForRequests(waitMs: number): Promise<CtosRequest[]> {
  prune(Date.now());
  if (waiting.length === 0 && waitMs > 0) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs);
      wake.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  const taken = waiting.map(({ at: _at, ...request }) => request);
  waiting = [];
  return taken;
}

/** ctOS says what became of a request: the terminal that asked is told, and shows it. */
export function answerCtosRequest(requestId: string, state: "answered" | "declined", message?: string): void {
  const entry = known.get(requestId);
  if (!entry) throw new HttpError(404, "Request not found or expired");
  known.delete(requestId);
  registry.get(entry.deviceId)?.send("ctos.request.result", { ref: requestId, state, ...(message && { message: message.slice(0, 200) }) });
}

export const newRequestId = () => ulid();
