import { Schema, model, type HydratedDocument, type InferSchemaType } from "mongoose";
import { GROUPS } from "./user.js";

/** Who may open a room's door, and when. The subject is one person or everyone of a group. */
const accessRuleSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    room: { type: Schema.Types.ObjectId, ref: "Room", required: true, index: true },
    user: { type: Schema.Types.ObjectId, ref: "User" },
    group: { type: String, enum: GROUPS },
    days: { type: [Number], required: true },
    // Wall-clock hours in the campus time zone. Equal values: the whole day.
    from: { type: String, required: true },
    to: { type: String, required: true },
    validFrom: { type: Date },
    validUntil: { type: Date },
    enabled: { type: Boolean, default: true, required: true },
    createdByName: { type: String, required: true },
  },
  { timestamps: true },
);

export type AccessRuleDoc = HydratedDocument<InferSchemaType<typeof accessRuleSchema>>;
export const AccessRuleModel = model("AccessRule", accessRuleSchema);

export const accessRuleDto = (r: AccessRuleDoc) => ({
  id: r.id as string,
  name: r.name,
  room: String(r.room),
  user: r.user ? String(r.user) : null,
  group: r.group ?? null,
  days: r.days,
  from: r.from,
  to: r.to,
  validFrom: r.validFrom ?? null,
  validUntil: r.validUntil ?? null,
  enabled: r.enabled,
  createdBy: r.createdByName,
});
