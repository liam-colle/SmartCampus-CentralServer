import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { localeOf, translate } from "./i18n.js";
import { FR_MESSAGES, translateMessageFr } from "./messages.fr.js";

const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" || name === "node_modules" ? [] : sources(path);
    return path.endsWith(".ts") && !path.endsWith(".test.ts") ? [path] : [];
  });

describe("French messages", () => {
  it("has the French of every plain message the code throws, so a new one cannot be forgotten", () => {
    const missing: string[] = [];
    for (const file of sources(join(import.meta.dirname, ".."))) {
      for (const m of readFileSync(file, "utf8").matchAll(/new HttpError\(\d+,\s*"((?:[^"\\]|\\.)*)"/g)) {
        const text = m[1]!;
        if (!(text in FR_MESSAGES)) missing.push(text);
      }
    }
    expect(missing).toEqual([]);
  });

  it("translates the messages that carry a value", () => {
    expect(translateMessageFr("Too many wrong codes. Try again in 1 minute.")).toBe("Trop de codes erronés. Réessayez dans 1 minute.");
    expect(translateMessageFr("Too many wrong codes. Try again in 15 minutes.")).toBe("Trop de codes erronés. Réessayez dans 15 minutes.");
    expect(translateMessageFr("Enter a code from your authenticator app to start an emergency alert.")).toContain("déclencher une alerte");
    expect(translateMessageFr("name: Required")).toBe("name: Required");
    expect(translateMessageFr("room: Room not found")).toBe("room : Salle introuvable");
  });

  it("leaves what it does not know in English instead of losing it", () => {
    expect(translateMessageFr("Something nobody wrote down")).toBe("Something nobody wrote down");
    expect(translate("Room not found", "en")).toBe("Room not found");
    expect(translate("Room not found", "fr")).toBe("Salle introuvable");
  });

  it("takes the language the console asks for, else the server's", () => {
    const req = (value?: string) => ({ get: (h: string) => (h === "x-locale" ? value : undefined) });
    expect(localeOf(req("fr"))).toBe("fr");
    expect(localeOf(req(undefined))).toBe("en");
    expect(localeOf(req("de"))).toBe("en");
  });
});
