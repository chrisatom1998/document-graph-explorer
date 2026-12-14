import type { FFmpeg } from '@ffmpeg/ffmpeg';

// Match the two decoder slots. Only idle, already cleaned workers live here.
const MAX_IDLE_DECODERS = 2;
const IDLE_MS = 15_000;

interface Session { ff: FFmpeg; decodes: number }
interface IdleDecoder {
  batch: object;
  session: Session;
  detach: () => void;
  discard: () => void;
}
const idle = new Set<IdleDecoder>();

/** Remove ownership and the previous file's abort handler before a new file starts. */
export function takeMusicDecoder(batch: object): Session | undefined {
  for (const entry of idle) {
    if (entry.batch !== batch) continue;
    entry.detach();
    return entry.session;
  }
  return undefined;
}

export function parkMusicDecoder(batch: object, session: Session, signal?: AbortSignal): void {
  if (idle.size >= MAX_IDLE_DECODERS) idle.values().next().value!.discard();
  const detach = () => {
    idle.delete(entry);
    clearTimeout(timer);
    signal?.removeEventListener('abort', discard);
  };
  const discard = () => {
    detach();
    session.ff.terminate();
  };
  const timer = setTimeout(discard, IDLE_MS);
  const entry = { batch, session, detach, discard };
  idle.add(entry);
  signal?.addEventListener('abort', discard, { once: true });
}
