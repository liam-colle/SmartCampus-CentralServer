import { t } from "@/i18n";

/** Attributes whose text a person reads. */
const TEXT_PROPS = ["placeholder", "title", "aria-label", "alt", "label"] as const;

/**
 * Translates the text of an element as it is drawn: plain string children and the readable attributes. A text with no French
 * entry (names, numbers, anything typed by a person) comes back unchanged, so this only ever swaps sentences of the console itself.
 * Texts that are put together in code (`{count} rooms`) go through `t()` with placeholders where they are built.
 */
export function translateProps<P>(props: P): P {
  if (props === null || typeof props !== "object") return props;
  const p = props as Record<string, unknown>;
  let out: Record<string, unknown> | null = null;
  const set = (key: string, value: unknown) => {
    out ??= { ...p };
    out[key] = value;
  };
  const children = p.children;
  if (typeof children === "string") {
    const text = swap(children);
    if (text !== children) set("children", text);
  } else if (Array.isArray(children)) {
    let changed = false;
    const next = children.map((c) => {
      if (typeof c !== "string") return c;
      const text = swap(c);
      if (text !== c) changed = true;
      return text;
    });
    if (changed) set("children", next);
  }
  for (const key of TEXT_PROPS) {
    const v = p[key];
    if (typeof v === "string") {
      const text = swap(v);
      if (text !== v) set(key, text);
    }
  }
  return (out ?? props) as P;
}

/** Keeps the spaces around a text, which JSX leaves in when text sits next to an element. */
function swap(text: string): string {
  const core = text.trim();
  if (!core) return text;
  const translated = t(core);
  if (translated === core) return text;
  const start = text.indexOf(core);
  return text.slice(0, start) + translated + text.slice(start + core.length);
}
