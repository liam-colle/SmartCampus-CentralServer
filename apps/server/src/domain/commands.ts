import { CTOS_SCREEN_LIMITS, isCommandType, parseServerMessage, buildMessage, ulid, type CommandType } from "@smartcampus/protocol";
import { HttpError } from "../lib/errors.js";
import { registry } from "../gateway/registry.js";
import { CommandModel } from "../models/command.js";
import { DeviceModel } from "../models/device.js";
import { desiredState, patchDesired } from "./devices.js";

const DEFAULT_TTL_SECONDS = 3600;

/** Commands that set a lasting state: only the newest one matters, older unacknowledged ones are dropped. */
const STATE_COMMAND_TYPES: readonly CommandType[] = [
  "room.status.set",
  "room.info.set",
  "display.config.set",
  "theme.set",
  "faculty.config.set",
  // A snapshot: only the newest is true. It is rebuilt on every connection instead of kept in the twin (see domain/faculty.ts).
  "faculty.content.set",
  "carousel.set",
  "reservations.set",
  "audio.settings.set",
  "registration.mode.set",
  "ctos.help.set",
  "access.acl.sync",
  "door.mode.set",
];

/** An emergency start and its end replace one another: only the newest of the two is still true. */
const EMERGENCY_COMMAND_TYPES: readonly CommandType[] = ["emergency.set", "emergency.clear"];

/** A ctOS screen and what is drawn on it: a new screen or its end replaces the older ones, a stroke only adds to them. */
const CTOS_SCREEN_COMMAND_TYPES: readonly CommandType[] = ["ctos.screen.set", "ctos.screen.draw", "ctos.screen.clear"];

/**
 * Queues a command for a device (outbox) and delivers it right away if the device is online.
 * Offline devices get it on reconnection, as long as it has not expired.
 */
export async function enqueueCommand(
  deviceId: string,
  type: string,
  payload: unknown,
  ttlSeconds = DEFAULT_TTL_SECONDS,
) {
  if (!isCommandType(type)) throw new HttpError(400, `Unknown command type "${type}"`);
  if (!(await DeviceModel.exists({ deviceId, status: "active" }))) throw new HttpError(404, "Active device not found");

  // Validate with the same schema the device will use, so a bad command never reaches the outbox.
  const probe = parseServerMessage(JSON.stringify(buildMessage({ type, payload } as never, 1)));
  if (!probe.ok) throw new HttpError(400, probe.error);

  const replaced = (EMERGENCY_COMMAND_TYPES as readonly string[]).includes(type)
    ? EMERGENCY_COMMAND_TYPES
    : type === "ctos.screen.set" || type === "ctos.screen.clear"
      ? CTOS_SCREEN_COMMAND_TYPES
      : (STATE_COMMAND_TYPES as readonly string[]).includes(type)
        ? [type]
        : [];
  if (replaced.length) {
    // Why: a device that was offline for an hour should not replay forty status flips, only the last.
    await CommandModel.updateMany({ deviceId, type: { $in: replaced }, status: { $in: ["pending", "sent"] } }, { $set: { status: "superseded" } });
  }

  const command = await CommandModel.create({
    commandId: ulid(),
    deviceId,
    type,
    payload: probe.message.payload,
    expiresAt: new Date(Date.now() + ttlSeconds * 1000),
  });

  await updateDesiredFor(deviceId, type, probe.message.payload as Record<string, unknown>);
  void registry.get(deviceId)?.flush().catch((err) => console.error("flush failed", err));
  return command;
}

/** Commands that describe lasting state also update the digital twin target. */
async function updateDesiredFor(deviceId: string, type: CommandType, payload: Record<string, unknown>) {
  if (type === "room.status.set") await patchDesired(deviceId, { roomStatus: payload });
  else if (type === "room.info.set") await patchDesired(deviceId, { room: payload });
  else if (type === "display.config.set") await patchDesired(deviceId, { displayConfig: payload.config });
  else if (type === "theme.set") await patchDesired(deviceId, { theme: payload.theme });
  else if (type === "faculty.config.set") await patchDesired(deviceId, { facultyConfig: payload.config });
  else if (type === "reservations.set") await patchDesired(deviceId, { reservations: payload });
  else if (type === "audio.settings.set") await patchDesired(deviceId, { audioSettings: payload });
  else if (type === "registration.mode.set") await patchDesired(deviceId, { registration: payload.active ? payload : null });
  else if (type === "emergency.set") await patchDesired(deviceId, { emergency: payload });
  else if (type === "emergency.clear") await patchDesired(deviceId, { emergency: null });
  else if (type === "ctos.help.set") await patchDesired(deviceId, { ctosHelp: payload.help });
  else if (type === "ctos.screen.set") await patchDesired(deviceId, { ctosScreen: payload });
  else if (type === "ctos.screen.clear") await patchDesired(deviceId, { ctosScreen: null });
  else if (type === "ctos.screen.draw") await drawOnDesired(deviceId, payload);
}

/** Strokes are part of the twin too, so a screen that reconnects gets the drawing and not a blank page. */
async function drawOnDesired(deviceId: string, payload: Record<string, unknown>) {
  const current = (await desiredState(deviceId)).ctosScreen as { screenId?: string; strokes?: unknown[] } | null | undefined;
  if (!current || current.screenId !== payload.screenId) return;
  const added = (payload.strokes as unknown[]) ?? [];
  const strokes = [...(payload.clear ? [] : (current.strokes ?? [])), ...added].slice(-CTOS_SCREEN_LIMITS.strokesPerScreen);
  await patchDesired(deviceId, { ctosScreen: { ...current, strokes } });
}

/** Unacknowledged, unexpired commands in creation order: what a (re)connecting device must receive. */
export function pendingCommands(deviceId: string) {
  return CommandModel.find({
    deviceId,
    status: { $in: ["pending", "sent"] },
    expiresAt: { $gt: new Date() },
  }).sort({ commandId: 1 });
}

export const markSent = (commandId: string) =>
  CommandModel.updateOne({ commandId }, { $set: { status: "sent", sentAt: new Date() }, $inc: { attempts: 1 } });

/** `deviceId` is checked so a device can only acknowledge its own commands. */
export const markAcked = (deviceId: string, commandId: string) =>
  CommandModel.updateOne({ deviceId, commandId }, { $set: { status: "acked", ackedAt: new Date() } });

export const markNacked = (deviceId: string, commandId: string, reason: string) =>
  CommandModel.updateOne({ deviceId, commandId }, { $set: { status: "nacked", nackReason: reason } });

export const recentCommands = (deviceId: string, limit = 50) =>
  CommandModel.find({ deviceId }).sort({ commandId: -1 }).limit(limit).lean();
