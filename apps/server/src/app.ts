import path from "node:path";
import cookieParser from "cookie-parser";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import { ZodError } from "zod";
import { attachUser, enforceAdminTwoFactor, sameOriginGuard } from "./auth/middleware.js";
import { config, isProd } from "./config.js";
import { HttpError } from "./lib/errors.js";
import { localeOf, translate } from "./lib/i18n.js";
import { accessRouter } from "./routes/access.js";
import { announcementTemplatesRouter } from "./routes/announcementTemplates.js";
import { announcementsRouter } from "./routes/announcements.js";
import { auditRouter } from "./routes/audit.js";
import { apiKeysRouter } from "./routes/apiKeys.js";
import { assetsRouter } from "./routes/assets.js";
import { authRouter } from "./routes/auth.js";
import { ctosRouter } from "./routes/ctos.js";
import { ctosLinkRouter } from "./routes/ctosLink.js";
import { cardRegistrationRouter } from "./routes/cardRegistration.js";
import { buildingsRouter } from "./routes/buildings.js";
import { devicesRouter, enrollRouter } from "./routes/devices.js";
import { deviceTypesRouter } from "./routes/deviceTypes.js";
import { emergenciesRouter } from "./routes/emergencies.js";
import { facultyRouter } from "./routes/faculty.js";
import { importRouter } from "./routes/import.js";
import { integrationsRouter } from "./routes/integrations.js";
import { intercomRouter } from "./routes/intercom.js";
import { messagesRouter } from "./routes/messages.js";
import { reservationsRouter } from "./routes/reservations.js";
import { schedulesRouter } from "./routes/schedules.js";
import { serverKeyRouter } from "./routes/serverKey.js";
import { roomStatusesRouter } from "./routes/roomStatuses.js";
import { roomsRouter } from "./routes/rooms.js";
import { statsRouter } from "./routes/stats.js";
import { studentsRouter } from "./routes/students.js";
import { themesRouter } from "./routes/themes.js";
import { usersRouter } from "./routes/users.js";

const isBodyParserError = (err: unknown): err is { status: number } =>
  typeof err === "object" && err !== null && "type" in err && typeof (err as { type: unknown }).type === "string" &&
  String((err as { type: string }).type).startsWith("entity.") && typeof (err as { status?: unknown }).status === "number";

/** `serverPublicKey` is what devices pin; when it is not given, the server-key endpoint is not served. */
export function createApp(options: { serverPublicKey?: string } = {}) {
  const app = express();

  if (config.TRUST_PROXY) app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: true,
        // Don't force https for plain-http deployments (e.g. localhost).
        directives: { "upgrade-insecure-requests": null },
      },
    }),
  );
  // A spoken announcement of ctOS carries its audio in the body, a few hundred kilobytes, so its route alone may take more. It is
  // read here, before the general limit, which only checks a body that was not read yet.
  app.use("/api/ctos/announcements", express.json({ limit: "6mb" }));
  // Pictures of the live screens come in batches, one for each screen that shows the same camera.
  app.use("/api/ctos/frames", express.json({ limit: "8mb" }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // --- API ---
  const api = express.Router();
  // A ctOS server has its own credential, so its calls are handled before sessions and API keys are looked at.
  api.use("/ctos", ctosRouter);
  api.use(sameOriginGuard);
  api.use(attachUser);
  api.use(enforceAdminTwoFactor);

  api.get("/health", (_req, res) => {
    const dbUp = mongoose.connection.readyState === 1;
    res.status(dbUp ? 200 : 503).json({ status: dbUp ? "ok" : "degraded", db: dbUp });
  });
  api.use("/auth", authRouter);
  if (options.serverPublicKey) api.use("/server-key", serverKeyRouter(options.serverPublicKey));
  api.use("/enroll", enrollRouter);
  api.use("/devices", devicesRouter);
  api.use("/device-types", deviceTypesRouter);
  api.use("/buildings", buildingsRouter);
  api.use("/access", accessRouter);
  api.use("/announcements", announcementsRouter);
  api.use("/announcement-templates", announcementTemplatesRouter);
  api.use("/schedules", schedulesRouter);
  api.use("/faculty", facultyRouter);
  api.use("/reservations", reservationsRouter);
  api.use("/assets", assetsRouter);
  api.use("/emergencies", emergenciesRouter);
  api.use("/intercom", intercomRouter);
  api.use("/integrations", integrationsRouter);
  api.use("/messages", messagesRouter);
  api.use("/audit", auditRouter);
  api.use("/stats", statsRouter);
  api.use("/rooms", roomsRouter);
  api.use("/room-statuses", roomStatusesRouter);
  api.use("/api-keys", apiKeysRouter);
  api.use("/ctos-link", ctosLinkRouter);
  api.use("/themes", themesRouter);
  api.use("/users", usersRouter);
  api.use("/students", studentsRouter);
  api.use("/card-registration", cardRegistrationRouter);
  api.use("/import", importRouter);
  api.use((_req, _res, next) => next(new HttpError(404, "Not found")));

  app.use("/api", api);

  // --- Frontend (production: the built SPA is served by this same process) ---
  if (isProd) {
    const staticDir = path.resolve(config.STATIC_DIR);
    app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET") return next();
      res.sendFile(path.join(staticDir, "index.html"));
    });
  }

  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    const say = (message: string) => translate(message, localeOf(req));
    if (err instanceof ZodError) {
      const first = err.issues[0];
      const where = first?.path.join(".");
      res.status(400).json({
        error: say(first ? `${where ? where + ": " : ""}${first.message}` : "Invalid request"),
        details: err.flatten().fieldErrors,
      });
    } else if (typeof err === "object" && err && "code" in err && err.code === 11000) {
      res.status(409).json({ error: say("An entry with the same unique value already exists") });
    } else if (isBodyParserError(err)) {
      // Why: body-parser throws http-errors (e.g. 413 for an oversized upload) that must not turn into a 500.
      res.status(err.status).json({ error: say(err.status === 413 ? "The request body is too large" : "Invalid request body") });
    } else if (err instanceof HttpError) {
      res.status(err.status).json({ error: say(err.message), ...(err.code && { code: err.code }) });
    } else {
      console.error(err);
      res.status(500).json({ error: say("Internal server error") });
    }
  };
  app.use(onError);

  return app;
}
