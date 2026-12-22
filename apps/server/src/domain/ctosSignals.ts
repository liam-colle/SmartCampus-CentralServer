/**
 * What screens answer to a WebRTC offer of ctOS, kept for ctOS to collect. ctOS polls SmartCampus and SmartCampus never calls
 * it, so an answer waits here until the next call of `waitForSignals`. Nothing is stored in the database: an answer that
 * is not collected in a minute is worth nothing, because the offer it belongs to has given up.
 */
export interface Signal {
  deviceId: string;
  castId: string;
  kind: "answer" | "failed";
  sdp?: string;
  reason?: string;
}

const KEEP_MS = 60_000;
const MAX_WAITING = 500;

let waiting: Array<Signal & { at: number }> = [];
let wake: Array<() => void> = [];

export function postSignal(signal: Signal, now = Date.now()): void {
  waiting = [...waiting.filter((entry) => now - entry.at < KEEP_MS), { ...signal, at: now }].slice(-MAX_WAITING);
  const woken = wake;
  wake = [];
  woken.forEach((resolve) => resolve());
}

/** Takes what is waiting; if nothing is, holds the call for up to `waitMs` for the next signal. */
export async function waitForSignals(waitMs: number): Promise<Signal[]> {
  if (waiting.length === 0 && waitMs > 0) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs);
      wake.push(() => { clearTimeout(timer); resolve(); });
    });
  }
  const taken = waiting.map(({ at: _at, ...signal }) => signal);
  waiting = [];
  return taken;
}
