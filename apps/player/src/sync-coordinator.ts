export type SyncKind = "full" | "manifest";
type SyncWork = (signal: AbortSignal) => Promise<void>;

type PendingSync = {
  kind: SyncKind;
  signal: AbortSignal;
  work: SyncWork;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

/** Serialize sync work through its actual completion, including cache writes. */
export class SyncCoordinator {
  private session = new AbortController();
  private pending: PendingSync[] = [];
  private running = false;

  enqueue(kind: SyncKind, work: SyncWork): Promise<void> {
    // Keep one trailing request per kind, even if that kind is active.
    const queued = this.pending.find((job) => job.kind === kind);
    if (queued) return queued.promise;

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<void>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    this.pending.push({
      kind,
      signal: this.session.signal,
      work,
      promise,
      resolve,
      reject,
    });
    void this.drain();
    return promise;
  }

  invalidate(): void {
    const previous = this.session;
    this.session = new AbortController();
    for (const job of this.pending.splice(0)) job.resolve();
    previous.abort();
    // Aborting does not release exclusivity: old work must actually settle.
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.pending.length > 0) {
        const job = this.pending.shift()!;
        try {
          if (!job.signal.aborted) await job.work(job.signal);
          job.resolve();
        } catch (error) {
          job.reject(error);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
