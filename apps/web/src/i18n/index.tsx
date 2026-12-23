import { createContext, Fragment, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { fr } from "./fr";
import { frPatterns } from "./fr.patterns";

export const LOCALES = [
  { code: "en", label: "English" },
  { code: "fr", label: "Français" },
] as const;
export type Locale = (typeof LOCALES)[number]["code"];

const STORAGE_KEY = "sc.locale";
const CATALOGS: Record<Locale, Record<string, string>> = { en: {}, fr };

const isLocale = (v: unknown): v is Locale => LOCALES.some((l) => l.code === v);

function stored(): Locale | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isLocale(v) ? v : null;
  } catch {
    return null;
  }
}

// Read by `t()` and by the API helper, so it lives outside React.
let current: Locale = stored() ?? "en";
export const currentLocale = () => current;

function fromPattern(text: string): string {
  if (current !== "fr") return text;
  for (const [pattern, replacement] of frPatterns) {
    const match = pattern.exec(text);
    if (match) return replacement.replace(/\$(\d)/g, (_, i: string) => match[Number(i)] ?? "");
  }
  return text;
}

/** `confirm()` in the language of the console. */
export const ask = (text: string): boolean => window.confirm(t(text));

/**
 * Translates an English sentence. The English text is the key: a sentence nobody translated shows in English, so a missing
 * entry is a gap in the catalogue and never a broken screen. `{name}` placeholders are filled from `vars`.
 */
export function t(text: string, vars?: Record<string, string | number>): string {
  const found = CATALOGS[current][text] ?? fromPattern(text);
  return vars ? found.replace(/\{(\w+)\}/g, (whole, key: string) => (key in vars ? String(vars[key]) : whole)) : found;
}

interface LocaleContext {
  locale: Locale;
  /** `remember: false` is for the server's default, which must not override a choice the person makes later. */
  setLocale: (locale: Locale, remember?: boolean) => void;
}

const Ctx = createContext<LocaleContext>({ locale: "en", setLocale: () => {} });
export const useLocale = () => useContext(Ctx);

/**
 * Holds the language. Everything below it is drawn again from scratch when it changes (the `key`), which is simpler and safer than
 * making every `t()` call reactive, and a language switch is rare.
 */
export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setState] = useState<Locale>(current);
  const setLocale = useCallback((next: Locale, remember = true) => {
    // The campus's language is only a default: a person's own pick, kept in this browser, wins.
    if (!remember && stored()) return;
    if (remember) {
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* a browser that refuses storage just forgets the choice */
      }
    }
    current = next;
    document.documentElement.lang = next;
    setState(next);
  }, []);
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale]);
  return (
    <Ctx.Provider value={value}>
      <Fragment key={locale}>{children}</Fragment>
    </Ctx.Provider>
  );
}

/** Accepts what the server says ("fr") and ignores anything this console has no catalogue for. */
export const asLocale = (v: unknown): Locale | null => (isLocale(v) ? v : null);

/**
 * A table of labels that is translated when it is read, not when the file loads: such tables are built once, long before the
 * language is known, and are read again after every language change.
 */
export function localized<T extends Record<string, string>>(labels: T): T {
  const out = {} as T;
  for (const key of Object.keys(labels) as Array<keyof T>) {
    Object.defineProperty(out, key, { enumerable: true, get: () => t(labels[key] as string) });
  }
  return out;
}

/** The same for the text fields of a nested structure (`label`, `summary`...), leaving icons and everything else as they are. */
export function localizedFields<T>(value: T, fields: readonly string[]): T {
  if (Array.isArray(value)) return value.map((v) => localizedFields(v, fields)) as T;
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" && fields.includes(key)) Object.defineProperty(out, key, { enumerable: true, get: () => t(v) });
    else out[key] = localizedFields(v, fields);
  }
  return out as T;
}
