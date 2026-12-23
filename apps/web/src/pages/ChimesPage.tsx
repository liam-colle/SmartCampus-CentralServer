import { Play } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { ChimeOptions } from "@/components/ChimeOptions";
import { ErrorText } from "@/components/Field";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import { playChime, type ChimeCatalogue, type ChimeLevel, type ChimeMapping } from "@/lib/chimes";
import { useFetch } from "@/lib/useFetch";
import { t } from "@/i18n";

const LEVELS: { level: ChimeLevel; label: string; hint: string }[] = [
  { level: "info", label: "Information", hint: "Skipped during quiet hours." },
  { level: "important", label: "Important", hint: "Skipped during quiet hours." },
  { level: "urgent", label: "Urgent", hint: "Skipped during quiet hours." },
  { level: "emergency", label: "Emergency", hint: "Heard even during quiet hours. Cannot be set below half volume." },
];

export function ChimesPage() {
  const catalogue = useFetch<ChimeCatalogue>("/intercom/chimes");
  const stored = useFetch<ChimeMapping>("/intercom/chime-settings");
  const [mapping, setMapping] = useState<ChimeMapping | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => setMapping(stored.data), [stored.data]);

  function change(level: ChimeLevel, patch: Partial<ChimeMapping[ChimeLevel]>) {
    setNotice(null);
    setMapping((current) => current && { ...current, [level]: { ...current[level], ...patch } });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api("/intercom/chime-settings", { method: "PUT", body: mapping });
      setNotice("Saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  return (
    <div>
      <PageHeader title={t("Chimes")} description={t("The sound that goes before an announcement, chosen by how serious it is. Every chime is composed for this campus.")} />
      <ErrorText>{stored.error ?? catalogue.error}</ErrorText>
      {mapping && (
        <form onSubmit={save} className="flex flex-col gap-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Importance</TableHead>
                <TableHead>Chime</TableHead>
                <TableHead>Volume</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {LEVELS.map(({ level, label, hint }) => {
                const { chime, volume } = mapping[level];
                const playable = chime !== "none" && chime !== "by-kind";
                return (
                  <TableRow key={level}>
                    <TableCell>
                      <div className="font-medium">{label}</div>
                      <div className="text-xs text-muted-foreground">{hint}</div>
                    </TableCell>
                    <TableCell>
                      <Select aria-label={`Chime for ${label}`} value={chime} onChange={(e) => change(level, { chime: e.target.value })}>
                        {level === "emergency" ? <option value="by-kind">{t("By kind of alert")}</option> : <option value="none">{t("None")}</option>}
                        <ChimeOptions catalogue={catalogue.data} />
                      </Select>
                    </TableCell>
                    <TableCell>
                      <label className="flex items-center gap-3">
                        <input
                          type="range"
                          min={level === "emergency" ? 50 : 0}
                          max={100}
                          step={5}
                          value={volume}
                          aria-label={`Chime volume for ${label}`}
                          onChange={(e) => change(level, { volume: Number(e.target.value) })}
                          className="w-40 accent-primary"
                        />
                        <span className="w-10 font-mono text-xs">{volume}%</span>
                      </label>
                    </TableCell>
                    <TableCell>
                      <Button type="button" variant="outline" size="sm" disabled={!playable} onClick={() => void playChime(chime, volume)} aria-label={`Listen to the ${label} chime`}>
                        <Play />{t("Listen")}</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <ErrorText>{error}</ErrorText>
          {notice && <p role="status" className="text-sm text-primary">{notice}</p>}
          <div>
            <Button type="submit">{t("Save")}</Button>
          </div>
        </form>
      )}
    </div>
  );
}
