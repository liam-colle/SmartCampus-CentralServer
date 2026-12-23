import type { FilterQuery } from "mongoose";
import { recordAudit } from "../lib/audit.js";
import { AccessRuleModel } from "../models/accessRule.js";
import { CampusEventModel } from "../models/campusEvent.js";
import { DeviceModel } from "../models/device.js";
import { ReservationModel } from "../models/reservation.js";
import { RoomModel } from "../models/room.js";
import { RoomStatusChangeModel } from "../models/roomStatusChange.js";
import type { PublicUser } from "../models/user.js";
import { refreshAccessCaches } from "./accessCache.js";
import { notifyFacultyChanged } from "./faculty.js";
import { refreshAllDoorReservations } from "./reservations.js";

export interface RemovalSummary {
  rooms: number;
  devicesUnlinked: number;
  reservations: number;
  statusChanges: number;
  accessRules: number;
}

/**
 * Deletes rooms and everything that only makes sense with them: the reservations and status history of the room, the access rules
 * that opened it, and the link from the screens that showed it (they stay, with no room, until someone assigns one). Events read
 * from a portal only lose the room: they stay, and match again when a room with that name comes back. The passage journal is kept
 * as it is, since it is a record of what happened.
 */
export async function removeRooms(filter: FilterQuery<unknown>, actor: Pick<PublicUser, "id" | "name"> | null): Promise<RemovalSummary> {
  const ids = (await RoomModel.find(filter, { _id: 1 })).map((r) => r._id);
  const summary: RemovalSummary = { rooms: 0, devicesUnlinked: 0, reservations: 0, statusChanges: 0, accessRules: 0 };
  if (ids.length === 0) return summary;
  summary.devicesUnlinked = (await DeviceModel.updateMany({ room: { $in: ids } }, { $unset: { room: 1 } })).modifiedCount;
  summary.reservations = (await ReservationModel.deleteMany({ room: { $in: ids } })).deletedCount;
  summary.statusChanges = (await RoomStatusChangeModel.deleteMany({ room: { $in: ids } })).deletedCount;
  summary.accessRules = (await AccessRuleModel.deleteMany({ room: { $in: ids } })).deletedCount;
  await CampusEventModel.updateMany({ rooms: { $in: ids } }, { $pull: { rooms: { $in: ids } } });
  summary.rooms = (await RoomModel.deleteMany({ _id: { $in: ids } })).deletedCount;
  await recordAudit(actor, "room.delete", { type: "room", id: ids.length === 1 ? String(ids[0]) : "many" }, { ...summary });
  // What the screens and readers hold was built from those rooms.
  await refreshAllDoorReservations().catch((err) => console.error("door refresh failed", err instanceof Error ? err.message : err));
  await refreshAccessCaches().catch((err) => console.error("access refresh failed", err instanceof Error ? err.message : err));
  await notifyFacultyChanged();
  return summary;
}
