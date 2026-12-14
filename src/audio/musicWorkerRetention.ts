/** Keep only as many model families resident as the device can support.
 * A fifth worker runs the threaded tagger. A sixth separates pitch from previews. */
export function musicWorkerCapacity(memoryGB?: number, hardwareThreads?: number, isolated = false): number {
  const memory = memoryGB !== undefined && Number.isFinite(memoryGB) ? memoryGB : undefined;
  const cores = hardwareThreads !== undefined && Number.isFinite(hardwareThreads) ? hardwareThreads : undefined;
  if (memory !== undefined && memory < 8) return 1;
  if (cores !== undefined && cores <= 2) return 1;
  if (isolated && (memory ?? 0) >= 16 && (cores ?? 0) >= 16) return 6;
  if (isolated && (memory ?? 0) >= 8 && (cores ?? 0) >= 12) return 5;
  return (memory ?? 0) >= 8 || (cores ?? 0) >= 8 ? 4 : 1;
}

export function workerCapacity(): number {
  return musicWorkerCapacity(
    (globalThis.navigator as (Navigator & { deviceMemory?: number }) | undefined)?.deviceMemory,
    globalThis.navigator?.hardwareConcurrency,
    globalThis.crossOriginIsolated && typeof SharedArrayBuffer !== 'undefined',
  );
}

export const hasDedicatedTaggerWorker = () => workerCapacity() >= 5;
export const hasDedicatedKeyWorker = () => workerCapacity() >= 6;
