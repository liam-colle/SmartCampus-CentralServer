import type { AnnouncePriority } from "./types";

export interface ChimeCatalogue {
  groups: { id: string; label: string }[];
  chimes: { id: string; group: string; label: string }[];
}

export type ChimeLevel = AnnouncePriority | "emergency";

export type ChimeMapping = Record<ChimeLevel, { chime: string; volume: number }>;

/** Pre-listens to a chime on this computer, at the volume it would be sent with. Settles when the sound is over. */
export function playChime(id: string, volume = 100): Promise<void> {
  const audio = new Audio(`/api/intercom/chimes/${id}?volume=${volume}`);
  return new Promise((resolve) => {
    audio.onended = () => resolve();
    audio.onerror = () => resolve();
    void audio.play().catch(() => resolve());
  });
}
