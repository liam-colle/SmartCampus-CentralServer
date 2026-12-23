import { config } from "../config.js";
import { epitechMy } from "./plugins/epitechMy.js";
import { epitechMyApi } from "./plugins/epitechMyApi.js";
import type { PortalPlugin } from "./types.js";

/**
 * The portals the server can talk to. Adding one is a file in `plugins/` and a line here; nothing else knows which exist.
 * (Typed loosely on purpose: each plugin keeps its own settings type, the registry only needs to run them.)
 */
const PLUGINS: PortalPlugin<never>[] = [epitechMyApi as PortalPlugin<never>, epitechMy as PortalPlugin<never>];

export const listPlugins = () => PLUGINS as readonly PortalPlugin<never>[];
export const getPlugin = (id: string) => PLUGINS.find((p) => p.id === id) as PortalPlugin<Record<string, unknown>> | undefined;
export const PLUGIN_IDS = PLUGINS.map((p) => p.id) as [string, ...string[]];

/**
 * A plugin can stay in the code and be switched off on a server (`DISABLED_PLUGINS`). A disabled plugin offers nothing new, and its
 * existing integrations are neither read by the timer nor on request, so nothing it brought is touched until it is back on.
 */
export const isPluginDisabled = (id: string) => config.DISABLED_PLUGINS.includes(id);
