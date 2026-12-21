import { accessWindow, ACCESS_LIMITS, type AccessWindow } from "@smartcampus/protocol";
import { z } from "zod";
import { recordAudit } from "../lib/audit.js";
import { HttpError } from "../lib/errors.js";
import { objectId } from "../lib/http.js";
import { AccessRuleModel, type AccessRuleDoc } from "../models/accessRule.js";
import { RoomModel } from "../models/room.js";
import { GROUPS, UserModel, type PublicUser } from "../models/user.js";

type Actor = Pick<PublicUser, "id" | "name">;

const timeOfDay = accessWindow.shape.from;

export const accessRuleInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    room: z.string(),
    user: z.string().nullable().default(null),
    group: z.enum(GROUPS).nullable().default(null),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    from: timeOfDay,
    to: timeOfDay,
    validFrom: z.coerce.date().nullable().default(null),
    validUntil: z.coerce.date().nullable().default(null),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine((r) => Boolean(r.user) !== Boolean(r.group), { message: "Choose either a person or a group", path: ["user"] })
  .refine((r) => !r.validFrom || !r.validUntil || r.validUntil > r.validFrom, { message: "The end must be after the start", path: ["validUntil"] });
export type AccessRuleInput = z.infer<typeof accessRuleInput>;

export const rulesOfRoom = (roomId: string) => AccessRuleModel.find({ room: roomId, enabled: true }).sort({ _id: 1 });

/** A stored rule as the window devices and the decision function understand. */
export function windowOf(rule: AccessRuleDoc): AccessWindow {
  return {
    days: [...rule.days],
    from: rule.from,
    to: rule.to,
    ...(rule.validFrom && { validFrom: rule.validFrom.getTime() }),
    ...(rule.validUntil && { validUntil: rule.validUntil.getTime() }),
  };
}

async function assertReferences(input: AccessRuleInput, exceptId?: string): Promise<void> {
  if (!(await RoomModel.exists({ _id: objectId(input.room) }))) throw new HttpError(400, "Unknown room");
  if (input.user && !(await UserModel.exists({ _id: objectId(input.user) }))) throw new HttpError(400, "Unknown person");
  const others = await AccessRuleModel.countDocuments({ room: input.room, ...(exceptId && { _id: { $ne: exceptId } }) });
  // What a door can hold for its offline copy.
  if (others >= ACCESS_LIMITS.rules) throw new HttpError(409, `A room can have at most ${ACCESS_LIMITS.rules} access rules`);
}

const fields = (input: AccessRuleInput) => ({
  ...input,
  days: [...new Set(input.days)].sort(),
  user: input.user ?? undefined,
  group: input.group ?? undefined,
  validFrom: input.validFrom ?? undefined,
  validUntil: input.validUntil ?? undefined,
});

const auditMeta = (rule: AccessRuleDoc) => ({ name: rule.name, room: String(rule.room), subject: rule.group ?? String(rule.user), enabled: rule.enabled });

export async function createRule(input: AccessRuleInput, actor: Actor): Promise<AccessRuleDoc> {
  await assertReferences(input);
  const rule = await AccessRuleModel.create({ ...fields(input), createdByName: actor.name });
  await recordAudit(actor, "access.rule.create", { type: "access-rule", id: rule.id }, auditMeta(rule));
  return rule;
}

export async function replaceRule(id: string, input: AccessRuleInput, actor: Actor): Promise<AccessRuleDoc> {
  const rule = await AccessRuleModel.findById(objectId(id));
  if (!rule) throw new HttpError(404, "Access rule not found");
  await assertReferences(input, rule.id);
  rule.set(fields(input));
  await rule.save();
  await recordAudit(actor, "access.rule.update", { type: "access-rule", id: rule.id }, auditMeta(rule));
  return rule;
}

export async function deleteRule(id: string, actor: Actor): Promise<void> {
  const rule = await AccessRuleModel.findByIdAndDelete(objectId(id));
  if (!rule) throw new HttpError(404, "Access rule not found");
  await recordAudit(actor, "access.rule.delete", { type: "access-rule", id: rule.id }, auditMeta(rule));
}
