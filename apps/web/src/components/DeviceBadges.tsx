import { Badge } from "@/components/ui/badge";
import type { Device } from "@/lib/types";
import { t } from "@/i18n";

export function ConnectionBadge({ status, online }: { status: Device["status"]; online: boolean }) {
  if (status === "revoked") return <Badge variant="destructive">{t("Revoked")}</Badge>;
  if (status === "pending") return <Badge variant="muted">{t("Pending")}</Badge>;
  return online ? (
    <Badge>
      <span className="size-1.5 rounded-full bg-primary" aria-hidden />{t("Online")}</Badge>
  ) : (
    <Badge variant="muted">
      <span className="size-1.5 rounded-full bg-muted-foreground" aria-hidden />{t("Offline")}</Badge>
  );
}
