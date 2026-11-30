import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signalEndpoint } from '../src/config.js';
import { JoinError, createRoom, joinRoom } from '../src/room.js';
import { RefusedError, SignalClient } from '../src/signalClient.js';
import type { SocketFactory } from '../src/transport.js';
import { FakeNet, FakeSignalServer } from './fakes.js';
import { settle, tick } from './harness.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('NetConfig', () => {
  it('the lobby address is the signaling address plus the game id; trailing slashes are tolerated', () => {
    expect(signalEndpoint({ signalUrl: 'wss://signal.example', game: 'demo' })).toBe('wss://signal.example/demo');
    expect(signalEndpoint({ signalUrl: 'wss://signal.example/', game: 'demo' })).toBe('wss://signal.example/demo');
    expect(signalEndpoint({ signalUrl: 'ws://127.0.0.1:8787/base//', game: 'pocket-war' })).toBe('ws://127.0.0.1:8787/base/pocket-war');
  });

  it('the signaling client connects to the game lobby and announces the configured version', async () => {
    const server = new FakeSignalServer();
    const urls: string[] = [];
    const inner = server.factory();
    const socket: SocketFactory = url => (urls.push(url), inner(url));
    const c = new SignalClient({ signalUrl: 'wss://signal.example/', game: 'demo', version: 'build-7' }, { socket });
    await tick();
    expect(urls).toEqual(['wss://signal.example/demo']);
    const id = [...server.sockets.keys()][0];
    expect(server.core.state(id)?.version).toBe('build-7');
    c.close();
  });

  it('an invalid game id never connects; requests fail at once with reason game', async () => {
    const socket = vi.fn<SocketFactory>();
    const c = new SignalClient({ signalUrl: 'wss://signal.example', game: 'Not A Game', version: 'v1' }, { socket });
    expect(socket).not.toHaveBeenCalled();
    await expect(c.ready()).rejects.toMatchObject({ reason: 'game' });
    await expect(c.host({ name: 'r', hostName: 'h', max: 4 })).rejects.toBeInstanceOf(RefusedError);
    await expect(c.join({ code: 'ABCDEF' })).rejects.toMatchObject({ reason: 'game' });
    c.close();
    await expect(c.ready()).rejects.toThrow('closed');
  });

  it('createRoom and joinRoom report an invalid game id as JoinError reason game', async () => {
    const net = new FakeNet();
    const deps = () => ({
      signal: new SignalClient({ signalUrl: 'ws://fake', game: '-bad', version: 'v1' }, { socket: vi.fn<SocketFactory>() }),
      links: net.factory('X'),
      version: 'v1',
    });
    const e1 = await settle(createRoom(deps(), { name: 'r', hostName: 'h', max: 4 })).catch(e => e);
    expect(e1).toBeInstanceOf(JoinError);
    expect(e1).toMatchObject({ reason: 'game' });
    const e2 = await settle(joinRoom(deps(), { code: 'ABCDEF' }, 'x')).catch(e => e);
    expect(e2).toMatchObject({ reason: 'game' });
  });
});
