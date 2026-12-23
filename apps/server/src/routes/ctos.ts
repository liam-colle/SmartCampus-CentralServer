import { ANNOUNCE_PRIORITIES, CTOS_ALARMS, CTOS_FRAME_MAX_BASE64, ctosHeader, ctosMedia, CTOS_SCREEN_KINDS, CTOS_SCREEN_LIMITS, DEVICE_RESTART_MODES, DOOR_MODES, EMERGENCY_KINDS, END_NOTICE_SECONDS, hasCapability, ctosStroke, ulid } from "@smartcampus/protocol";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { config } from "../config.js";
import { waitForSignals } from "../domain/ctosSignals.js";
import { answerCtosRequest, waitForRequests } from "../domain/ctosRequests.js";
import { storeMediaAsset } from "../domain/assets.js";
import { z } from "zod";
import { actorOfLink, authenticateCtosLink, isCtosEnabled, type AuthenticatedLink } from "../domain/ctosLink.js";
import { cancelAnnouncement, createAnnouncement } from "../domain/announcements.js";
import { ensureAudioAsset } from "../domain/assets.js";
import { AUDIO_COMMAND_TTL_SECONDS } from "../domain/intercom.js";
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
  alarm: z.enum(CTOS_ALARMS).optional(),
  alarmVolume: z.number().int().min(0).max(100).optional(),
  header: ctosHeader.optional(),
  fullscreen: z.boolean().optional(),
  media: ctosMedia.optional(),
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

/** Some 3 MB of sound, about 90 seconds of 16 kHz speech: far more than a sentence. */
const MAX_ANNOUNCEMENT_AUDIO_BASE64 = 4_000_000;

const announcementInput = z.object({
  title: z.string().trim().max(200).optional(),
  text: z.string().trim().min(1).max(2000),
  priority: z.enum(ANNOUNCE_PRIORITIES).default("important"),
  /** Sounds the chime of the priority on every speaker, the way an announcement of the console does. */
  chime: z.boolean().default(true),
  /** The announcement spoken, as a WAV file in base64 (ctOS made it with its own voice, chime included). It is played on every speaker. */
  audio: z.string().max(MAX_ANNOUNCEMENT_AUDIO_BASE64).optional(),
  expiresInSeconds: z.number().int().min(10).max(86_400).default(300),
  person,
}).strict();

/** Takes an announcement of ctOS off the screens at once, for a warning that no longer holds. Gone or already ended is not an error. */
ctosRouter.delete("/announcements/:id", async (req, res) => {
  const who = typeof req.query.person === "string" ? req.query.person.slice(0, 80) : undefined;
  await cancelAnnouncement(String(req.params.id), actor(req, who)).catch((error) => {
    if (!(error instanceof HttpError && error.status === 404)) throw error;
  });
  res.status(204).end();
});

/** An announcement on every screen and speaker of the campus, for what ctOS has to say: a warning before an emergency, or the emergency itself. */
ctosRouter.post("/announcements", async (req, res) => {
  const { person: who, expiresInSeconds, audio, ...input } = announcementInput.parse(req.body);
  const by = actor(req, who);
  // Spoken audio brings its own chime, so the chime of this server is not played over it.
  const announcement = await createAnnouncement({ ...input, chime: audio ? false : input.chime, targets: { all: true }, expiresAt: new Date(Date.now() + expiresInSeconds * 1000) }, by);
  if (audio) {
    const data = Buffer.from(audio, "base64");
    const asset = await ensureAudioAsset(data, `ctOS: ${input.title ?? "announcement"}`, by);
    // Urgent only for an emergency: a warning obeys the quiet hours of each device, an emergency is heard whatever they say.
    const payload = { announcementId: announcement.announcementId, ...(input.title && { title: input.title }), assetId: asset.assetId, sha256: asset.sha256, size: asset.size, urgent: input.priority === "urgent" };
    for (const deviceId of announcement.deviceIds) await enqueueCommand(deviceId, "audio.play", payload, AUDIO_COMMAND_TTL_SECONDS);
  }
  res.status(201).json({ announcementId: announcement.announcementId });
});

/**
 * The next picture of the live screens (a camera, a robot, somebody's screen), for many screens at once. Never queued: a late
 * picture is worthless. A screen that is offline, or no longer shows that screen, is skipped without an error.
 */
const framesInput = z.object({
  frames: z.array(z.object({
    deviceId: z.string().min(1).max(40),
    screenId: z.string().min(1).max(64),
    data: z.string().max(CTOS_FRAME_MAX_BASE64),
  })).min(1).max(200),
}).strict();

ctosRouter.post("/frames", (req, res) => {
  const { frames } = framesInput.parse(req.body);
  let sent = 0;
  for (const frame of frames) {
    const connection = registry.get(frame.deviceId);
    if (!connection) continue;
    connection.send("ctos.screen.frame", { screenId: frame.screenId, data: frame.data });
    sent++;
  }
  res.json({ sent });
});

/** A picture or a video for a ctOS screen. Judged by its bytes, kept in the library under the folder of ctOS. */
ctosRouter.post("/media", express.raw({ type: () => true, limit: `${config.MAX_MEDIA_MB}mb` }), async (req, res) => {
  const name = typeof req.query.name === "string" ? req.query.name.slice(0, 120) : "ctOS media";
  const asset = await storeMediaAsset(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), `ctOS: ${name}`, actor(req, typeof req.query.person === "string" ? req.query.person.slice(0, 80) : undefined), "ctOS");
  res.status(201).json({ assetId: asset.assetId, sha256: asset.sha256, size: asset.size, mime: asset.mime });
});

/** ctOS offers a WebRTC data channel to a live screen. The offer goes to the screen at once and is never queued. */
ctosRouter.post("/signal/offer", (req, res) => {
  const input = z.object({ deviceId: z.string().min(1).max(40), castId: z.string().min(1).max(64), screenId: z.string().min(1).max(64), sdp: z.string().min(1).max(16_000) }).strict().parse(req.body);
  const connection = registry.get(input.deviceId);
  if (connection) connection.send("ctos.rtc.offer", { castId: input.castId, screenId: input.screenId, sdp: input.sdp });
  res.json({ sent: Boolean(connection) });
});

ctosRouter.post("/signal/close", (req, res) => {
  const input = z.object({ deviceId: z.string().min(1).max(40), castId: z.string().min(1).max(64) }).strict().parse(req.body);
  registry.get(input.deviceId)?.send("ctos.rtc.close", { castId: input.castId });
  res.json({ sent: true });
});

/** What screens answered. Held up to `wait` seconds when there is nothing yet, so ctOS hears an answer within a moment. */
ctosRouter.get("/signals", async (req, res) => {
  const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), 25);
  res.json({ signals: await waitForSignals(wait * 1000) });
});

/** What visitors asked of ctOS on a door unit (directions, a question for the AI, other help). Held up to `wait` seconds when there is nothing yet. */
ctosRouter.get("/requests", async (req, res) => {
  const wait = Math.min(Math.max(Number(req.query.wait) || 0, 0), 25);
  res.json({ requests: await waitForRequests(wait * 1000) });
});

/**
 * ctOS says it dealt with a request (the answer itself is a screen opened on the door) or that it cannot. The terminal that asked
 * is told, so it stops waiting.
 */
ctosRouter.post("/requests/:id/answer", (req, res) => {
  const input = z.object({ state: z.enum(["answered", "declined"]), message: z.string().trim().max(200).optional() }).strict().parse(req.body);
  answerCtosRequest(String(req.params.id), input.state, input.message);
  res.status(204).end();
});
