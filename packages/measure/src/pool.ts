import { fork, type ChildProcess } from 'node:child_process';
import type { Batch } from './index.js';
import { validate } from './validate.ts';

export interface PoolOptions {
  workers: number;
  batchSize: number;
  /** Node flags for worker loaders or export conditions. Defaults to []. */
  execArgv?: string[];
  /** Optional per-chunk deadline including worker startup. Default no deadline. */
  timeoutMs?: number;
}

export interface Pool<J, T> {
  run(jobs: readonly Batch<J>[]): Promise<T[][]>;
  /** Cancel outstanding work and wait for every child to exit. Safe to repeat. */
  close(): Promise<void>;
}

/** Lazily start workers. A worker failure closes the entire pool and rejects all outstanding runs. */
export function createPool<J, T>(worker: URL, options: PoolOptions): Pool<J, T> {
  return poolFor(worker, options, true);
}

export function poolFor<J, T>(worker: URL, options: PoolOptions, tagged: boolean): Pool<J, T> {
  const { workers, batchSize, timeoutMs } = options;
  if (![workers, batchSize].every(v => Number.isSafeInteger(v) && v > 0)) {
    throw new RangeError('workers and batchSize must be positive integers');
  }
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)) {
    throw new RangeError('timeoutMs must be an integer in 1..2147483647');
  }
  interface Chunk {
    batch: Batch<J>;
    reject(error: unknown): void;
    complete(samples: T[]): void;
  }
  interface Slot {
    child: ChildProcess;
    closed: Promise<void>;
    chunk?: Chunk;
    id: number;
    timer?: NodeJS.Timeout;
  }
  const slots: Slot[] = [];
  const pending = new Set<(error: unknown) => void>();
  const queue: (Chunk | undefined)[] = [];
  let head = 0;
  let closing: Promise<void> | undefined;
  let failure: unknown;

  function shutdown(error: unknown): Promise<void> {
    if (closing) return closing;
    failure = error;
    closing = Promise.all(slots.map(slot => slot.closed)).then(() => {});
    for (const reject of pending) reject(error);
    pending.clear();
    queue.length = 0;
    for (const slot of slots) {
      clearTimeout(slot.timer);
      slot.chunk = undefined;
      if (slot.child.exitCode === null && slot.child.signalCode === null) slot.child.kill('SIGKILL');
    }
    return closing;
  }

  function spawn(): Slot {
    const child = fork(worker, [], { serialization: 'advanced', execArgv: options.execArgv ?? [] });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    const slot: Slot = { child, closed, id: 0 };
    slots.push(slot);
    child.on('error', shutdown);
    child.on('exit', code => shutdown(new Error(`measurement worker exited (${code})`)));
    child.on('disconnect', () => shutdown(new Error('measurement worker exited or disconnected')));
    child.on('message', (reply: { requestId?: number; samples?: T[]; error?: string; cause?: unknown }) => {
      if (closing) return;
      clearTimeout(slot.timer);
      const chunk = slot.chunk;
      if (!chunk || (tagged && reply?.requestId !== slot.id) || reply?.error !== undefined ||
          !Array.isArray(reply?.samples) || reply.samples.length !== chunk.batch.seeds.length) {
        return shutdown(new Error(typeof reply?.error === 'string' ? reply.error : 'invalid measurement worker reply', { cause: reply?.cause }));
      }
      for (let i = 0; i < reply.samples.length; i++) {
        if (!Object.hasOwn(reply.samples, i)) return shutdown(new Error('invalid measurement worker reply'));
      }
      slot.chunk = undefined;
      chunk.complete(reply.samples);
      pump();
    });
    return slot;
  }

  function pump(): void {
    try {
      while (!closing && head < queue.length) {
        let slot = slots.find(s => !s.chunk);
        if (!slot && slots.length === workers) return;
        slot ??= spawn();
        const chunk = queue[head]!;
        queue[head++] = undefined;
        if (head === queue.length || (head >= 1024 && head * 2 >= queue.length)) {
          queue.splice(0, head);
          head = 0;
        }
        if (!pending.has(chunk.reject)) continue;
        slot.chunk = chunk;
        if (timeoutMs !== undefined) {
          slot.timer = setTimeout(() => shutdown(new Error('measurement worker timed out')), timeoutMs);
        }
        const message = tagged ? { ...chunk.batch, requestId: ++slot.id } : chunk.batch;
        try {
          slot.child.send(message, error => { if (error) shutdown(error); });
        } catch (error) {
          // Synchronous serialization errors precede delivery. IPC failures still close the pool.
          if (!slot.child.connected) throw error;
          clearTimeout(slot.timer);
          slot.chunk = undefined;
          pending.delete(chunk.reject);
          chunk.reject(error);
        }
      }
    } catch (error) {
      shutdown(error);
    }
  }

  return {
    async run(jobs) {
      if (closing) throw new Error('measurement pool closed', { cause: failure });
      for (const batch of jobs) validate(batch);
      const results = jobs.map(j => new Array<T>(j.seeds.length));
      const chunks: Chunk[] = [];
      return new Promise<T[][]>((resolve, reject) => {
        let remaining = 0;
        jobs.forEach((batch, job) => {
          for (let start = 0; start < batch.seeds.length; start += batchSize) {
            remaining++;
            chunks.push({
              reject,
              batch: { ...batch, seeds: batch.seeds.slice(start, start + batchSize) },
              complete(samples) {
                for (let i = 0; i < samples.length; i++) results[job][start + i] = samples[i];
                if (--remaining === 0) {
                  pending.delete(reject);
                  resolve(results);
                }
              },
            });
          }
        });
        if (!remaining) return resolve(results);
        pending.add(reject);
        for (const chunk of chunks) queue.push(chunk);
        pump();
      });
    },
    close: () => shutdown(new Error('measurement pool closed')),
  };
}
