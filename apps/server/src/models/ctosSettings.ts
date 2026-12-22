import { Schema, model } from "mongoose";

/** One document: whether the ctOS integration is on. Without it the endpoints of ctOS answer nothing, whatever links exist. */
const ctosSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    enabled: { type: Boolean, default: false },
    changedByName: { type: String },
    changedAt: { type: Date },
  },
  { timestamps: true },
);

export const CtosSettingsModel = model("CtosSettings", ctosSettingsSchema);
