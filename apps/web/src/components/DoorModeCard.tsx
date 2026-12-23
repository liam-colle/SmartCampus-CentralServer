import { useState } from "react";
import { ErrorText, Field } from "@/components/Field";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { api } from "@/lib/api";
import type { Device, DoorMode } from "@/lib/types";
import { t , ask } from "@/i18n";

/** Switches a door unit between showing its room and controlling access to it. */
export function DoorModeCard({ device, onChanged }: { device: Device; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(mode: DoorMode) {
    const warning = mode === "access" ? "The terminal will show the access screen, and cards presented to it ask to enter this room." : "The terminal will show its room again and stop deciding who may enter.";
    if (!ask(`Switch ${device.name || device.id}? ${warning}`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/devices/${device.id}/mode`, { method: "PUT", body: { mode } });
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change the mode");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Use of this terminal</CardTitle>
        <CardDescription>A door unit can show its room, or control who enters it. Access control needs the terminal to be linked to a room.</CardDescription>
      </CardHeader>
      <CardContent className="flex max-w-sm flex-col gap-3">
        <Field label={t("Mode")} htmlFor="door-mode">
          <Select id="door-mode" value={device.mode} disabled={busy} onChange={(e) => void change(e.target.value as DoorMode)}>
            <option value="display">{t("Door display")}</option>
            <option value="access">{t("Access control")}</option>
          </Select>
        </Field>
        <ErrorText>{error}</ErrorText>
      </CardContent>
    </Card>
  );
}
