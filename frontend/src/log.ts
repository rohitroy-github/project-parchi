/**
 * One console logger for the whole app, so every line reads the same and can be
 * filtered with "[Parchi]":
 *
 *   [Parchi] api: GET /inventory → 200 (182 ms)
 *   [Parchi] chat: connection dropped (code 1006), retrying in 2 s
 *
 * info  = normal steps (connected, saved, logged in)
 * warn  = something the user may notice but the app copes with (retrying, Demo mode)
 * error = something failed (a save, a scan, the server said no)
 *
 * Never pass passwords, tokens or photo data: logs end up in screenshots and chats.
 */
export type LogArea =
  | 'config'
  | 'auth'
  | 'api'
  | 'chat'
  | 'agent'
  | 'mic'
  | 'voice'
  | 'stock'
  | 'orders'
  | 'note'
  | 'quotes';

const line = (area: LogArea, message: string) => `[Parchi] ${area}: ${message}`;

function write(
  out: (...args: unknown[]) => void,
  area: LogArea,
  message: string,
  details?: unknown,
) {
  if (details === undefined) out(line(area, message));
  else out(line(area, message), details);
}

export const log = {
  info: (area: LogArea, message: string, details?: unknown) =>
    write(console.info, area, message, details),
  warn: (area: LogArea, message: string, details?: unknown) =>
    write(console.warn, area, message, details),
  error: (area: LogArea, message: string, details?: unknown) =>
    write(console.error, area, message, details),
};

/** "Error: offline" → "offline"; anything else as text. */
export const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
