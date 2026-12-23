import { Languages } from "lucide-react";
import { LOCALES, t, useLocale, type Locale } from "@/i18n";

/** Picks the language of this browser. The choice is kept here and wins over the campus's default. */
export function LanguageSwitch({ className }: { className?: string }) {
  const { locale, setLocale } = useLocale();
  return (
    <label className={className ?? "inline-flex items-center gap-1.5 text-xs text-muted-foreground"}>
      <Languages className="size-4" aria-hidden />
      <span className="sr-only">{t("Language")}</span>
      <select
        value={locale}
        onChange={(e) => setLocale(e.target.value as Locale)}
        className="rounded-md border bg-background px-1.5 py-1 text-xs text-foreground"
      >
        {LOCALES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
    </label>
  );
}
