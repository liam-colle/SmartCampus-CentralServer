import { Router } from "express";
import { z } from "zod";
import { requireAuth, requireRole, requireSession } from "../auth/middleware.js";
import { requireCodeFor } from "../auth/twoFactor.js";
import { refreshCtosHelp } from "../domain/ctosHelp.js";
import { createCtosLink, isCtosEnabled, revokeCtosLink, setCtosEnabled } from "../domain/ctosLink.js";
import { HttpError } from "../lib/errors.js";
import { CtosLinkModel, ctosLinkDto } from "../models/ctosLink.js";
import { UserModel } from "../models/user.js";

/** Where an administrator turns ctOS on and makes and ends the links of ctOS servers. Never open to API keys. */
export const ctosLinkRouter = Router();
ctosLinkRouter.use(requireAuth, requireSession, requireRole("admin"));

/** Both turning it on and making a link hand out access that outlives the session, so both ask for a fresh authenticator code. */
async function requireFreshCode(userId: string, action: string, code: string | undefined) {
  const user = await UserModel.findById(userId);
  if (!user) throw new HttpError(401, "Not authenticated");
  await requireCodeFor(user, action, code);
}

ctosLinkRouter.get("/", async (_req, res) => {
  res.json({ enabled: await isCtosEnabled(), items: (await CtosLinkModel.find().sort({ createdAt: -1 })).map(ctosLinkDto) });
});

const enabledInput = z.object({ enabled: z.boolean(), twoFactorCode: z.string().trim().max(8).optional() }).strict();

ctosLinkRouter.put("/enabled", async (req, res) => {
  const { enabled, twoFactorCode } = enabledInput.parse(req.body);
  if (enabled) await requireFreshCode(req.user!.id, "turn on the ctOS integration", twoFactorCode);
  await setCtosEnabled(enabled, req.user!);
  // The door units offer ctOS only while it is on: tell them now, not at the next refresh.
  await refreshCtosHelp();
  res.json({ enabled });
});

const createInput = z.object({ name: z.string().trim().min(1).max(80), mayStartEmergencies: z.boolean().default(false), twoFactorCode: z.string().trim().max(8).optional() }).strict();

/** The token is in this answer and nowhere else, ever. */
ctosLinkRouter.post("/", async (req, res) => {
  const { twoFactorCode, ...input } = createInput.parse(req.body);
  await requireFreshCode(req.user!.id, "create a ctOS link", twoFactorCode);
  const { link, token } = await createCtosLink(input, req.user!);
  await refreshCtosHelp();
  res.status(201).json({ ...ctosLinkDto(link), token });
});

ctosLinkRouter.delete("/:id", async (req, res) => {
  await revokeCtosLink(String(req.params.id), req.user!);
  await refreshCtosHelp();
  res.status(204).end();
});
