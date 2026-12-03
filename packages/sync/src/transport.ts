import type { FromSim, SimHost, ToSim } from './host.js';

/** A handler type checked bivariantly, so DOM event handlers (`Worker.onmessage`, `Worker.onerror`) fit it. */
type Handler<E> = { bivarianceHack(e: E): void }['bivarianceHack'];

/**
 * How a `SimClient` talks to the simulation. A `Worker` running `serveSim` satisfies it as it is; `LocalTransport`
 * is the same-thread stand-in. Replies must arrive asynchronously, never from inside `postMessage`.
 */
export interface SimTransport<O, C> {
  postMessage(msg: ToSim<O, C>): void;
  onmessage: Handler<{ data: FromSim }> | null;
  /** The channel itself failed (a worker script that did not load or threw while loading, …); optional for channels that cannot. */
  onerror?: Handler<unknown> | null;
  terminate(): void;
}

/** The parts of a dedicated worker's global scope `serveSim` uses. */
export interface SimWorkerScope {
  onmessage: Handler<{ data: unknown }> | null;
  postMessage(msg: unknown, transfer: ArrayBuffer[]): void;
}

/** Serve a host from a Web Worker: `serveSim(new SimHost(rules, schema), self)` in the worker's entry module. */
export function serveSim<O, C, G, S>(host: SimHost<O, C, G, S>, scope: SimWorkerScope): void {
  scope.onmessage = e => {
    const r = host.handle(e.data as ToSim<O, C>);
    try {
      scope.postMessage(r.msg, r.transfer);
    } catch (err) {
      scope.postMessage(host.crash(err).msg, []);
    }
  };
}

/**
 * Runs a host on the calling thread, for where workers are unavailable and for tests. Messages arrive asynchronously
 * (a macrotask later, like a worker's) as structured clones, and snapshot buffers are transferred, so it behaves like
 * the worker channel.
 */
export class LocalTransport<O, C, G = unknown, S = unknown> implements SimTransport<O, C> {
  onmessage: Handler<{ data: FromSim }> | null = null;
  onerror: Handler<unknown> | null = null;
  private dead = false;

  constructor(readonly host: SimHost<O, C, G, S>) {}

  postMessage(msg: ToSim<O, C>): void {
    const req = structuredClone(msg);
    setTimeout(() => {
      if (this.dead) return;
      const r = this.host.handle(req);
      let data: FromSim;
      try {
        data = structuredClone(r.msg, { transfer: r.transfer });
      } catch (err) {
        data = this.host.crash(err).msg;
      }
      this.onmessage?.({ data });
    }, 0);
  }

  terminate(): void {
    this.dead = true;
  }
}
