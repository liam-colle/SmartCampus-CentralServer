import { hasCapability, type DoorMode } from "@smartcampus/protocol";

/** Whether a card presented to this device is a request to pass: an access unit, or a door unit switched to access control. */
export function isAccessPoint(device: { type: string; mode?: string | null }): boolean {
  if (!hasCapability(device.type, "access")) return false;
  return device.type !== "door" || device.mode === ("access" satisfies DoorMode);
}
