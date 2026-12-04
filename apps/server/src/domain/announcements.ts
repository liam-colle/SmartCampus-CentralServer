import { ulid, type PayloadOf } from "@smartcampus/protocol";
import { HttpError } from "../lib/errors.js";
import { recordAudit } from "../lib/audit.js";
import { AnnouncementModel } from "../models/announcement.js";
import { CommandModel } from "../models/command.js";
import { DeviceModel } from "../models/device.js";
import type { PublicUser } from "../models/user.js";
import { chimeWav } from "../lib/chimes.js";
import { ensureAudioAsset } from "./assets.js";
import { resolveChime } from "./chimeSettings.js";
import { enqueueCommand } from "./commands.js";
import { AUDIO_COMMAND_TTL_SECONDS } from "./intercom.js";
import { requireTargetDevices, type Targets } from "./targeting.js";

type Actor = Pick<PublicUser, "id" | "name">;

/** An announcement without an expiry stays until cancelled; its command waits this long for an offline device. */
const NO_EXPIRY_COMMAND_TTL_SECONDS = 7 * 86_400;

export interface AnnouncementInput {
  title?: string;
  text: string;
  priority: PayloadOf<"announce.show">["priority"];
  targets: Targets;
  expiresAt?: Date;
  /** Sounds the chime chosen for this priority on the targeted speakers. Quiet hours silence it like any ordinary audio. */
  chime?: boolean;
}

/**
 * Stores the announcement, puts it in the digital twin of every target (so a screen that reconnects
 * sees it even after its command expired) and queues `announce.show`. The screen hides it by itself
 * at `expiresAt`, so expiry works through an outage.
 */
export async function createAnnouncement(input: AnnouncementInput, actor: Actor) {
  if (input.expiresAt && input.expiresAt.getTime() <= Date.now()) throw new HttpError(400, "expiresAt must be in the future");
  const deviceIds = await requireTargetDevices(input.targets);

  const announcement = await AnnouncementModel.create({
    announcementId: ulid(),
    title: input.title ?? "",
    text: input.text,
    priority: input.priority,
    targets: input.targets,
    deviceIds,
    expiresAt: input.expiresAt,
    createdByName: actor.name,
  });

  const payload: PayloadOf<"announce.show"> = {
    announcementId: announcement.announcementId,
    ...(announcement.title && { title: announcement.title }),
    text: announcement.text,
    priority: announcement.priority,
    ...(input.expiresAt && { expiresAt: input.expiresAt.getTime() }),
  };
  const ttlSeconds = input.expiresAt
    ? Math.max(10, Math.ceil((input.expiresAt.getTime() - Date.now()) / 1000))
    : NO_EXPIRY_COMMAND_TTL_SECONDS;

  for (const deviceId of deviceIds) {
    await DeviceModel.updateOne({ deviceId }, { $set: { [`desired.announcements.${announcement.announcementId}`]: payload } });
    await enqueueCommand(deviceId, "announce.show", payload, ttlSeconds);
  }
  if (input.chime) await playChimeFor(announcement.announcementId, input.priority, deviceIds, actor);
  await recordAudit(actor, "announcement.create", { type: "announcement", id: announcement.announcementId }, {
    priority: announcement.priority,
    devices: deviceIds.length,
  });
  return announcement;
}

/** Queued as ordinary audio (never `urgent`), so each device applies its own volume and quiet hours to it. */
async function playChimeFor(announcementId: string, priority: AnnouncementInput["priority"], deviceIds: string[], actor: Actor) {
  const chime = await resolveChime("auto", priority);
  if (!chime) return;
  const asset = await ensureAudioAsset(chimeWav(chime.id, undefined, chime.volume), `Chime: ${chime.id} at ${chime.volume}%`, actor);
  const payload = { announcementId, title: "Chime", assetId: asset.assetId, sha256: asset.sha256, size: asset.size };
  for (const deviceId of deviceIds) await enqueueCommand(deviceId, "audio.play", payload, AUDIO_COMMAND_TTL_SECONDS);
}

/** Takes an announcement off every screen and out of their desired state. */
export async function cancelAnnouncement(announcementId: string, actor: Actor) {
  const announcement = await AnnouncementModel.findOneAndUpdate(
    { announcementId, kind: "text", status: "active" },
    { $set: { status: "cancelled", cancelledAt: new Date() } },
    { new: true },
  );
  if (!announcement) throw new HttpError(404, "Active announcement not found");

  // An unsent announce.show must never reach a device after its cancellation.
  await CommandModel.updateMany(
    { type: { $in: ["announce.show", "audio.play"] }, "payload.announcementId": announcementId, status: { $in: ["pending", "sent"] } },
    { $set: { status: "superseded" } },
  );
  for (const deviceId of announcement.deviceIds) {
    await DeviceModel.updateOne({ deviceId }, { $unset: { [`desired.announcements.${announcementId}`]: 1 } });
    await enqueueCommand(deviceId, "announce.clear", { announcementId });
  }
  await recordAudit(actor, "announcement.cancel", { type: "announcement", id: announcementId });
  return announcement;
}

/** Per device delivery of one announcement, from the outbox. */
export async function deliveryOf(announcementId: string, deviceIds: string[], type: "announce.show" | "audio.play") {
  const commands = await CommandModel.find({ type, "payload.announcementId": announcementId }).lean();
  const byDevice = new Map(commands.map((c) => [c.deviceId, c.status]));
  const devices = await DeviceModel.find({ deviceId: { $in: deviceIds } }, { deviceId: 1, name: 1 }).lean();
  return devices.map((d) => ({ deviceId: d.deviceId, name: d.name || d.deviceId, delivery: byDevice.get(d.deviceId) ?? "pending" }));
}
