import { expect, it, vi } from 'vitest';
import { SignalClient, createRoom, joinRoom } from '@pocketrts/net';
import { MemoryNetwork } from '../src/memoryNetwork.js';

it('keeps the direct links of a client cut off from the service, and refuses it until restored', async () => {
  vi.useFakeTimers();
  try {
    const net = new MemoryNetwork(2);
    const config = { signalUrl: 'ws://page', game: 'demo', version: 'v' };
    const deps = (i: number) => ({ signal: new SignalClient(config, { socket: net.socketsOf(i) }), links: net.linksOf(i), version: 'v' });
    const settle = async <T>(p: Promise<T>): Promise<T> => {
      await vi.advanceTimersByTimeAsync(500);
      return p;
    };
    const host = await settle(createRoom(deps(0), { name: 'Room', hostName: 'Host', max: 4 }));
    const guest = await settle(joinRoom(deps(1), { code: host.code! }, 'Guest'));
    const sockets = (): number => [...net.sockets].filter(s => s.client === 1).length;
    expect(sockets()).toBe(1);

    net.cutService(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(sockets()).toBe(0);
    expect([...net.links.values()].filter(l => l.client === 1)).toHaveLength(1);
    expect(guest.members.size).toBe(2);

    net.restore(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sockets()).toBe(1);
    guest.leave();
    host.leave();
  } finally {
    vi.useRealTimers();
  }
});
