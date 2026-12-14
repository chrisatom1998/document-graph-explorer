type Priority = 'preview' | 'analysis';
interface Task {
  priority: Priority;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  signal?: AbortSignal;
  reserveDecoded?: () => boolean;
  abort: () => void;
}

/** Bound decoder/model memory. By default, finish previews before deeper work. */
export class MusicTaskQueue {
  private pending: Task[] = [];
  private active = 0;
  private activePreviews = 0;
  private usingDecodedClip = false;

  constructor(
    private readonly concurrency: number,
    private readonly pipelineAnalysis: () => boolean = () => false,
  ) {}

  /** A lone clip can run its preview with the deeper checks without delaying a folder. */
  get isOnlyTask(): boolean { return this.active === 1 && !this.usingDecodedClip && this.pending.length === 0; }

  schedule<T>(priority: Priority, run: () => Promise<T>, signal?: AbortSignal, reserveDecoded?: () => boolean): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      const task: Task = {
        priority, run, reserveDecoded, resolve: value => resolve(value as T), reject, signal,
        abort: () => {
          const index = this.pending.indexOf(task);
          if (index < 0) return;
          this.pending.splice(index, 1);
          signal?.removeEventListener('abort', task.abort);
          reject(signal?.reason);
          this.pump();
        },
      };
      signal?.addEventListener('abort', task.abort, { once: true });
      this.pending.push(task);
      this.pump();
    });
  }

  private pump() {
    while (this.pending.length) {
      const pipeline = this.concurrency > 1 && this.pipelineAnalysis();
      // With one preview and one full scan running, another scan may start only
      // if it claims a complete clip from memory. It needs no third decoder.
      const fromMemory = this.active >= this.concurrency;
      if (fromMemory && (!pipeline || this.usingDecodedClip || this.activePreviews !== 1)) return;
      const preview = this.pending.findIndex(task => task.priority === 'preview');
      if (this.usingDecodedClip && this.active > this.activePreviews && preview < 0) return;
      if (!pipeline && preview < 0 && this.activePreviews) return;
      // Keep one slot previewing the folder. Use the oldest prepared clip in
      // the analysis slot before the next preview can evict it. Once previews
      // finish, return to FIFO. A reservation consumes the buffer, so launch
      // the selected task immediately and never reserve from a blocked queue.
      let analysis = -1;
      if (fromMemory || (pipeline && this.active === this.activePreviews)) {
        if (this.activePreviews || preview >= 0) {
          analysis = this.pending.findIndex(task => task.priority === 'analysis' && task.reserveDecoded?.());
        }
        if (fromMemory && analysis < 0) return;
        if (analysis < 0) analysis = this.pending.findIndex(task => task.priority === 'analysis');
      }
      const index = analysis >= 0 ? analysis : preview >= 0 ? preview : 0;
      const task = this.pending.splice(index, 1)[0];
      task.signal?.removeEventListener('abort', task.abort);
      if (fromMemory) this.usingDecodedClip = true;
      else this.active++;
      if (task.priority === 'preview') this.activePreviews++;
      void Promise.resolve().then(() => {
        task.signal?.throwIfAborted();
        return task.run();
      }).then(task.resolve, task.reject).finally(() => {
        if (fromMemory) this.usingDecodedClip = false;
        else this.active--;
        if (task.priority === 'preview') this.activePreviews--;
        this.pump();
      });
    }
  }
}
