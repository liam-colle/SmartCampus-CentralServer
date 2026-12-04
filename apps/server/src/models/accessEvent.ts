import { ACCESS_REASONS } from "@smartcampus/protocol";
import { Schema, model, type HydratedDocument, type InferSchemaType } from "mongoose";
import { config } from "../config.js";

/** One passage, granted or refused. Personal data, so it is removed after `ACCESS_LOG_RETENTION_DAYS`. */
const accessEventSchema = new Schema({
  // ULID of the passage. A door sends the same one again until acknowledged, which must not add a line.
  eventId: { type: String, required: true },
  deviceId: { type: String, required: true },
  deviceName: { type: String, default: "" },
  room: { type: Schema.Types.ObjectId, ref: "Room" },
  cardUid: { type: String, required: true },
  userId: { type: Schema.Types.ObjectId, ref: "User" },
  userName: { type: String },
  granted: { type: Boolean, required: true },
  reason: { type: String, enum: ACCESS_REASONS, required: true },
  // Decided by the door alone, while the server was out of reach: the server only records it.
  offline: { type: Boolean, default: false, required: true },
  at: { type: Date, required: true },
  receivedAt: { type: Date, default: () => new Date(), required: true },
});

accessEventSchema.index({ deviceId: 1, eventId: 1 }, { unique: true });
accessEventSchema.index({ at: -1 });
accessEventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: config.ACCESS_LOG_RETENTION_DAYS * 86_400 });

export type AccessEventDoc = HydratedDocument<InferSchemaType<typeof accessEventSchema>>;
export const AccessEventModel = model("AccessEvent", accessEventSchema);

export const accessEventDto = (e: AccessEventDoc) => ({
  id: e.eventId,
  deviceId: e.deviceId,
  deviceName: e.deviceName,
  room: e.room ? String(e.room) : null,
  cardUid: e.cardUid,
  userName: e.userName ?? null,
  granted: e.granted,
  reason: e.reason,
  offline: e.offline,
  at: e.at,
});
