import { ANNOUNCE_PRIORITIES } from "@smartcampus/protocol";
import { z } from "zod";
import { recordAudit } from "../lib/audit.js";
import { CHIME_IDS, FULL_VOLUME, type ChimeId } from "../lib/chimes.js";
import { ChimeSettingsModel } from "../models/chimeSettings.js";
import type { PublicUser } from "../models/user.js";

type Actor = Pick<PublicUser, "id" | "name">;

/** How serious an announcement is. "emergency" is the read-out of an emergency alert, never a manual announcement. */
export const CHIME_LEVELS = [...ANNOUNCE_PRIORITIES, "emergency"] as const;
export type ChimeLevel = (typeof CHIME_LEVELS)[number];

/** What a caller may ask for: a given chime, or the one chosen for the level. */
export const CHIME_CHOICES = [...CHIME_IDS, "auto"] as const;
export type ChimeChoice = (typeof CHIME_CHOICES)[number];

export interface ResolvedChime {
  id: ChimeId;
  /** Percent of the chime's own loudness. */
  volume: number;
}

/** An emergency chime can be turned down but not off by its volume: the read-out has to be announced. */
const MIN_EMERGENCY_VOLUME = 50;

const volume = z.number().int().min(0).max(FULL_VOLUME);
const ordinaryLevel = z.object({ chime: z.enum([...CHIME_IDS, "none"]), volume }).strict();
/** "by-kind" keeps the distinct chime of each kind of emergency, so the kind is recognised before a word is said. */
const emergencyLevel = z.object({ chime: z.enum([...CHIME_IDS, "by-kind"]), volume: volume.min(MIN_EMERGENCY_VOLUME) }).strict();

export const chimeMappingInput = z
  .object({ info: ordinaryLevel, important: ordinaryLevel, urgent: ordinaryLevel, emergency: emergencyLevel })
  .partial()
  .strict();

export type ChimeMapping = Required<z.infer<typeof chimeMappingInput>>;

const DEFAULT_MAPPING: ChimeMapping = {
  info: { chime: "campus-info", volume: 60 },
  important: { chime: "campus-warning", volume: 80 },
  urgent: { chime: "campus-critical", volume: FULL_VOLUME },
  emergency: { chime: "by-kind", volume: FULL_VOLUME },
};

const SETTINGS_KEY = "default";

export async function chimeMapping(): Promise<ChimeMapping> {
  const stored = await ChimeSettingsModel.findOne({ key: SETTINGS_KEY }).lean();
  return { ...DEFAULT_MAPPING, ...(stored?.levels as Partial<ChimeMapping> | undefined) };
}

export async function setChimeMapping(changes: z.infer<typeof chimeMappingInput>, actor: Actor): Promise<ChimeMapping> {
  const set = Object.fromEntries(Object.entries(changes).map(([level, value]) => [`levels.${level}`, value]));
  if (Object.keys(set).length) await ChimeSettingsModel.updateOne({ key: SETTINGS_KEY }, { $set: set }, { upsert: true });
  await recordAudit(actor, "chimes.update", { type: "chime-settings", id: SETTINGS_KEY }, changes);
  return chimeMapping();
}

/**
 * The sound to put in front of an announcement, or undefined for none. A chime asked for by name keeps that sound and takes
 * the volume of the level when one is given.
 */
export async function resolveChime(choice: ChimeChoice | undefined, level?: ChimeLevel): Promise<ResolvedChime | undefined> {
  if (!choice) return undefined;
  if (choice !== "auto") return { id: choice, volume: level ? (await chimeMapping())[level].volume : FULL_VOLUME };
  const entry = (await chimeMapping())[level ?? "info"];
  if (entry.chime === "none" || entry.chime === "by-kind") return undefined;
  return { id: entry.chime, volume: entry.volume };
}

/** The chime of an emergency read-out: the one of its kind, unless an administrator chose a single sound for all. */
export async function emergencyChime(chimeOfKind: ChimeId): Promise<ChimeId> {
  const { chime } = (await chimeMapping()).emergency;
  return chime === "by-kind" ? chimeOfKind : chime;
}
