import { useState } from "react";
import { useAuth } from "@/auth/AuthContext";
import { ErrorText } from "@/components/Field";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import type { DeviceTypeInfo } from "@/lib/types";
import { useFetch } from "@/lib/useFetch";
import { t } from "@/i18n";

export function DeviceTypesPage() {
  const types = useFetch<{ items: DeviceTypeInfo[] }>("/device-types");
  const canChange = useAuth().user?.role === "admin";
  const [error, setError] = useState<string | null>(null);

  async function save(type: string, changes: Partial<Pick<DeviceTypeInfo, "enrollmentOpen" | "offlineAlertSeconds">>) {
    setError(null);
    try {
      await api(`/device-types/${type}`, { method: "PATCH", body: changes });
      types.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  return (
    <div>
      <PageHeader title={t("Device types")} description={t("What each kind of device can do, who may let it in and when it counts as offline. Only administrators change these settings.")} />
      <ErrorText>{types.error ?? error}</ErrorText>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Type</TableHead>
            <TableHead>Capabilities</TableHead>
            <TableHead>Devices</TableHead>
            <TableHead>Connection requests</TableHead>
            <TableHead>Offline alert after (seconds)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {types.data?.items.map((dt) => (
            <TableRow key={dt.type}>
              <TableCell>
                <div className="font-medium">{dt.label}</div>
                <div className="max-w-sm text-xs whitespace-normal text-muted-foreground">{dt.description}</div>
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {dt.capabilities.map((c) => (
                    <Badge key={c} variant="muted">
                      {c}
                    </Badge>
                  ))}
                </div>
              </TableCell>
              <TableCell>{dt.deviceCount}</TableCell>
              <TableCell>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={dt.enrollmentOpen} disabled={!canChange} onChange={(e) => void save(dt.type, { enrollmentOpen: e.target.checked })} className="size-4 accent-primary" />{t("Open")}</label>
                <div className="text-xs text-muted-foreground">Approved by {dt.approval === "admins" ? "administrators" : "administrators or operators"}</div>
              </TableCell>
              <TableCell>
                <Input
                  key={String(dt.offlineAlertSeconds)}
                  type="number"
                  min={0}
                  aria-label={`Offline alert delay for ${dt.label}`}
                  placeholder={t("Server default")}
                  defaultValue={dt.offlineAlertSeconds ?? ""}
                  disabled={!canChange}
                  className="w-40"
                  onBlur={(e) => {
                    const next = e.target.value === "" ? null : Number(e.target.value);
                    if (next !== dt.offlineAlertSeconds) void save(dt.type, { offlineAlertSeconds: next });
                  }}
                />
                <div className="text-xs text-muted-foreground">{t("Empty: server default. 0: never.")}</div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
