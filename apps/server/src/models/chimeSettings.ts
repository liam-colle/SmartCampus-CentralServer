import { Schema, model } from "mongoose";

/** One document: which chime each level plays and how loud. Levels without an entry keep the default. */
const chimeSettingsSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    levels: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, minimize: false },
);

export const ChimeSettingsModel = model("ChimeSettings", chimeSettingsSchema);
