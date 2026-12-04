import type { DoorMode } from "@smartcampus/protocol";
import { recordAudit } from "../lib/audit.js";
import { HttpError } from "../lib/errors.js";
import { DeviceModel, type DeviceDoc } from "../models/device.js";
import type { PublicUser } from "../models/user.js";
import { pushAccessCache } from "./accessCache.js";
import { enqueueCommand } from "./commands.js";
import { patchDesired } from "./devices.js";

type Actor = Pick<PublicUser, "id" | "name">;

/** A mode change waits a week for a door that is offline. */
const MODE_COMMAND_TTL_SECONDS = 7 * 86_400;

/** Switches a door unit between showing its room and controlling access to it. */
export async function setDoorMode(deviceId: string, mode: DoorMode, actor: Actor): Promise<DeviceDoc> {
  const device = await DeviceModel.findOne({ deviceId, status: "active" });
  if (!device) throw new HttpError(404, "Active device not found");
  if (device.type !== "door") throw new HttpError(400, "Only a door unit can change mode");
  if (mode === "access" && !device.room) throw new HttpError(400, "Link the door unit to a room first: access rules are per room");

  device.mode = mode;
  // Forgotten, so switching back to access control sends a copy again.
  device.accessCache = undefined;
  await device.save();
  await patchDesired(deviceId, { mode });
  await enqueueCommand(deviceId, "door.mode.set", { mode }, MODE_COMMAND_TTL_SECONDS);
  await pushAccessCache(device);
  await recordAudit(actor, "device.mode", { type: "device", id: deviceId }, { mode });
  // Read again: the desired state was changed in the database, not on this copy.
  return (await DeviceModel.findOne({ deviceId }))!;
}
