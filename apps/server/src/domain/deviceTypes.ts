import { DEVICE_TYPES, deviceTypeSpec, type DeviceType } from "@smartcampus/protocol";
import { recordAudit } from "../lib/audit.js";
import { DeviceModel } from "../models/device.js";
import { DeviceTypeSettingsModel } from "../models/deviceTypeSettings.js";
import type { PublicUser } from "../models/user.js";

type Actor = Pick<PublicUser, "id" | "name">;

export interface TypeSettings {
  enrollmentOpen: boolean;
  offlineAlertSeconds: number | null;
}

const DEFAULT_SETTINGS: TypeSettings = { enrollmentOpen: true, offlineAlertSeconds: null };

export async function settingsOf(type: DeviceType): Promise<TypeSettings> {
  const stored = await DeviceTypeSettingsModel.findOne({ type }).lean();
  if (!stored) return DEFAULT_SETTINGS;
  return { enrollmentOpen: stored.enrollmentOpen, offlineAlertSeconds: stored.offlineAlertSeconds ?? null };
}

/** The registry with what was tuned and a count of devices, for the console. */
export async function describeDeviceTypes() {
  return Promise.all(
    DEVICE_TYPES.map(async (type) => ({
      type,
      ...deviceTypeSpec(type),
      ...(await settingsOf(type)),
      deviceCount: await DeviceModel.countDocuments({ type, status: "active" }),
    })),
  );
}

export async function updateTypeSettings(type: DeviceType, changes: Partial<TypeSettings>, actor: Actor): Promise<TypeSettings> {
  await DeviceTypeSettingsModel.updateOne({ type }, { $set: changes }, { upsert: true });
  await recordAudit(actor, "device-type.update", { type: "device-type", id: type }, changes);
  return settingsOf(type);
}

/** How long a device may stay offline before the alert, in milliseconds. 0 means this kind never raises one. */
export async function offlineGraceMs(deviceId: string, defaultMs: number): Promise<number> {
  const device = await DeviceModel.findOne({ deviceId }, { type: 1 }).lean();
  if (!device) return defaultMs;
  const { offlineAlertSeconds } = await settingsOf(device.type as DeviceType);
  return offlineAlertSeconds === null ? defaultMs : offlineAlertSeconds * 1000;
}
