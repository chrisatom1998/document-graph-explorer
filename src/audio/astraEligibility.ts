/**
 * The direct listening test covered complete clips through 30 seconds. Sending
 * a song excerpt must never replace labels for the rest of the recording.
 * An existing opt-in review can still check an excerpt of a longer track.
 */
export type AstraMode = 'primary' | 'catalog' | 'review';

export function isAstraEligible(durationSeconds: number, mode: AstraMode, localShort: boolean): boolean {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return false;
  if (mode === 'review') return true;
  return (mode === 'primary' || mode === 'catalog') && durationSeconds <= 30 && (!localShort || durationSeconds >= 10);
}
