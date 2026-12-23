import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ErrorText, Field } from "@/components/Field";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import {
  ACCESS_REASON_LABEL,
  GROUP_LABEL,
  WEEKDAYS,
  formatCardUid,
  timeAgo,
  type AccessPassage,
  type AccessPoint,
  type AccessRule,
  type Page,
  type StaffMember,
} from "@/lib/types";
import { useFetch } from "@/lib/useFetch";
import { useRoomOptions } from "./DevicesPage";
import { t , ask } from "@/i18n";

const GROUPS = ["admin", "operator", "student"] as const;
const dateTime = (value: string) => new Date(value).toLocaleString([], { dateStyle: "short", timeStyle: "medium" });
const hours = (rule: AccessRule) => (rule.from === rule.to ? "All day" : `${rule.from} to ${rule.to}`);
const dayNames = (days: number[]) => (days.length === 7 ? "Every day" : days.map((d) => WEEKDAYS[d]).join(", "));

type Tab = "rules" | "journal" | "points";
const TABS: { id: Tab; label: string }[] = [
  { id: "rules", label: "Rules" },
  { id: "journal", label: "Journal" },
  { id: "points", label: "Access points" },
];

export function AccessPage() {
  const [tab, setTab] = useState<Tab>("rules");
  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t("Access control")} description={t("Who may open which door, and every passage. A card passes only when a rule covers it.")} />
      <div role="tablist" aria-label={t("Access control sections")} className="flex gap-1 border-b">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/60 ${
              tab === t.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "rules" && <Rules />}
      {tab === "journal" && <Journal />}
      {tab === "points" && <Points />}
    </div>
  );
}

function Rules() {
  const rules = useFetch<{ items: AccessRule[] }>("/access/rules");
  const people = useFetch<Page<StaffMember>>("/users?limit=200");
  const rooms = useRoomOptions();
  const [editing, setEditing] = useState<AccessRule | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const subject = (r: AccessRule) => (r.group ? `Group: ${GROUP_LABEL[r.group]}` : (people.data?.items.find((p) => p.id === r.user)?.name ?? "A person"));

  async function remove(r: AccessRule) {
    if (!ask(`Delete the rule "${r.name}"?`)) return;
    setActionError(null);
    try {
      await api(`/access/rules/${r.id}`, { method: "DELETE" });
      rules.reload();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Delete failed");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button onClick={() => setEditing("new")}>
          <Plus />{t("Add rule")}</Button>
      </div>
      <ErrorText>{rules.error ?? actionError}</ErrorText>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Rule</TableHead>
            <TableHead>Room</TableHead>
            <TableHead>Who</TableHead>
            <TableHead>When</TableHead>
            <TableHead className="w-24" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rules.data?.items.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="font-medium">
                {r.name} {!r.enabled && <Badge variant="muted">{t("Off")}</Badge>}
              </TableCell>
              <TableCell>{rooms.label(r.room)}</TableCell>
              <TableCell>{subject(r)}</TableCell>
              <TableCell className="text-muted-foreground">
                {dayNames(r.days)}, {hours(r)}
                {(r.validFrom || r.validUntil) && ` (${r.validFrom ? new Date(r.validFrom).toLocaleDateString() : "…"} to ${r.validUntil ? new Date(r.validUntil).toLocaleDateString() : "…"})`}
              </TableCell>
              <TableCell>
                <div className="flex justify-end gap-1">
                  <Button variant="ghost" size="icon" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}>
                    <Pencil />
                  </Button>
                  <Button variant="ghost" size="icon" aria-label={`Delete ${r.name}`} onClick={() => void remove(r)}>
                    <Trash2 />
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
          {!rules.loading && rules.data?.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">{t("No rule yet, so every card is refused.")}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {editing && (
        <RuleDialog
          rule={editing === "new" ? null : editing}
          rooms={rooms.items.map((r) => ({ id: r.id, label: `${r.building.code} ${r.code}` }))}
          people={(people.data?.items ?? []).filter((p) => p.cardUid)}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            rules.reload();
          }}
        />
      )}
    </div>
  );
}

const toDay = (value: string | null) => (value ? value.slice(0, 10) : "");

function RuleDialog({ rule, rooms, people, onClose, onSaved }: { rule: AccessRule | null; rooms: { id: string; label: string }[]; people: StaffMember[]; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: rule?.name ?? "",
    room: rule?.room ?? "",
    subject: rule?.user ? `user:${rule.user}` : `group:${rule?.group ?? "student"}`,
    days: rule?.days ?? [1, 2, 3, 4, 5],
    from: rule?.from ?? "08:00",
    to: rule?.to ?? "18:00",
    validFrom: toDay(rule?.validFrom ?? null),
    validUntil: toDay(rule?.validUntil ?? null),
    enabled: rule?.enabled ?? true,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (form.days.length === 0) return setError("Choose at least one day");
    const [kind, value] = form.subject.split(":");
    const body = {
      name: form.name,
      room: form.room,
      user: kind === "user" ? value : null,
      group: kind === "group" ? value : null,
      days: form.days,
      from: form.from,
      to: form.to,
      // Whole days in this computer's time: from the start of the first one to the end of the last one.
      validFrom: form.validFrom ? new Date(`${form.validFrom}T00:00:00`).toISOString() : null,
      validUntil: form.validUntil ? new Date(`${form.validUntil}T23:59:59`).toISOString() : null,
      enabled: form.enabled,
    };
    setBusy(true);
    setError(null);
    try {
      await api(rule ? `/access/rules/${rule.id}` : "/access/rules", { method: rule ? "PUT" : "POST", body });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
      setBusy(false);
    }
  }

  const toggleDay = (day: number) => setForm((f) => ({ ...f, days: f.days.includes(day) ? f.days.filter((d) => d !== day) : [...f.days, day] }));

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{rule ? `Edit ${rule.name}` : "New access rule"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <Field label={t("Name")} htmlFor="ar-name">
            <Input id="ar-name" required maxLength={100} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("Room")} htmlFor="ar-room">
              <Select id="ar-room" required value={form.room} onChange={(e) => setForm({ ...form, room: e.target.value })}>
                <option value="">{t("Choose a room")}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("Who")} htmlFor="ar-subject" hint="Only people with a card are listed.">
              <Select id="ar-subject" value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })}>
                <optgroup label={t("Everyone of a group")}>
                  {GROUPS.map((g) => (
                    <option key={g} value={`group:${g}`}>
                      {GROUP_LABEL[g]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label={t("One person")}>
                  {people.map((p) => (
                    <option key={p.id} value={`user:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </Field>
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium">{t("Days")}</legend>
            <div className="flex flex-wrap gap-3">
              {WEEKDAYS.map((label, day) => (
                <label key={label} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={form.days.includes(day)} onChange={() => toggleDay(day)} className="size-4 accent-primary" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("From")} htmlFor="ar-from" hint="Same hour twice: the whole day.">
              <Input id="ar-from" type="time" required value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
            </Field>
            <Field label={t("To")} htmlFor="ar-to" hint="Earlier than the start: runs past midnight.">
              <Input id="ar-to" type="time" required value={form.to} onChange={(e) => setForm({ ...form, to: e.target.value })} />
            </Field>
            <Field label={t("First day (optional)")} htmlFor="ar-valid-from">
              <Input id="ar-valid-from" type="date" value={form.validFrom} onChange={(e) => setForm({ ...form, validFrom: e.target.value })} />
            </Field>
            <Field label={t("Last day (optional)")} htmlFor="ar-valid-until">
              <Input id="ar-valid-until" type="date" value={form.validUntil} onChange={(e) => setForm({ ...form, validUntil: e.target.value })} />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} className="size-4 accent-primary" />{t("Rule in force")}</label>
          <ErrorText>{error}</ErrorText>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const PASSAGES_PER_PAGE = 50;

function Journal() {
  const rooms = useRoomOptions();
  const [room, setRoom] = useState("");
  const [granted, setGranted] = useState("");
  const [page, setPage] = useState(1);
  const filter = new URLSearchParams();
  if (room) filter.set("room", room);
  if (granted) filter.set("granted", granted);
  const events = useFetch<Page<AccessPassage>>(`/access/events?${filter}&page=${page}&limit=${PASSAGES_PER_PAGE}`);
  const pages = Math.max(1, Math.ceil((events.data?.total ?? 0) / PASSAGES_PER_PAGE));

  function choose(set: (value: string) => void, value: string) {
    set(value);
    setPage(1);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("Room")} htmlFor="j-room">
          <Select id="j-room" value={room} onChange={(e) => choose(setRoom, e.target.value)}>
            <option value="">{t("Every room")}</option>
            {rooms.items.map((r) => (
              <option key={r.id} value={r.id}>
                {r.building.code} {r.code}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("Outcome")} htmlFor="j-granted">
          <Select id="j-granted" value={granted} onChange={(e) => choose(setGranted, e.target.value)}>
            <option value="">{t("Granted and refused")}</option>
            <option value="true">{t("Granted")}</option>
            <option value="false">{t("Refused")}</option>
          </Select>
        </Field>
        <Button variant="outline" onClick={events.reload}>{t("Refresh")}</Button>
        <Button variant="outline" asChild>
          <a href={`/api/access/events.csv?${filter}`} download>
            <Download />{t("Export CSV")}</a>
        </Button>
      </div>
      <ErrorText>{events.error}</ErrorText>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>When</TableHead>
            <TableHead>Door</TableHead>
            <TableHead>Person</TableHead>
            <TableHead>Card</TableHead>
            <TableHead>Outcome</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {events.data?.items.map((e) => (
            <TableRow key={`${e.deviceId}-${e.id}`}>
              <TableCell className="whitespace-nowrap text-muted-foreground">{dateTime(e.at)}</TableCell>
              <TableCell>
                {e.deviceName || e.deviceId} <span className="text-muted-foreground">{rooms.label(e.room)}</span>
              </TableCell>
              <TableCell>{e.userName ?? <span className="text-muted-foreground">{t("Unknown")}</span>}</TableCell>
              <TableCell className="font-mono text-xs">{formatCardUid(e.cardUid)}</TableCell>
              <TableCell>
                <Badge variant={e.granted ? "default" : "destructive"}>{ACCESS_REASON_LABEL[e.reason]}</Badge> {e.offline && <Badge variant="muted">{t("Decided offline")}</Badge>}
              </TableCell>
            </TableRow>
          ))}
          {!events.loading && events.data?.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={5} className="py-8 text-center text-muted-foreground">{t("No passage matches.")}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("Previous")}</Button>
        <span className="tabular-nums">
          {page} / {pages}
        </span>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t("Next")}</Button>
      </div>
    </div>
  );
}

function Points() {
  const points = useFetch<{ cacheHours: number; items: AccessPoint[] }>("/access/points");
  const rooms = useRoomOptions();
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        A door that cannot reach the server decides from its copy of the rules for up to {points.data?.cacheHours ?? "…"} hours, then refuses every card. A card withdrawn during an outage still opens it until
        then. Leaving a room and releasing doors in a fire must be wired in hardware.
      </p>
      <ErrorText>{points.error}</ErrorText>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Access point</TableHead>
            <TableHead>Room</TableHead>
            <TableHead>Link</TableHead>
            <TableHead>Offline copy</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {points.data?.items.map((p) => (
            <TableRow key={p.id}>
              <TableCell className="font-medium">{p.name || p.id}</TableCell>
              <TableCell>{rooms.label(p.room) || <Badge variant="destructive">{t("No room: refuses all")}</Badge>}</TableCell>
              <TableCell>
                <Badge variant={p.online ? "default" : "muted"}>{p.online ? "Online" : "Offline"}</Badge>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {p.cache ? `${p.cache.cards} card(s), sent ${timeAgo(p.cache.issuedAt)}, usable until ${dateTime(p.cache.expiresAt)}` : "None sent yet"}
                {p.cache && p.cache.omittedCards > 0 && <Badge variant="destructive">{p.cache.omittedCards} cards do not fit</Badge>}
              </TableCell>
            </TableRow>
          ))}
          {!points.loading && points.data?.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">{t("No access point yet. Enrol an access unit, or switch a door unit to access control from its page.")}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
