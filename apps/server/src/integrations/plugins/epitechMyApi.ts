import { z } from "zod";
import { fetchJson } from "../http.js";
import { PortalError, type PortalCampus, type PortalEvent, type PortalPerson, type PortalPlugin, type PortalRoom } from "../types.js";

/**
 * Epitech "MY", through its API (https://my.epitech.eu/api/docs) with an API key of an account.
 *
 * The key is a bearer token, so it is a secret: kept encrypted, never returned, and only ever sent to `my.epitech.eu`. What can be
 * read depends on the account the key belongs to, so the plugin asks for the least it needs and says plainly when the account may
 * not read something:
 *   - `rooms`:  the campus's rooms and their floors (`/campus/rooms/by-user`).
 *   - `agenda`: the sessions of the whole campus (`/events?audience=all`), read in windows because the portal caps one request at 45 days.
 */
const ORIGIN = "https://my.epitech.eu";
const API = `${ORIGIN}/api`;
/** The portal refuses a window longer than 45 days; staying under it keeps the edges out of the question. */
const WINDOW_DAYS = 40;
const DAY_MS = 86_400_000;

const config = z.object({
  apiKey: z.string().trim().min(20, "The API key is too short").max(4000).regex(/^[\w-]+\.[\w-]+\.[\w-]+$/, "The API key is a token of three parts separated by dots"),
  // Only needed when the key covers several campuses.
  campus: z.string().trim().max(20).optional(),
});
type Config = z.infer<typeof config>;

// ---- What the portal answers (only the fields used) --------------------------------------------

interface MyCity {
  id: number;
  code: string;
  name: string;
}
interface MyRoom {
  id: number;
  name: string;
  capacity?: number | null;
  floorId?: number | null;
  floor?: { name?: string; order?: number } | null;
  officeMode?: boolean;
  campusId?: number;
  deletedAt?: string | null;
}
interface MyEvent {
  id: number;
  title?: string | null;
  startDate: string;
  endDate: string;
  sessionLeaderLogin?: string | null;
  instructors?: { login: string; firstname?: string; lastname?: string }[];
  activityName?: string | null;
  activityDescription?: string | null;
  unitName?: string | null;
  unitCode?: string | null;
  fullTitle?: string | null;
  rooms?: { id: number; name: string }[];
  isCalendarEvent?: boolean;
  calendarName?: string | null;
}

/** "Rez de chaussée" is 0, "Étage 2" is 2, "Sous-sol 1" is -1. A floor named some other way keeps the portal's display rank. */
export function floorNumber(name: string | undefined, order: number | undefined): number {
  const n = (name ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (/\b(rez|rdc|ground)\b/.test(n)) return 0;
  const digits = /(\d+)/.exec(n)?.[1];
  if (/\b(sous|basement|niveau -)/.test(n)) return -(digits ? Number(digits) : 1);
  if (digits) return Number(digits);
  return Math.max(-10, Math.min(200, order ?? 0));
}

const nameOf = (p: { firstname?: string; lastname?: string; login: string }) => [p.firstname, p.lastname].filter(Boolean).join(" ").trim() || p.login.split("@")[0]!;

/** The campus the key reads, from the cities of its account. */
async function campusOf({ apiKey, campus }: Config, doFetch: typeof fetch): Promise<MyCity> {
  const me = await fetchJson<{ cities?: MyCity[] }>(`${API}/auth/verify`, doFetch, apiKey);
  const cities = me.cities ?? [];
  if (campus) {
    const wanted = cities.find((c) => c.code.toLowerCase() === campus.toLowerCase());
    if (!wanted) throw new PortalError(`The API key's account is not on a campus coded “${campus}”`);
    return wanted;
  }
  if (cities.length === 0) throw new PortalError("The API key's account is on no campus");
  if (cities.length > 1) throw new PortalError(`The API key covers several campuses (${cities.map((c) => c.code).join(", ")}): choose one in the settings`);
  return cities[0]!;
}

export const epitechMyApi: PortalPlugin<Config> = {
  id: "epitech-my-api",
  label: "Epitech MY (API)",
  description: "The rooms and the whole campus's agenda of the Epitech MY platform, read with an API key.",
  features: [
    { id: "rooms", label: "Rooms", description: "Make and update the campus's rooms (name, floor, capacity) from MY's.", defaultOn: true },
    { id: "agenda", label: "Agenda", description: "Read the campus's sessions and events: they become reservations on the doors and screens, and show their teachers as busy.", defaultOn: true },
  ],
  fields: [
    { key: "apiKey", label: "API key", type: "text", secret: true, required: true, help: `The API key of an account of ${ORIGIN.replace("https://", "")}. It is stored encrypted and never shown again.` },
    { key: "campus", label: "Campus code", type: "text", help: "Only if the key covers several campuses: the code to read, such as MAR." },
  ],
  parseConfig: (raw) => config.parse(raw),

  async fetchRooms(settings, { fetch }) {
    const campus = await campusOf(settings, fetch);
    // `/campus/rooms/by-user` lists the rooms of the key's campuses with their floor; it works for any account, so it is the only source.
    const rooms = await fetchJson<MyRoom[]>(`${API}/campus/rooms/by-user?${new URLSearchParams({ campus: campus.code })}`, fetch, settings.apiKey);
    const here: PortalCampus = { code: campus.code, name: campus.name };
    return {
      campus: here,
      rooms: rooms
        .filter((r) => !r.deletedAt && (r.campusId === undefined || r.campusId === campus.id))
        .map((r): PortalRoom => ({ externalId: String(r.id), name: r.name.trim(), floor: floorNumber(r.floor?.name, r.floor?.order), capacity: r.capacity ?? null, officeMode: Boolean(r.officeMode) })),
    };
  },

  async fetchEvents(settings, { from, to }, { fetch }) {
    const campus = await campusOf(settings, fetch);
    const byId = new Map<number, MyEvent>();
    for (let start = from.getTime(); start < to.getTime(); start += WINDOW_DAYS * DAY_MS) {
      const end = Math.min(start + WINDOW_DAYS * DAY_MS, to.getTime());
      const query = new URLSearchParams({ startDate: new Date(start).toISOString(), endDate: new Date(end).toISOString(), audience: "all", campus: campus.code });
      for (const e of await fetchJson<MyEvent[]>(`${API}/events?${query}`, fetch, settings.apiKey)) byId.set(e.id, e);
    }
    const out: PortalEvent[] = [];
    for (const e of byId.values()) {
      const start = new Date(e.startDate);
      const end = new Date(e.endDate);
      if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end <= from || start >= to) continue;
      const activity = e.activityName?.trim() ?? "";
      const own = e.title?.trim() ?? "";
      // "Point Synchro" of the activity "Point Synchro" is one name; a session with a title of its own adds it.
      const title = own && own !== activity ? (activity ? `${activity} – ${own}` : own) : activity || e.fullTitle?.trim() || "(untitled)";
      const instructors = e.instructors ?? [];
      const people: PortalPerson[] = instructors.map((p) => ({
        name: nameOf(p),
        email: p.login.includes("@") ? p.login.toLowerCase() : null,
        role: p.login === e.sessionLeaderLogin || instructors.length === 1 ? "organizer" : "attendee",
      }));
      out.push({
        externalId: `my-${e.id}`,
        title,
        description: [e.unitName, e.activityDescription].map((t) => t?.trim()).filter(Boolean).join("\n"),
        start,
        end,
        allDay: false,
        cancelled: false,
        locations: (e.rooms ?? []).map((r) => r.name.trim()).filter(Boolean),
        people,
        category: e.unitCode?.trim() ?? "",
      });
    }
    return out;
  },
};
