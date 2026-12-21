import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../auth/middleware.js";
import { refreshAccessCaches } from "../domain/accessCache.js";
import { accessRuleInput, createRule, deleteRule, replaceRule } from "../domain/accessRules.js";
import { config } from "../config.js";
import { registry } from "../gateway/registry.js";
import { toCsv } from "../lib/csvWrite.js";
import { objectId, pagination } from "../lib/http.js";
import { AccessEventModel, accessEventDto } from "../models/accessEvent.js";
import { AccessRuleModel, accessRuleDto } from "../models/accessRule.js";
import { DeviceModel } from "../models/device.js";

/** Most rows in one export: a spreadsheet stays usable, and the dates narrow it down. */
const MAX_EXPORT_ROWS = 10_000;

/** Access control: rules, access points and the journal of passages. Admins and operators. */
export const accessRouter = Router();
accessRouter.use(requireRole("admin", "operator"));

accessRouter.get("/rules", async (req, res) => {
  const { room } = z.object({ room: z.string().optional() }).parse(req.query);
  const rules = await AccessRuleModel.find(room ? { room: objectId(room) } : {}).sort({ createdAt: -1 });
  res.json({ items: rules.map(accessRuleDto) });
});

accessRouter.post("/rules", async (req, res) => {
  const rule = await createRule(accessRuleInput.parse(req.body), req.user!);
  await refreshAccessCaches();
  res.status(201).json(accessRuleDto(rule));
});

accessRouter.put("/rules/:id", async (req, res) => {
  const rule = await replaceRule(String(req.params.id), accessRuleInput.parse(req.body), req.user!);
  await refreshAccessCaches();
  res.json(accessRuleDto(rule));
});

accessRouter.delete("/rules/:id", async (req, res) => {
  await deleteRule(String(req.params.id), req.user!);
  await refreshAccessCaches();
  res.status(204).end();
});

/** The access points and the state of the offline copy each one was last sent. */
accessRouter.get("/points", async (_req, res) => {
  const devices = await DeviceModel.find({ status: "active", $or: [{ type: "access" }, { mode: "access" }] }).sort({ name: 1 });
  res.json({
    cacheHours: config.ACCESS_CACHE_TTL_HOURS,
    items: devices.map((d) => ({
      id: d.deviceId,
      name: d.name,
      type: d.type,
      room: d.room ? String(d.room) : null,
      online: registry.isOnline(d.deviceId),
      cache: d.accessCache ? { issuedAt: d.accessCache.issuedAt, expiresAt: d.accessCache.expiresAt, cards: d.accessCache.cards, omittedCards: d.accessCache.omittedCards } : null,
    })),
  });
});

const eventQuery = z.object({
  room: z.string().optional(),
  device: z.string().max(40).optional(),
  granted: z.enum(["true", "false"]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

/** Shared by the list and the export so both show the same rows. */
function eventFilter(q: z.infer<typeof eventQuery>) {
  return {
    ...(q.room && { room: objectId(q.room) }),
    ...(q.device && { deviceId: q.device }),
    ...(q.granted && { granted: q.granted === "true" }),
    ...((q.from || q.to) && { at: { ...(q.from && { $gte: q.from }), ...(q.to && { $lte: q.to }) } }),
  };
}

accessRouter.get("/events", async (req, res) => {
  const q = eventQuery.merge(pagination).parse(req.query);
  const filter = eventFilter(q);
  const [items, total] = await Promise.all([
    AccessEventModel.find(filter).sort({ at: -1, _id: -1 }).skip((q.page - 1) * q.limit).limit(q.limit),
    AccessEventModel.countDocuments(filter),
  ]);
  res.json({ items: items.map(accessEventDto), total, page: q.page, limit: q.limit });
});

accessRouter.get("/events.csv", async (req, res) => {
  const events = await AccessEventModel.find(eventFilter(eventQuery.parse(req.query))).sort({ at: -1 }).limit(MAX_EXPORT_ROWS);
  const rows = events.map((e) => [e.at, e.deviceName, e.userName ?? "", e.cardUid, e.granted ? "granted" : "refused", e.reason, e.offline ? "offline" : "online"]);
  res
    .type("text/csv; charset=utf-8")
    .set("Content-Disposition", `attachment; filename="smartcampus-passages-${new Date().toISOString().slice(0, 10)}.csv"`)
    .send(toCsv(["when", "door", "person", "card", "outcome", "reason", "decided"], rows));
});
