import { DEVICE_TYPES } from "@smartcampus/protocol";
import { Schema, model } from "mongoose";

/** What an administrator tuned for one kind of device. A kind without a document keeps the defaults. */
const deviceTypeSettingsSchema = new Schema(
  {
    type: { type: String, enum: DEVICE_TYPES, required: true, unique: true },
    /** False: new connection requests of this kind are refused. Devices already enrolled keep working. */
    enrollmentOpen: { type: Boolean, default: true, required: true },
    /** Seconds offline before the alert. Null: the server default. 0: never alert for this kind. */
    offlineAlertSeconds: { type: Number, default: null },
  },
  { timestamps: true },
);

export const DeviceTypeSettingsModel = model("DeviceTypeSettings", deviceTypeSettingsSchema);
