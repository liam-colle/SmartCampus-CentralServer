import { Check, Copy, Link2, Plus, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ErrorText, Field } from "@/components/Field";
import { PageHeader } from "@/components/PageHeader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/types";
import { useFetch } from "@/lib/useFetch";
import { t , ask } from "@/i18n";

interface CtosLink {
  id: string;
  name: string;
  prefix: string;
  mayStartEmergencies: boolean;
  state: "active" | "revoked";
  createdBy: string;
  createdAt: string;
  lastUsedAt: string | null;
  useCount: number;
}

const isCode = (value: string) => value.replace(/\s/g, "").length === 6;

/** The ctOS integration: switched on here, and reached by a ctOS server only with the token of a link made here. */
export function CtosPage() {
  const links = useFetch<{ enabled: boolean; items: CtosLink[] }>("/ctos-link");
  const [turning, setTurning] = useState(false);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ name: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const enabled = links.data?.enabled ?? false;

  async function turnOff() {
    if (!ask("Turn the ctOS integration off? ctOS loses its access at once, the links are kept.")) return;
    setError(null);
    try {
      await api("/ctos-link/enabled", { method: "PUT", body: { enabled: false } });
      links.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not turn it off");
    }
  }

  async function revoke(link: CtosLink) {
    if (!ask(`Revoke “${link.name}”? The ctOS server using it loses its access at once. This cannot be undone.`)) return;
    setError(null);
    try {
      await api(`/ctos-link/${link.id}`, { method: "DELETE" });
      links.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not revoke the link");
    }
  }

  return (
    <div>
      <PageHeader
        title={t("ctOS")}
        description={t("Let a ctOS server read this campus, restart its devices and show its own screens on them. It is off until you turn it on, and a ctOS server needs the token of a link made here.")}
        actions={
          enabled ? (
            <>
              <Button variant="outline" onClick={() => void turnOff()}>{t("Turn off")}</Button>
              <Button onClick={() => setCreating(true)}><Plus />{t("New link")}</Button>
            </>
          ) : (
            <Button onClick={() => setTurning(true)} disabled={!links.data}><Link2 />{t("Turn on")}</Button>
          )
        }
      />
      <ErrorText>{links.error ?? error}</ErrorText>

      <p className="mb-4 flex items-center gap-2 text-sm">
        <Badge variant={enabled ? "default" : "muted"}>{enabled ? "On" : "Off"}</Badge>
        <span className="text-muted-foreground">
          {enabled ? "Links below can reach /api/ctos." : "The endpoints of ctOS answer nothing, whatever links exist."}
        </span>
      </p>

      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead>Token</TableHead>
            <TableHead>Allowed</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead className="w-16" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {links.data?.items.map((l) => (
            <TableRow key={l.id}>
              <TableCell>
                <div className="font-medium">{l.name}</div>
                <div className="text-xs text-muted-foreground">by {l.createdBy}</div>
              </TableCell>
              <TableCell className="font-mono text-xs">{l.prefix}…</TableCell>
              <TableCell>
                <Badge variant={l.mayStartEmergencies ? "destructive" : "muted"}>{l.mayStartEmergencies ? "Can start emergencies" : "No emergencies"}</Badge>
              </TableCell>
              <TableCell><Badge variant={l.state === "active" ? "default" : "muted"}>{l.state === "active" ? "Active" : "Revoked"}</Badge></TableCell>
              <TableCell className="text-muted-foreground">
                {l.lastUsedAt ? timeAgo(l.lastUsedAt) : "Never"}
                <div className="text-xs">{l.useCount} call{l.useCount === 1 ? "" : "s"}</div>
              </TableCell>
              <TableCell>
                <div className="flex justify-end">
                  {l.state === "active" && (
                    <Button variant="ghost" size="icon" aria-label={`Revoke ${l.name}`} title={t("Revoke")} onClick={() => void revoke(l)}><Trash2 /></Button>
                  )}
                </div>
              </TableCell>
            </TableRow>
          ))}
          {!links.loading && links.data?.items.length === 0 && (
            <TableRow>
              <TableCell colSpan={6} className="py-10 text-center text-muted-foreground">{t("No ctOS link yet.")}</TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>

      {turning && <TurnOnDialog onClose={() => setTurning(false)} onDone={() => { setTurning(false); links.reload(); }} />}
      {creating && <CreateDialog onClose={() => setCreating(false)} onCreated={(name, token) => { setCreating(false); setCreated({ name, token }); links.reload(); }} />}
      {created && <TokenShown {...created} onClose={() => setCreated(null)} />}
    </div>
  );
}

function CodeField({ id, value, onChange, hint }: { id: string; value: string; onChange: (value: string) => void; hint: string }) {
  return (
    <Field label={t("Authenticator code")} htmlFor={id} hint={hint}>
      <Input id={id} required inputMode="numeric" autoComplete="one-time-code" maxLength={7} value={value} onChange={(e) => onChange(e.target.value)} className="max-w-40 font-mono tracking-widest" />
    </Field>
  );
}

function TurnOnDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/ctos-link/enabled", { method: "PUT", body: { enabled: true, twoFactorCode: code } });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not turn it on");
      setCode("");
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Turn on the ctOS integration</DialogTitle>
          <DialogDescription>A ctOS server with a link can then read this campus and act on its devices. Make the link afterwards.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <CodeField id="c-on-code" value={code} onChange={setCode} hint="Turning it on needs a fresh code from your authenticator app." />
          <ErrorText>{error}</ErrorText>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy || !isCode(code)}>{busy ? "Turning on…" : "Turn on"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (name: string, token: string) => void }) {
  const [name, setName] = useState("");
  const [emergencies, setEmergencies] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>("/ctos-link", { body: { name, mayStartEmergencies: emergencies, twoFactorCode: code } });
      onCreated(name, r.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the link");
      setCode("");
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New ctOS link</DialogTitle>
          <DialogDescription>One link for each ctOS server. It reaches only the ctOS endpoints, never the rest of the API.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-5">
          <Field label={t("Name")} htmlFor="c-name" hint="Which ctOS server uses it.">
            <Input id="c-name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("ctOS main server")} />
          </Field>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm has-[:checked]:border-primary/50 has-[:checked]:bg-accent/40">
            <input type="checkbox" className="mt-0.5 size-4 accent-[var(--primary)]" checked={emergencies} onChange={(e) => setEmergencies(e.target.checked)} />
            <span>
              <span className="font-medium">{t("May start and end emergency alerts")}</span>
              <span className="block text-muted-foreground">{t("ctOS asks the Security Execution Key of its own admin first. On this link that key stands in for the authenticator code, and the audit log names the person at ctOS.")}</span>
            </span>
          </label>
          <CodeField id="c-code" value={code} onChange={setCode} hint="Creating a link needs a fresh code from your authenticator app." />
          <ErrorText>{error}</ErrorText>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
            <Button type="submit" disabled={busy || !name.trim() || !isCode(code)}>{busy ? "Creating…" : "Create link"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The one time the token is visible: the server keeps only a hash. */
function TokenShown({ name, token, onClose }: { name: string; token: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => open || (saved && onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Copy the token now</DialogTitle>
          <DialogDescription>“{name}” is created. This is the only time the token is shown. Paste it in ctOS, under ctZNOS, Campus, Link a campus.</DialogDescription>
        </DialogHeader>
        <div className="rounded-lg border bg-secondary/40 p-3 font-mono text-sm break-all">{token}</div>
        <Button variant="outline" className="self-start" onClick={() => void navigator.clipboard.writeText(token).then(() => setCopied(true))}>
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 accent-[var(--primary)]" checked={saved} onChange={(e) => setSaved(e.target.checked)} />{t("I have pasted it in ctOS or kept it somewhere safe")}</label>
        <DialogFooter>
          <Button disabled={!saved} onClick={onClose}>{t("Done")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
