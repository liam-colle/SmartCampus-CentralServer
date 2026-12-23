import { fingerprint, loadPublicKey } from "@smartcampus/handshake";
import { CloseCode, deviceTypeSpec, ulid } from "@smartcampus/protocol";
import { config } from "../config.js";
import { ctosHelpOffer } from "./ctosHelp.js";
import { HttpError } from "../lib/errors.js";
import { settingsOf } from "./deviceTypes.js";
import { DeviceModel, requestDto, type DeviceDoc, type DeviceType } from "../models/device.js";
import type { Role } from "../models/user.js";
import { consoleBus } from "../gateway/consoleBus.js";
import { registry } from "../gateway/registry.js";

/** A denied request is remembered this long, so the same key cannot keep re-asking. */
const DENIED_RETENTION_MS = 60 * 60_000;

/**
 * Step 1, called by the device on first boot. It sends only its PUBLIC key (the private key never
 * leaves it) and waits. The request shows up in the console, where an admin approves or denies it.
 * Asking again with the same key while the request is pending returns the same request, so a device
 * that lost the response can simply retry.
 */
export async function requestEnrollment(input: {
  publicKey: string;
  type: DeviceType;
  name?: string;
  ip?: string;
  userAgent?: string;
}) {
  let fp: string;
  try {
    loadPublicKey(input.publicKey);
    fp = fingerprint(input.publicKey);
  } catch {
    throw new HttpError(400, "publicKey must be an ECDSA P-256 SPKI public key (base64 DER)");
  }

  const now = new Date();
  const existing = await DeviceModel.findOne({ fingerprint: fp });
  if (existing) {
    const expired = existing.enrollExpiresAt && existing.enrollExpiresAt <= now;
    if (existing.status === "pending" && !expired) {
      return { deviceId: existing.deviceId, fingerprint: fp, expiresAt: existing.enrollExpiresAt! };
    }
    if (existing.status === "denied" && !expired) throw new HttpError(403, "This request was denied");
    if (existing.status === "active" || existing.status === "revoked") {
      throw new HttpError(409, "This key is already enrolled. Generate a new key pair to enroll again.");
    }
    await existing.deleteOne(); // expired request: the same key may ask again
  }

  if (!(await settingsOf(input.type)).enrollmentOpen) throw new HttpError(403, "Connection requests for this kind of device are closed");

  const waiting = await DeviceModel.countDocuments({ status: "pending", enrollExpiresAt: { $gt: now } });
  if (waiting >= config.MAX_PENDING_ENROLLMENTS) throw new HttpError(429, "Too many pending requests, try again later");

  const device = await DeviceModel.create({
    deviceId: ulid(),
    type: input.type,
    name: input.name ?? "",
    publicKey: input.publicKey,
    fingerprint: fp,
    enrollExpiresAt: new Date(now.getTime() + config.ENROLL_REQUEST_TTL_MINUTES * 60_000),
    requestIp: input.ip,
    requestUserAgent: input.userAgent?.slice(0, 200),
  });
  consoleBus.emit("enrollment.requested", requestDto(device));
  return { deviceId: device.deviceId, fingerprint: fp, expiresAt: device.enrollExpiresAt! };
}

/** What a device may learn about its own request (it knows its unguessable id). */
export async function enrollmentStatus(
  deviceId: string,
): Promise<"pending" | "active" | "denied" | "revoked" | "expired" | "unknown"> {
  const d = await DeviceModel.findOne({ deviceId }, { status: 1, enrollExpiresAt: 1 });
  if (!d) return "unknown";
  if ((d.status === "pending" || d.status === "denied") && d.enrollExpiresAt && d.enrollExpiresAt <= new Date()) {
    return d.status === "pending" ? "expired" : "unknown";
  }
  return d.status;
}

export function listPendingRequests() {
  return DeviceModel.find({ status: "pending", enrollExpiresAt: { $gt: new Date() } }).sort({ createdAt: 1 });
}

/** Some kinds of device may only be let in by an administrator (see the device type registry). */
async function assertMayApprove(deviceId: string, role: Role): Promise<void> {
  const request = await DeviceModel.findOne({ deviceId, status: "pending" }, { type: 1 });
  if (request && deviceTypeSpec(request.type as DeviceType).approval === "admins" && role !== "admin") {
    throw new HttpError(403, "Only an administrator may approve this kind of device");
  }
}

/** Step 2a, from the console: the device becomes active and can complete the handshake. */
export async function approveRequest(
  deviceId: string,
  input: { name?: string; room?: string; groups?: string[] },
  approverRole: Role,
): Promise<DeviceDoc> {
  await assertMayApprove(deviceId, approverRole);
  const set: Record<string, unknown> = { status: "active" };
  if (input.name) set.name = input.name;
  if (input.room) set.room = input.room;
  if (input.groups) set.groups = input.groups;

  // Atomic: a request can only be resolved once, and only while it has not expired.
  const device = await DeviceModel.findOneAndUpdate(
    { deviceId, status: "pending", enrollExpiresAt: { $gt: new Date() } },
    { $set: set, $unset: { enrollExpiresAt: 1 } },
    { new: true },
  );
  if (!device) throw new HttpError(404, "Request not found or expired");
  if (!device.name) {
    device.name = device.deviceId;
    await device.save();
  }
  consoleBus.emit("enrollment.resolved", { deviceId, outcome: "approved" });
  return device;
}

/** Step 2b: refuse. The record stays for a while so the same key cannot immediately ask again. */
export async function denyRequest(deviceId: string): Promise<DeviceDoc> {
  const device = await DeviceModel.findOneAndUpdate(
    { deviceId, status: "pending", enrollExpiresAt: { $gt: new Date() } },
    { $set: { status: "denied", enrollExpiresAt: new Date(Date.now() + DENIED_RETENTION_MS) } },
    { new: true },
  );
  if (!device) throw new HttpError(404, "Request not found or expired");
  consoleBus.emit("enrollment.resolved", { deviceId, outcome: "denied" });
  return device;
}

/** Closes the live socket immediately; later handshakes are refused because the device is not active. */
export async function revokeDevice(deviceId: string): Promise<DeviceDoc> {
  const device = await DeviceModel.findOneAndUpdate(
    { deviceId },
    { status: "revoked", $unset: { enrollExpiresAt: 1 } },
    { new: true },
  );
  if (!device) throw new HttpError(404, "Device not found");
  registry.get(deviceId)?.close(CloseCode.Revoked, "revoked");
  return device;
}

/** Public key used to verify the handshake. Only active devices can authenticate. */
export async function activePublicKey(deviceId: string): Promise<string | null> {
  const d = await DeviceModel.findOne({ deviceId, status: "active" }, { publicKey: 1 });
  return d?.publicKey ?? null;
}

/** The full desired state sent on connection. Announcements and registration windows that already expired are left out. */
export async function desiredState(deviceId: string): Promise<Record<string, unknown>> {
  const d = await DeviceModel.findOne({ deviceId }, { desired: 1, type: 1 });
  const desired = { ...((d?.desired as Record<string, unknown> | undefined) ?? {}) };
  const announcements = desired.announcements as Record<string, { expiresAt?: number }> | undefined;
  if (announcements) {
    const now = Date.now();
    desired.announcements = Object.fromEntries(
      Object.entries(announcements).filter(([, a]) => a.expiresAt === undefined || a.expiresAt > now),
    );
  }
  // A ctOS screen that ran out while the device was away is not shown on its return.
  const ctosScreen = desired.ctosScreen as { expiresAt?: number } | null | undefined;
  if (ctosScreen?.expiresAt !== undefined && ctosScreen.expiresAt <= Date.now()) desired.ctosScreen = null;
  // A reader that was offline when its registration window closed must not wake up in that mode.
  const registration = desired.registration as { expiresAt?: number } | null | undefined;
  if (registration?.expiresAt !== undefined && registration.expiresAt <= Date.now()) desired.registration = null;
  // What ctOS offers a door is read now, so a door that joins after ctOS was switched on does not wait for the next refresh.
  if (d?.type === "door") desired.ctosHelp = await ctosHelpOffer();
  // The language of the campus, so terminals speak it without being set up one by one.
  desired.locale = config.DEFAULT_LOCALE;
  return desired;
}

/** Merges into the desired state (the digital twin target). */
export async function patchDesired(deviceId: string, patch: Record<string, unknown>): Promise<void> {
  const set = Object.fromEntries(Object.entries(patch).map(([k, v]) => [`desired.${k}`, v]));
  await DeviceModel.updateOne({ deviceId }, { $set: set });
}

export async function recordReport(
  deviceId: string,
  state: Record<string, unknown>,
  telemetry?: Record<string, unknown>,
): Promise<void> {
  await DeviceModel.updateOne(
    { deviceId },
    { $set: { reported: state, ...(telemetry && { telemetry }), lastSeenAt: new Date() } },
  );
  consoleBus.emit("device.reported", { deviceId });
}

export async function touchLastSeen(deviceId: string): Promise<void> {
  await DeviceModel.updateOne({ deviceId }, { $set: { lastSeenAt: new Date() } });
}
