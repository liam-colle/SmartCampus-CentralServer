import type { ChimeCatalogue } from "@/lib/chimes";

/** The chime library as grouped options of a select. */
export function ChimeOptions({ catalogue }: { catalogue: ChimeCatalogue | null }) {
  return catalogue?.groups.map((group) => (
    <optgroup key={group.id} label={group.label}>
      {catalogue.chimes
        .filter((c) => c.group === group.id)
        .map((c) => (
          <option key={c.id} value={c.id}>
            {c.label}
          </option>
        ))}
    </optgroup>
  ));
}
