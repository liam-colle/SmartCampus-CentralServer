import { CTOS_SCREEN_KINDS, CTOS_SCREEN_LIMITS, DEVICE_RESTART_MODES, DOOR_MODES, EMERGENCY_KINDS, END_NOTICE_SECONDS, hasCapability, ctosStroke, ulid } from "@smartcampus/protocol";
import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { actorOfLink, authenticateCtosLink, isCtosEnabled, type AuthenticatedLink } from "../domain/ctosLink.js";
import { ctosState } from "../domain/ctosState.js";
import { enqueueCommand } from "../domain/commands.js";
import { setDoorMode } from "../domain/doorMode.js";
import { clearEmergency, triggerEmergency } from "../domain/emergencies.js";
import { setRoomStatus } from "../domain/roomStatus.js";
import { registry } from "../gateway/registry.js";
import { recordAudit } from "../lib/audit.js";
import { HttpError } from "../lib/errors.js";
import { DeviceModel } from "../models/device.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      ctosLink?: AuthenticatedLink;
    }
  }
}

/**
 * What a ctOS server may do here. It is mounted before the session and API key checks and has its own: the token of a ctOS
 * link (`Authorization: Bearer sctl_…`), which belongs to nothing else. Every change names the person at ctOS who asked, and
 * is written to the audit log under that name.
 */
export const ctosRouter = Router();

async function requireLink(req: Request, _res: Response, next: NextFunction) {
  // Checked before the token, so a campus that has not turned ctOS on does not even tell a caller whether a token is good.
  if (!(await isCtosEnabled())) throw new HttpError(503, "The ctOS integration is turned off", "ctos_disabled");
  const match = /^Bearer\s+(\S+)$/i.exec(req.get("authorization") ?? "");
  if (!match) throw new HttpError(401, "Invalid ctOS link", "invalid_ctos_link");
  req.ctosLink = await authenticateCtosLink(match[1]!, req.ip);
  next();
}
ctosRouter.use(requireLink);

/** The person at ctOS on whose behalf a call is made. Optional, but a call without one is logged as the link itself. */
const person = z.string().trim().min(1).max(80).optional();
const actor = (req: Request, who?: string) => actorOfLink(req.ctosLink!, who);

const activeDevice = async (id: unknown) => {
  const device = await DeviceModel.findOne({ deviceId: String(id), status: "active" });
  if (!device) throw new HttpError(404, "Active device not found");
  return device;
};

ctosRouter.get("/state", async (_req, res) => {
  res.json(await ctosState());
});

ctosRouter.post("/devices/:id/restart", async (req, res) => {
  const input = z.object({ mode: z.enum(DEVICE_RESTART_MODES).default("app"), person }).parse(req.body ?? {});
  const device = await activeDevice(req.params.id);
  if (!registry.isOnline(device.deviceId)) throw new HttpError(409, "The device is offline, a restart would only run on its return");
  // Two minutes: a restart that arrives long after it was asked for would be a surprise.
  await enqueueCommand(device.deviceId, "device.restart", { mode: input.mode }, 120);
  await recordAudit(actor(req, input.person), "device.restart", { type: "device", id: device.deviceId }, { mode: input.mode, name: device.name });
  res.status(202).json({ queued: true });
});

/** Puts the room of a door unit in a status, which its screen shows. */
ctosRouter.put("/devices/:id/room-status", async (req, res) => {
  const input = z.object({ status: z.string().trim().min(1).max(40), person }).parse(req.body);
  const device = await activeDevice(req.params.id);
  if (!device.room) throw new HttpError(409, "This device is not linked to a room");
  await setRoomStatus(String(device.room), input.status, actor(req, input.person));
  res.json({ roomId: String(device.room), status: input.status });
});

ctosRouter.put("/devices/:id/door-mode", async (req, res) => {
  const input = z.object({ mode: z.enum(DOOR_MODES), person }).parse(req.body);
  await setDoorMode(String(req.params.id), input.mode, actor(req, input.person));
  res.json({ mode: input.mode });
});

const screenInput = z.object({
  tab: z.string().trim().min(1).max(CTOS_SCREEN_LIMITS.tab),
  kind: z.enum(CTOS_SCREEN_KINDS).default("canvas"),
  title: z.string().trim().max(CTOS_SCREEN_LIMITS.title).optional(),
  lines: z.array(z.string().trim().max(CTOS_SCREEN_LIMITS.line)).max(CTOS_SCREEN_LIMITS.lines).default([]),
  strokes: z.array(ctosStroke).max(CTOS_SCREEN_LIMITS.strokesPerScreen).default([]),
  /** The screen closes itself after this many seconds. */
  expiresInSeconds: z.number().int().min(5).max(86_400).optional(),
  person,
});

/** Opens a ctOS screen on a device that has a display. */
ctosRouter.put("/devices/:id/screen", async (req, res) => {
  const { expiresInSeconds, person: who, ...input } = screenInput.parse(req.body);
  const device = await activeDevice(req.params.id);
  if (!hasCapability(device.type, "display")) throw new HttpError(409, "This device has no screen");
  const screenId = ulid();
  await enqueueCommand(
    device.deviceId,
    "ctos.screen.set",
    { screenId, ...input, ...(expiresInSeconds && { expiresAt: Date.now() + expiresInSeconds * 1000 }) },
    // A screen the device did not get in time is not worth opening later.
    expiresInSeconds ?? 600,
  );
  await recordAudit(actor(req, who), "ctos.screen.open", { type: "device", id: device.deviceId }, { tab: input.tab, kind: input.kind });
  res.status(201).json({ screenId });
});

ctosRouter.post("/devices/:id/screen/draw", async (req, res) => {
  const input = z.object({ screenId: z.string().min(1).max(64), strokes: z.array(ctosStroke).min(1).max(CTOS_SCREEN_LIMITS.strokesPerMessage), clear: z.boolean().default(false) }).parse(req.body);
  const device = await activeDevice(req.params.id);
  await enqueueCommand(device.deviceId, "ctos.screen.draw", input, 600);
  res.status(202).json({ queued: true });
});

ctosRouter.delete("/devices/:id/screen", async (req, res) => {
  const device = await activeDevice(req.params.id);
  await enqueueCommand(device.deviceId, "ctos.screen.clear", { screenId: "*" }, 3600);
  await recordAudit(actor(req, typeof req.query.person === "string" ? req.query.person.slice(0, 80) : undefined), "ctos.screen.close", { type: "device", id: device.deviceId });
  res.status(204).end();
});

const emergencyInput = z.object({
  kind: z.enum(EMERGENCY_KINDS),
  instructions: z.string().trim().min(1).max(400).optional(),
  testMode: z.boolean().default(false),
  testVolume: z.number().int().min(0).max(100).default(20),
  speak: z.boolean().default(false),
  /** The person at ctOS whose security key was entered. Required: an alert is never started by a nameless link. */
  person: z.string().trim().min(1).max(80),
});

/**
 * Starts an emergency on every screen. The link must have been allowed to, and ctOS must have checked the security key of an
 * administrator: the key stands in for the authenticator code a person at this console would give, so this is the only
 * way an alert starts without one.
 */
ctosRouter.post("/emergencies", async (req, res) => {
  if (!req.ctosLink!.mayStartEmergencies) throw new HttpError(403, "This ctOS link may not start emergencies", "ctos_link_forbidden");
  const { person: who, ...input } = emergencyInput.parse(req.body);
  const emergency = await triggerEmergency({ ...input, targets: { all: true } }, actor(req, who), { confirmed: true });
  res.status(201).json({ id: emergency.emergencyId, kind: emergency.kind, title: emergency.title });
});

ctosRouter.post("/emergencies/:id/clear", async (req, res) => {
  if (!req.ctosLink!.mayStartEmergencies) throw new HttpError(403, "This ctOS link may not end emergencies", "ctos_link_forbidden");
  const input = z
    .object({ person: z.string().trim().min(1).max(80), message: z.string().trim().min(1).max(400).optional(), noticeSeconds: z.number().int().min(END_NOTICE_SECONDS.min).max(END_NOTICE_SECONDS.max).optional() })
    .parse(req.body ?? {});
  await clearEmergency(String(req.params.id), actor(req, input.person), { message: input.message, noticeSeconds: input.noticeSeconds, speak: false });
  res.status(204).end();
});
