import type { Request } from "express";
import { config } from "../config.js";
import { translateMessageFr } from "./messages.fr.js";

export const LOCALES = ["en", "fr"] as const;
export type Locale = (typeof LOCALES)[number];

const isLocale = (value: string): value is Locale => (LOCALES as readonly string[]).includes(value);

/**
 * The language a request wants: what the console says it shows (`X-Locale`), else the server's language (`DEFAULT_LOCALE`). The
 * browser's own preference is not used: a person who wants another language picks it in the console, which then says so.
 */
export function localeOf(req: Pick<Request, "get">): Locale {
  const explicit = req.get("x-locale")?.trim().toLowerCase();
  return explicit && isLocale(explicit) ? explicit : config.DEFAULT_LOCALE;
}

/** A message in the language asked for; English is what the code writes. */
export const translate = (message: string, locale: Locale): string => (locale === "fr" ? translateMessageFr(message) : message);
