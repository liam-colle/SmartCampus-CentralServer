import { Schema, model } from "mongoose";

/**
 * The link to a ctOS server. ctOS reads the campus and acts on it through this link and nothing else, so a link is its own
 * kind of credential and not an API key: API keys are kept away from devices, commands and emergencies on purpose (see
 * auth/apiKeyScopes.ts), and this is the one place where an outside system is trusted with them. Only the hash of the secret
 * is stored: it is shown once, when the link is made.
 */
const ctosLinkSchema = new Schema(
  {
    linkId: { type: String, required: true, unique: true },
    name: { type: String, required: true, trim: true },
    secretHash: { type: String, required: true },
    // First characters of the whole token, to tell links apart in a list.
    prefix: { type: String, required: true },
    // What it may do. Starting an emergency is its own switch, off unless the administrator turns it on.
    mayStartEmergencies: { type: Boolean, default: false },
    createdById: { type: String, required: true },
    createdByName: { type: String, required: true },
    revokedAt: { type: Date },
    revokedByName: { type: String },
    lastUsedAt: { type: Date },
    lastUsedIp: { type: String },
    useCount: { type: Number, default: 0 },
  },
  { timestamps: true },
);

export const CtosLinkModel = model("CtosLink", ctosLinkSchema);

export const ctosLinkDto = (l: InstanceType<typeof CtosLinkModel>) => ({
  id: l.linkId,
  name: l.name,
  prefix: l.prefix,
  mayStartEmergencies: l.mayStartEmergencies,
  state: l.revokedAt ? "revoked" : "active",
  createdBy: l.createdByName,
  createdAt: l.createdAt,
  revokedAt: l.revokedAt ?? null,
  revokedBy: l.revokedByName ?? null,
  lastUsedAt: l.lastUsedAt ?? null,
  lastUsedIp: l.lastUsedIp ?? null,
  useCount: l.useCount,
});
