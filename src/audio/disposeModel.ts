/** Dispose a Transformers.js model or plain session object. Transformers.js models extend
 * Function (callable via `model(inputs)`), so `typeof model` is `'function'`, not `'object'`. */
export async function disposeModel(model: unknown): Promise<void> {
  if (
    model
    && (typeof model === 'object' || typeof model === 'function')
    && 'dispose' in model
    && typeof (model as { dispose?: unknown }).dispose === 'function'
  ) {
    try {
      await (model as { dispose: () => Promise<void> | void }).dispose();
    } catch {
      /* Best-effort session cleanup. */
    }
  }
}
