/**
 * Shared setup for the fake-network tests of this package; `room.test.ts`, `signalClient.test.ts` and `browser.test.ts`
 * keep their own helpers.
 * Fake timers must be on: messages travel as macrotasks.
 */
import { vi } from 'vitest';
import { HANDSHAKE_MS, createRoom, joinRoom, type RoomDeps, type RoomSession } from '../src/room.js';
import { SignalClient } from '../src/signalClient.js';
import { FakeNet, FakeSignalServer } from './fakes.js';

export const tick = async (ms = 50): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms));

/** Advance fake time until `p` settles. */
export async function settle<T>(p: Promise<T>, ms = HANDSHAKE_MS * 3): Promise<T> {
  let out: { ok: true; v: T } | { ok: false; e: unknown } | undefined;
  p.then(v => (out = { ok: true, v }), e => (out = { ok: false, e }));
  for (let t = 0; t < ms && !out; t += 50) await tick(50);
  if (!out) throw new Error('not settled');
  if (!out.ok) throw out.e;
  return out.v;
}

export class World {
  readonly server = new FakeSignalServer();
  readonly net = new FakeNet();

  deps(node: string): RoomDeps {
    const signal = new SignalClient({ signalUrl: 'ws://fake', game: 'demo', version: 'v1' }, { socket: this.server.factory('lan') });
    return { signal, links: this.net.factory(node), version: 'v1' };
  }

  create(node: string): Promise<RoomSession> {
    return settle(createRoom(this.deps(node), { name: 'room', hostName: node, max: 8 }));
  }

  join(node: string, code: string): Promise<RoomSession> {
    return settle(joinRoom(this.deps(node), { code }, node));
  }

  /**
   * Silently drop everything `from` sends to `to` from now on (the link stays open), as when one goodbye never
   * arrives: `to` notices `from` is gone only by heartbeat timeout.
   */
  mute(from: string, to: string): void {
    for (const l of this.net.links.values()) {
      const link = l as unknown as {
        node: string; peer: { node: string } | null; closed: boolean; open: boolean;
        onclose: (() => void) | null; send(t: string): void; close(): void;
      };
      if (link.node !== from || link.peer?.node !== to) continue;
      link.send = () => {};
      // Closing this end does not reach the other end either
      link.close = () => {
        link.onclose = null;
        link.closed = true;
        link.open = false;
      };
    }
  }

  /** Break the link between two devices; both ends see it close (as WebRTC does). */
  sever(x: string, y: string): void {
    for (const l of this.net.links.values()) {
      const f = l as unknown as { node: string; peer: { node: string; fail(): void } | null; fail(): void };
      if (f.node === x && f.peer?.node === y) {
        f.fail();
        f.peer.fail();
      }
    }
  }

  /** Drop the messages `from` sends to `to` that match `test`. */
  filter(from: string, to: string, test: (text: string) => boolean): void {
    for (const l of this.net.links.values()) {
      const link = l as unknown as { node: string; peer: { node: string } | null; send(t: string): void };
      if (link.node !== from || link.peer?.node !== to) continue;
      const orig = link.send.bind(link);
      link.send = (t: string) => (test(t) ? undefined : orig(t));
    }
  }
}
