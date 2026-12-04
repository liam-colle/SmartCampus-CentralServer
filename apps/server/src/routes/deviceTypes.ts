import { DEVICE_TYPES } from "@smartcampus/protocol";
import { Router } from "express";
import { z } from "zod";
import { requireRole } from "../auth/middleware.js";
import { describeDeviceTypes, updateTypeSettings } from "../domain/deviceTypes.js";

/** Longest delay before an offline alert: a week. */
const MAX_OFFLINE_ALERT_SECONDS = 7 * 86_400;

/** The kinds of devices and their per-kind settings. Admins and operators read, administrators change. */
export const deviceTypesRouter = Router();
deviceTypesRouter.use(requireRole("admin", "operator"));

deviceTypesRouter.get("/", async (_req, res) => {
  res.json({ items: await describeDeviceTypes() });
});

deviceTypesRouter.patch("/:type", requireRole("admin"), async (req, res) => {
  const type = z.enum(DEVICE_TYPES).parse(req.params.type);
  const changes = z
    .object({ enrollmentOpen: z.boolean(), offlineAlertSeconds: z.number().int().min(0).max(MAX_OFFLINE_ALERT_SECONDS).nullable() })
    .partial()
    .strict()
    .parse(req.body);
  res.json(await updateTypeSettings(type, changes, req.user!));
});
