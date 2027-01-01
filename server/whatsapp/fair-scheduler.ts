export interface FairSchedulerOptions {
  maxGlobalConcurrency?: number;
  maxPerAccountConcurrency?: number;
  maxQueuePerAccount?: number;
}

interface QueuedTask {
  accountId: string;
  chatKey: string;
  run: () => Promise<void>;
  resolve: () => void;
  reject: (err: unknown) => void;
}

/**
 * Fair round-robin per-account task scheduler designed for 20+ simultaneous
 * WhatsApp accounts. Ensures one busy account never starves the others, keeps
 * same-chat messages strictly ordered, isolates errors between accounts, and
 * supports clean removal on disconnect.
 */
export class FairAccountScheduler {
  private readonly maxGlobal: number;
  private readonly maxPerAccount: number;
  private readonly maxQueuePerAccount: number;

  private readonly accountQueues = new Map<string, QueuedTask[]>();
  private readonly accountActive = new Map<string, number>();
  private readonly activeChats = new Set<string>();
  private readonly accountOrder: string[] = [];
  private cursor = 0;
  private activeGlobal = 0;
  private droppedCount = 0;
  private failedCount = 0;
  private completedCount = 0;

  constructor(opts: FairSchedulerOptions = {}) {
    this.maxGlobal = Math.max(1, Math.round(opts.maxGlobalConcurrency ?? 20));
    this.maxPerAccount = Math.max(1, Math.round(opts.maxPerAccountConcurrency ?? 2));
    this.maxQueuePerAccount = Math.max(5, Math.round(opts.maxQueuePerAccount ?? 50));
  }

  public enqueue(accountId: string, chatKey: string, fn: () => Promise<void>): Promise<void> {
    let q = this.accountQueues.get(accountId);
    if (!q) {
      q = [];
      this.accountQueues.set(accountId, q);
      this.accountOrder.push(accountId);
    }

    if (q.length >= this.maxQueuePerAccount) {
      this.droppedCount += 1;
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      q!.push({ accountId, chatKey, run: fn, resolve, reject });
      this.drain();
    });
  }

  public clearAccount(accountId: string): number {
    const q = this.accountQueues.get(accountId);
    const removed = q?.length ?? 0;
    if (q) {
      for (const task of q) task.resolve();
      this.accountQueues.delete(accountId);
    }
    const idx = this.accountOrder.indexOf(accountId);
    if (idx !== -1) {
      this.accountOrder.splice(idx, 1);
      if (this.cursor >= this.accountOrder.length) this.cursor = 0;
    }
    return removed;
  }

  public getStats() {
    let pendingTasks = 0;
    let queuedAccounts = 0;
    for (const q of this.accountQueues.values()) {
      if (q.length > 0) {
        pendingTasks += q.length;
        queuedAccounts += 1;
      }
    }
    return {
      maxGlobalConcurrency: this.maxGlobal,
      maxPerAccountConcurrency: this.maxPerAccount,
      activeGlobal: this.activeGlobal,
      pendingTasks,
      queuedAccounts,
      trackedAccounts: this.accountQueues.size,
      completedCount: this.completedCount,
      failedCount: this.failedCount,
      droppedCount: this.droppedCount,
    };
  }

  private pickNextTask(): QueuedTask | null {
    const total = this.accountOrder.length;
    if (total === 0) return null;

    for (let offset = 0; offset < total; offset++) {
      const idx = (this.cursor + offset) % total;
      const accountId = this.accountOrder[idx];
      const q = this.accountQueues.get(accountId);
      if (!q || q.length === 0) continue;
      if ((this.accountActive.get(accountId) ?? 0) >= this.maxPerAccount) continue;

      // Pick the first task whose chatKey is not already executing (preserves per-chat ordering)
      const taskIdx = q.findIndex((t) => !this.activeChats.has(t.chatKey));
      if (taskIdx === -1) continue;

      const [task] = q.splice(taskIdx, 1);
      this.cursor = (idx + 1) % total;
      if (q.length === 0) {
        this.accountQueues.delete(accountId);
        this.accountOrder.splice(idx, 1);
        if (this.accountOrder.length === 0) this.cursor = 0;
        else this.cursor %= this.accountOrder.length;
      }
      return task;
    }

    return null;
  }

  private drain(): void {
    while (this.activeGlobal < this.maxGlobal) {
      const next = this.pickNextTask();
      if (!next) break;

      this.activeGlobal += 1;
      this.accountActive.set(next.accountId, (this.accountActive.get(next.accountId) ?? 0) + 1);
      this.activeChats.add(next.chatKey);

      Promise.resolve()
        .then(() => next.run())
        .then(
          () => {
            this.completedCount += 1;
            next.resolve();
          },
          () => {
            this.failedCount += 1;
            // Error isolation: never let one account's failure reject or disrupt the scheduler
            next.resolve();
          }
        )
        .finally(() => {
          this.activeGlobal = Math.max(0, this.activeGlobal - 1);
          const left = (this.accountActive.get(next.accountId) ?? 1) - 1;
          if (left <= 0) this.accountActive.delete(next.accountId);
          else this.accountActive.set(next.accountId, left);
          this.activeChats.delete(next.chatKey);
          this.drain();
        });
    }
  }
}
