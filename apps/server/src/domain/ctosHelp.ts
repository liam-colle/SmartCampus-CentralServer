import { CTOS_REQUEST_KINDS, CTOS_REQUEST_LIMITS, type CtosHelp } from "@smartcampus/protocol";
import { CtosLinkModel } from "../models/ctosLink.js";
import { DeviceModel } from "../models/device.js";
import { RoomModel } from "../models/room.js";
import { enqueueCommand } from "./commands.js";
import { isCtosEnabled } from "./ctosLink.js";

/**
 * What door units offer their visitors from ctOS. Present only while the integration is on and at least one ctOS link exists, so
 * a campus that does not use ctOS (or has not finished linking it) shows nothing of it on its doors.
 */
export async function ctosHelpOffer(): Promise<CtosHelp | null> {
  if (!(await isCtosEnabled())) return null;
  if (!(await CtosLinkModel.exists({ revokedAt: { $exists: false } }))) return null;
  const rooms = await RoomModel.find({}, { code: 1, name: 1, floor: 1 }).sort({ floor: 1, code: 1 }).limit(CTOS_REQUEST_LIMITS.places).lean();
  return {
    kinds: [...CTOS_REQUEST_KINDS],
    places: rooms.map((r) => ({ id: String(r._id), label: (r.name && r.name !== r.code ? `${r.code} · ${r.name}` : r.code).slice(0, CTOS_REQUEST_LIMITS.label) })),
  };
}

/**
 * Tells every door unit what it may offer, but only those whose last word differs, so the timer costs nothing when nothing changed.
 * Called when ctOS is turned on or off, when a link is made or revoked, and on the periodic refresh (rooms come and go).
 */
export async function refreshCtosHelp(): Promise<number> {
  const offer = await ctosHelpOffer();
  const wanted = JSON.stringify(offer);
  let sent = 0;
  for (const device of await DeviceModel.find({ type: "door", status: "active" }, { deviceId: 1, desired: 1 })) {
    const have = (device.desired as { ctosHelp?: unknown } | undefined)?.ctosHelp ?? null;
    if (JSON.stringify(have) === wanted) continue;
    await enqueueCommand(device.deviceId, "ctos.help.set", { help: offer }, 3600).then(() => sent++, () => undefined);
  }
  return sent;
}
