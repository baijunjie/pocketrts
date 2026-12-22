import { describe, expect, it } from 'vitest';
import { SignalCore, type Effect } from '../src/core.js';
import { CLOSE, DEFAULT_GAME_LIMITS, LIMITS, type ServerMsg } from '@pocketrts/net/protocol';

/** Messages received and closes recorded per connection */
function harness(now = { t: 0 }) {
  const core = new SignalCore({ now: () => now.t });
  const inbox = new Map<string, ServerMsg[]>();
  const closed = new Map<string, number>();
  const apply = (effects: Effect[]): void => {
    for (const e of effects) {
      if ('close' in e) closed.set(e.close, e.code);
      else inbox.get(e.to)?.push(e.msg);
    }
  };
  const conn = (net = 'lan', version: string | null = 'v1') => {
    const id = core.open(net);
    inbox.set(id, []);
    const c = {
      id,
      send: (m: object | string) => apply(core.message(id, typeof m === 'string' ? m : JSON.stringify(m))),
      msgs: () => inbox.get(id)!,
      last: () => inbox.get(id)!.at(-1),
      take: () => inbox.get(id)!.splice(0),
      close: () => apply(core.close(id)),
    };
    if (version) {
      c.send({ t: 'hello', version });
      // Drop the limits answered to hello (covered by its own test)
      c.take();
    }
    return c;
  };
  return { core, conn, closed, now };
}

function hostRoom(h: ReturnType<typeof harness>, opts: object = {}, net = 'lan') {
  const host = h.conn(net);
  host.send({ t: 'host', name: 'room', hostName: 'Alice', max: 4, ...opts });
  const hosted = host.msgs().find(m => m.t === 'hosted') as Extract<ServerMsg, { t: 'hosted' }>;
  host.take();
  return { host, room: hosted.room, code: hosted.code };
}

describe('room registry and network lists', () => {
  it('hosting returns a room id and a 6-character code (no confusable characters); watchers on the network get the list', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    expect(w.take()).toEqual([{ t: 'rooms', list: [] }]);
    const { room, code } = hostRoom(h, { password: 'secret' });
    expect(code).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/);
    expect(w.last()).toEqual({
      t: 'rooms',
      list: [{ room, name: 'room', hostName: 'Alice', players: 1, max: 4, state: 'lobby', version: 'v1', locked: true }],
    });
  });

  it('the list holds only rooms under the same network key', () => {
    const h = harness();
    const near = h.conn('net-a');
    const far = h.conn('net-b');
    near.send({ t: 'watch' });
    far.send({ t: 'watch' });
    hostRoom(h, {}, 'net-a');
    expect((near.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(1);
    expect(far.take()).toEqual([{ t: 'rooms', list: [] }]);
  });

  it('host reports taken / offered places: the list shows them, a full room refuses joins; offering more than max is dropped', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const { host } = hostRoom(h);
    host.send({ t: 'update', players: 3, state: 'lobby', seats: 3 });
    const room = (w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0];
    expect(room).toMatchObject({ players: 3, max: 3 });
    const j = h.conn();
    j.send({ t: 'join', room: room.room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'full' });
    host.send({ t: 'update', players: 3, state: 'lobby', seats: 4 });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0]).toMatchObject({ players: 3, max: 4 });
    host.send({ t: 'update', players: 3, state: 'lobby', seats: 5 });
    expect(h.closed.has(host.id)).toBe(false);
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0]).toMatchObject({ players: 3, max: 4 });
  });

  it('pushes on host updates; stops after unwatch', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const { host } = hostRoom(h);
    host.send({ t: 'update', players: 3, state: 'playing' });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0]).toMatchObject({ players: 3, state: 'playing' });
    w.send({ t: 'unwatch' });
    w.take();
    host.send({ t: 'update', players: 2, state: 'playing' });
    expect(w.msgs()).toHaveLength(0);
  });

  it('room codes are unique among live rooms (redrawn on collision)', () => {
    let i = 0;
    // The first two rooms get the same random sequence; the second must redraw
    const seq = [...Array(30).fill(0.1), ...Array(30).fill(0.1), ...Array(30).fill(0.5)];
    const core = new SignalCore({ rand: () => seq[i++ % seq.length] });
    const codes: string[] = [];
    for (let k = 0; k < 2; k++) {
      const id = core.open('lan');
      core.message(id, JSON.stringify({ t: 'hello', version: 'v1' }));
      const out = core.message(id, JSON.stringify({ t: 'host', name: 'r', hostName: 'h', max: 2 }));
      const hosted = out.find(e => 'to' in e && e.msg.t === 'hosted') as { msg: { code: string } };
      codes.push(hosted.msg.code);
    }
    expect(codes[0]).not.toBe(codes[1]);
  });

  it('stores only password hashes', () => {
    const h = harness();
    const { host } = hostRoom(h, { password: 'secret' });
    const saved = JSON.stringify(h.core.state(host.id));
    expect(saved).not.toContain('secret');
  });

  it('a host leaving withdraws the room: the list updates and handshaking joiners are told', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const { host, room } = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', room });
    j.take();
    host.close();
    expect(j.take()).toEqual([{ t: 'gone', room }]);
    expect(w.last()).toEqual({ t: 'rooms', list: [] });
    j.send({ t: 'join', room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'no-room' });
  });
});

describe('join', () => {
  it('joins by room id or room code (any network, code case-insensitive): host gets peer, joiner gets joining', () => {
    const h = harness();
    const { host, room, code } = hostRoom(h);
    const j = h.conn('elsewhere');
    j.send({ t: 'join', code: code.toLowerCase() });
    expect(host.take()).toEqual([{ t: 'peer', peer: j.id }]);
    expect(j.take()).toEqual([{ t: 'joining', room, peer: host.id }]);
    const k = h.conn();
    k.send({ t: 'join', room });
    expect(k.last()).toEqual({ t: 'joining', room, peer: host.id });
  });

  it('refused when the room is missing, full, playing, on another version, or without hello', () => {
    const h = harness();
    const { host, room } = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', code: 'AAAAAA' });
    expect(j.last()).toEqual({ t: 'refused', reason: 'no-room' });
    const v = h.conn('lan', 'v2');
    v.send({ t: 'join', room });
    expect(v.last()).toEqual({ t: 'refused', reason: 'version' });
    const n = h.conn('lan', null);
    n.send({ t: 'join', room });
    expect(n.last()).toEqual({ t: 'refused', reason: 'no-hello' });
    host.send({ t: 'update', players: 4, state: 'lobby' });
    j.send({ t: 'join', room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'full' });
    host.send({ t: 'update', players: 2, state: 'playing' });
    j.send({ t: 'join', room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'playing' });
    // A host cannot join its own room
    host.send({ t: 'join', room });
    expect(host.last()).toEqual({ t: 'refused', reason: 'no-room' });
  });

  it('password check: wrong is refused, too many in a row disconnects, a correct one resets the count', () => {
    const h = harness();
    const { room } = hostRoom(h, { password: 'pw' });
    const j = h.conn();
    j.send({ t: 'join', room, password: 'x' });
    expect(j.last()).toEqual({ t: 'refused', reason: 'password' });
    j.send({ t: 'join', room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'password' });
    j.send({ t: 'join', room, password: 'pw' });
    expect(j.last()?.t).toBe('joining');
    const k = h.conn();
    for (let i = 0; i < LIMITS.passwordTries; i++) k.send({ t: 'join', room, password: 'bad' });
    expect(h.closed.get(k.id)).toBe(CLOSE.password);
    expect(h.core.state(k.id)).toBeUndefined();
  });
});

describe('forwarding', () => {
  it('forwards only between a host and connections joining its room, tagged with the sender', () => {
    const h = harness();
    const { host, room } = hostRoom(h);
    const j = h.conn();
    const stranger = h.conn();
    j.send({ t: 'join', room });
    host.take();
    j.take();
    j.send({ t: 'signal', to: host.id, data: { sdp: 'offer' } });
    expect(host.take()).toEqual([{ t: 'signal', from: j.id, data: { sdp: 'offer' } }]);
    host.send({ t: 'signal', to: j.id, data: { sdp: 'answer' } });
    expect(j.take()).toEqual([{ t: 'signal', from: host.id, data: { sdp: 'answer' } }]);
    // An unrelated connection cannot send to the host, nor the host to it
    stranger.send({ t: 'signal', to: host.id, data: 1 });
    host.send({ t: 'signal', to: stranger.id, data: 1 });
    expect(host.msgs()).toHaveLength(0);
    expect(stranger.msgs()).toHaveLength(0);
  });
});

describe('limits', () => {
  it('disconnects on oversized or too frequent messages', () => {
    const h = harness();
    const big = h.conn();
    big.send({ t: 'hello', version: 'x'.repeat(LIMITS.msgBytes) });
    expect(h.closed.get(big.id)).toBe(CLOSE.limit);
    const spam = h.conn();
    for (let i = 0; i < LIMITS.burst + 5; i++) spam.send({ t: 'unwatch' });
    expect(h.closed.get(spam.id)).toBe(CLOSE.limit);
    // A steady pace is not limited
    const ok = h.conn();
    for (let i = 0; i < LIMITS.burst * 3; i++) {
      h.now.t += 1000 / LIMITS.perSecond;
      ok.send({ t: 'unwatch' });
    }
    expect(h.closed.has(ok.id)).toBe(false);
  });

  it('rooms per network key are capped: extra hosting is refused (reason rooms), connection kept', () => {
    const h = harness();
    for (let i = 0; i < DEFAULT_GAME_LIMITS.roomsPerNet; i++) hostRoom(h);
    const extra = h.conn();
    extra.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(extra.last()).toEqual({ t: 'refused', reason: 'rooms' });
    expect(h.closed.has(extra.id)).toBe(false);
    // The connection can still watch the list
    extra.send({ t: 'watch' });
    expect((extra.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(DEFAULT_GAME_LIMITS.roomsPerNet);
    // Other networks are not affected
    const other = hostRoom(h, {}, 'net-b');
    expect(other.code).toBeTruthy();
  });

  it('malformed messages disconnect', () => {
    const h = harness();
    for (const bad of ['not json', '{"t":"nope"}', '{"t":"host","name":"r","hostName":"h","max":"4"}', '{"t":"join"}']) {
      const c = h.conn();
      c.send(bad);
      expect(h.closed.get(c.id), bad).toBe(CLOSE.protocol);
    }
  });

  it('hello is answered with the game limits, every time', () => {
    const h = harness();
    const c = h.conn('lan', null);
    c.send({ t: 'hello', version: 'v1' });
    c.send({ t: 'hello', version: 'v2' });
    expect(c.take()).toEqual([
      { t: 'limits', limits: DEFAULT_GAME_LIMITS },
      { t: 'limits', limits: DEFAULT_GAME_LIMITS },
    ]);
  });

  it('a room size outside the limits is refused with limits: the connection stays, and a room it already hosts is withdrawn', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const { host } = hostRoom(h);
    w.take();
    host.send({ t: 'host', name: 'r', hostName: 'h', max: DEFAULT_GAME_LIMITS.maxPlayers + 1 });
    expect(host.take()).toEqual([{ t: 'refused', reason: 'limits' }]);
    expect(h.closed.has(host.id)).toBe(false);
    // The old room left the list (the client forgets its room on a refusal too)
    expect(w.take()).toEqual([{ t: 'rooms', list: [] }]);
    // Without hello, no-hello still comes first
    const anon = h.conn('lan', null);
    anon.send({ t: 'host', name: 'r', hostName: 'h', max: 99 });
    expect(anon.last()).toEqual({ t: 'refused', reason: 'no-hello' });
  });

  it('any refused host request withdraws the room the connection already hosts: its code stops resolving and handshaking joiners get gone', () => {
    const long = 'x'.repeat(LIMITS.textLen + 1);
    for (const [req, reason] of [
      [{ name: '' }, 'text'],
      [{ hostName: long }, 'text'],
      [{ password: long }, 'text'],
      [{ max: 1 }, 'limits'],
    ] as const) {
      const h = harness();
      const w = h.conn();
      w.send({ t: 'watch' });
      const { host, room, code } = hostRoom(h);
      const j = h.conn();
      j.send({ t: 'join', room });
      j.take();
      host.take();
      w.take();
      host.send(Object.assign({ t: 'host', name: 'r', hostName: 'h', max: 4 }, req));
      expect(host.take(), JSON.stringify(req)).toEqual([{ t: 'refused', reason }]);
      expect(j.take()).toEqual([{ t: 'gone', room }]);
      expect(w.last()).toEqual({ t: 'rooms', list: [] });
      expect(h.core.state(host.id)?.room).toBeUndefined();
      const k = h.conn();
      k.send({ t: 'join', code });
      expect(k.last()).toEqual({ t: 'refused', reason: 'no-room' });
    }
  });

  it('a host refused at the network room cap loses its old room, which is not counted: re-hosting validly still succeeds', () => {
    const h = harness();
    const hosts = Array.from({ length: DEFAULT_GAME_LIMITS.roomsPerNet }, () => hostRoom(h));
    const w = h.conn();
    w.send({ t: 'watch' });
    hosts[0].host.send({ t: 'host', name: '', hostName: 'h', max: 2 });
    expect(hosts[0].host.last()).toEqual({ t: 'refused', reason: 'text' });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(DEFAULT_GAME_LIMITS.roomsPerNet - 1);
    // A newcomer takes the freed place; now the first host is refused with rooms, its own (withdrawn) room not counted
    hostRoom(h);
    hosts[0].host.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(hosts[0].host.last()).toEqual({ t: 'refused', reason: 'rooms' });
    // Another host re-hosting at the cap still succeeds: its own old room does not count
    hosts[1].host.send({ t: 'host', name: 'again', hostName: 'h', max: 2 });
    expect(hosts[1].host.last()?.t).toBe('hosted');
  });

  it('a hello refused with text clears a version given earlier: host and join are refused with no-hello until a valid hello', () => {
    const h = harness();
    const { room } = hostRoom(h);
    const c = h.conn();
    c.send({ t: 'hello', version: '' });
    expect(c.take()).toEqual([{ t: 'refused', reason: 'text' }]);
    expect(h.core.state(c.id)?.version).toBeUndefined();
    c.send({ t: 'join', room });
    expect(c.take()).toEqual([{ t: 'refused', reason: 'no-hello' }]);
    c.send({ t: 'host', name: 'r', hostName: 'h', max: 4 });
    expect(c.take()).toEqual([{ t: 'refused', reason: 'no-hello' }]);
    c.send({ t: 'hello', version: 'v1' });
    c.send({ t: 'join', room });
    expect(c.last()?.t).toBe('joining');
  });

  it('update before hosting is ignored, not disconnected (a new host may report before re-hosting)', () => {
    const h = harness();
    const c = h.conn();
    c.send({ t: 'update', players: 2, state: 'lobby' });
    expect(h.closed.has(c.id)).toBe(false);
    expect(c.msgs()).toEqual([]);
  });
});

describe('restore after eviction', () => {
  it('after rebuilding from saved connection states, rooms, lists, joins and forwarding work as before', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const { host, room, code } = hostRoom(h, { password: 'pw' });
    const j = h.conn();
    j.send({ t: 'join', room, password: 'pw' });
    const states = [w.id, host.id, j.id].map(id => JSON.parse(JSON.stringify(h.core.state(id))));
    const core2 = new SignalCore();
    core2.restore(states);
    const out = core2.message(j.id, JSON.stringify({ t: 'signal', to: host.id, data: 'x' }));
    expect(out).toEqual([{ to: host.id, msg: { t: 'signal', from: j.id, data: 'x' } }]);
    const k = core2.open('lan');
    core2.message(k, JSON.stringify({ t: 'hello', version: 'v1' }));
    expect(core2.message(k, JSON.stringify({ t: 'join', code, password: 'pw' }))).toContainEqual({ to: k, msg: { t: 'joining', room, peer: host.id } });
    const gone = core2.close(host.id);
    expect(gone).toContainEqual({ to: w.id, msg: { t: 'rooms', list: [] } });
  });

  it('takeDirty lists connections whose state changed, excluding closed ones', () => {
    const h = harness();
    const a = h.conn();
    const b = h.conn();
    h.core.takeDirty();
    a.send({ t: 'watch' });
    b.close();
    expect(h.core.takeDirty()).toEqual([a.id]);
  });
});

describe('passwords and room codes', () => {
  it('rooms without a password admit anyone with the code (including an empty password, or an extra one when joining)', () => {
    const h = harness();
    const open = hostRoom(h);
    const blank = hostRoom(h, { password: '' });
    const w = h.conn();
    w.send({ t: 'watch' });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list.map(r => r.locked)).toEqual([false, false]);
    const j = h.conn('elsewhere');
    j.send({ t: 'join', code: open.code });
    expect(j.last()?.t).toBe('joining');
    const k = h.conn('elsewhere');
    k.send({ t: 'join', code: blank.code, password: 'whatever' });
    expect(k.last()?.t).toBe('joining');
  });

  it('room codes ignore case, whitespace and hyphens', () => {
    const h = harness();
    const { code, room } = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', code: `${code.slice(0, 3)}-${code.slice(3)}`.toLowerCase() });
    expect(j.last()).toMatchObject({ t: 'joining', room });
    const k = h.conn();
    k.send({ t: 'join', code: ` ${code.slice(0, 2)} ${code.slice(2)} ` });
    expect(k.last()).toMatchObject({ t: 'joining', room });
  });

  it('a wrong password does not register the joiner as joining: it cannot forward handshakes to the host', () => {
    const h = harness();
    const { host, room } = hostRoom(h, { password: 'pw' });
    const j = h.conn();
    j.send({ t: 'join', room, password: 'bad' });
    j.send({ t: 'signal', to: host.id, data: 'x' });
    expect(host.msgs()).toHaveLength(0);
  });
});

describe('re-hosting and room state', () => {
  it('hosting again on the same connection: the old room and code are void, handshaking joiners get gone, the new room is joinable', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const first = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', room: first.room });
    j.take();
    first.host.send({ t: 'host', name: 'new room', hostName: 'Bob', max: 6 });
    const hosted = first.host.last() as Extract<ServerMsg, { t: 'hosted' }>;
    expect(hosted.t).toBe('hosted');
    expect(hosted.code).not.toBe(first.code);
    expect(j.take()).toEqual([{ t: 'gone', room: first.room }]);
    const late = h.conn();
    late.send({ t: 'join', code: first.code });
    expect(late.last()).toEqual({ t: 'refused', reason: 'no-room' });
    late.send({ t: 'join', code: hosted.code });
    expect(late.last()).toMatchObject({ t: 'joining', room: hosted.room, peer: first.host.id });
    // The list holds only the new room, with the new host name
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toEqual([
      { room: hosted.room, name: 'new room', hostName: 'Bob', players: 1, max: 6, state: 'lobby', version: 'v1', locked: false },
    ]);
  });

  it('with the network at its room cap, an existing host can still re-host', () => {
    const h = harness();
    const hosts = Array.from({ length: DEFAULT_GAME_LIMITS.roomsPerNet }, () => hostRoom(h));
    hosts[0].host.send({ t: 'host', name: 'again', hostName: 'h', max: 2 });
    expect(h.closed.has(hosts[0].host.id)).toBe(false);
    expect(hosts[0].host.last()?.t).toBe('hosted');
  });

  it('updates before hosting are ignored; after hosting, out-of-range values are dropped without disconnecting', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const a = h.conn();
    a.send({ t: 'update', players: 1, state: 'lobby' });
    expect(h.closed.has(a.id)).toBe(false);
    const { host } = hostRoom(h, { max: 4 });
    host.send({ t: 'update', players: 2, state: 'lobby', seats: 3 });
    w.take();
    for (const bad of [
      { players: 5, state: 'lobby' },
      { players: 0, state: 'lobby' },
      { players: 1.5, state: 'lobby' },
      { players: 2, state: 'gone' },
      { players: 2, state: 'lobby', seats: 0 },
      { players: 2, state: 'lobby', seats: 5 },
    ]) {
      host.send({ t: 'update', ...bad });
      expect(h.closed.has(host.id), JSON.stringify(bad)).toBe(false);
    }
    expect(w.take()).toEqual([]);
    expect(host.msgs()).toEqual([]);
    w.send({ t: 'watch' });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0]).toMatchObject({ players: 2, max: 3, state: 'lobby' });
    // Wrong types are still malformed
    for (const bad of ['{"t":"update","players":"2","state":"lobby"}', '{"t":"update","players":2,"state":1}', '{"t":"update","players":2,"state":"lobby","seats":"3"}']) {
      const { host: x } = hostRoom(h, { max: 4 });
      x.send(bad);
      expect(h.closed.get(x.id), bad).toBe(CLOSE.protocol);
    }
  });

  it('hosting without hello is refused and not registered', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    w.take();
    const n = h.conn('lan', null);
    n.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(n.last()).toEqual({ t: 'refused', reason: 'no-hello' });
    expect(w.msgs()).toHaveLength(0);
  });

  it('back to the lobby after playing (update from backToRoom): joinable again', () => {
    const h = harness();
    const { host, room } = hostRoom(h);
    host.send({ t: 'update', players: 2, state: 'playing' });
    const j = h.conn();
    j.send({ t: 'join', room });
    expect(j.last()).toEqual({ t: 'refused', reason: 'playing' });
    host.send({ t: 'update', players: 2, state: 'lobby' });
    j.send({ t: 'join', room });
    expect(j.last()?.t).toBe('joining');
  });

  it('watching sends the current list at once; changes on other networks are not pushed', () => {
    const h = harness();
    hostRoom(h, {}, 'net-a');
    const a = h.conn('net-a');
    const b = h.conn('net-b');
    a.send({ t: 'watch' });
    b.send({ t: 'watch' });
    expect((a.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(1);
    expect((b.last() as Extract<ServerMsg, { t: 'rooms' }>).list).toHaveLength(0);
    b.take();
    const other = hostRoom(h, {}, 'net-a');
    other.host.send({ t: 'update', players: 2, state: 'lobby' });
    expect(b.msgs()).toHaveLength(0);
  });
});

describe('versions and networks', () => {
  it('only the same version may join; list entries carry the host\'s version', () => {
    const h = harness();
    const host = h.conn('lan', 'build-9');
    host.send({ t: 'host', name: 'r', hostName: 'h', max: 4 });
    const w = h.conn('lan', 'build-9');
    w.send({ t: 'watch' });
    expect((w.last() as Extract<ServerMsg, { t: 'rooms' }>).list[0].version).toBe('build-9');
    const same = h.conn('far', 'build-9');
    const diff = h.conn('far', 'build-10');
    const code = (host.msgs().find(m => m.t === 'hosted') as Extract<ServerMsg, { t: 'hosted' }>).code;
    same.send({ t: 'join', code });
    diff.send({ t: 'join', code });
    expect(same.last()?.t).toBe('joining');
    expect(diff.last()).toEqual({ t: 'refused', reason: 'version' });
  });
});

describe('forwarding edge cases', () => {
  it('a joiner can only send to the host it is joining, not to other joiners or hosts', () => {
    const h = harness();
    const a = hostRoom(h);
    const b = hostRoom(h);
    const j1 = h.conn();
    const j2 = h.conn();
    j1.send({ t: 'join', room: a.room });
    j2.send({ t: 'join', room: a.room });
    for (const c of [a.host, b.host, j1, j2]) c.take();
    j1.send({ t: 'signal', to: j2.id, data: 1 });
    j1.send({ t: 'signal', to: b.host.id, data: 1 });
    a.host.send({ t: 'signal', to: j1.id, data: 'ok' });
    // b's host cannot send to a's joiner
    b.host.send({ t: 'signal', to: j1.id, data: 'nope' });
    expect(j2.msgs()).toHaveLength(0);
    expect(b.host.msgs()).toHaveLength(0);
    expect(j1.take()).toEqual([{ t: 'signal', from: a.host.id, data: 'ok' }]);
  });

  it('drops silently when the target is gone; after the host withdraws, joiner handshakes are no longer forwarded', () => {
    const h = harness();
    const { host, room } = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', room });
    j.send({ t: 'signal', to: 'nobody', data: 1 });
    expect(h.closed.size).toBe(0);
    host.close();
    j.take();
    const out = h.core.message(j.id, JSON.stringify({ t: 'signal', to: host.id, data: 1 }));
    expect(out).toEqual([]);
  });
});

describe('limit edge cases', () => {
  it('size counts bytes: multi-byte messages over the limit disconnect, those under pass', () => {
    const h = harness();
    const big = h.conn();
    big.send({ t: 'signal', to: 'x', data: '€'.repeat(6000) });
    expect(h.closed.get(big.id)).toBe(CLOSE.limit);
    const ok = h.conn();
    ok.send({ t: 'signal', to: 'x', data: 'a'.repeat(LIMITS.msgBytes - 100) });
    expect(h.closed.has(ok.id)).toBe(false);
  });

  it('the token bucket refills over time: after running out, waiting allows sending again', () => {
    const h = harness();
    const c = h.conn();
    for (let i = 0; i < LIMITS.burst - 2; i++) c.send({ t: 'unwatch' });
    h.now.t += 5000;
    for (let i = 0; i < LIMITS.burst - 2; i++) c.send({ t: 'unwatch' });
    expect(h.closed.has(c.id)).toBe(false);
  });

  it('room size bounds, text lengths and types are validated', () => {
    const h = harness();
    const ok = (extra: object): boolean => {
      const c = h.conn();
      c.send({ t: 'host', name: 'r', hostName: 'h', max: 4, ...extra });
      return !h.closed.has(c.id);
    };
    // A room size outside the game's limits is refused with limits and keeps the connection (see the next test)
    const hosts = (max: unknown): ServerMsg | undefined => {
      const c = h.conn();
      c.send({ t: 'host', name: 'r', hostName: 'h', max });
      expect(h.closed.has(c.id), String(max)).toBe(false);
      return c.last();
    };
    expect(hosts(DEFAULT_GAME_LIMITS.minPlayers)?.t).toBe('hosted');
    expect(hosts(DEFAULT_GAME_LIMITS.maxPlayers)?.t).toBe('hosted');
    expect(hosts(DEFAULT_GAME_LIMITS.minPlayers - 1)).toEqual({ t: 'refused', reason: 'limits' });
    expect(hosts(DEFAULT_GAME_LIMITS.maxPlayers + 1)).toEqual({ t: 'refused', reason: 'limits' });
    expect(hosts(2.5)).toEqual({ t: 'refused', reason: 'limits' });
    expect(ok({ max: '4' })).toBe(false);
    expect(ok({ max: null })).toBe(false);
    expect(ok({ password: 123 })).toBe(false);
    expect(ok({ name: 5 })).toBe(false);
    // Text of the right type but an invalid length is refused with text (see "text fields")
    expect(hosts(4)).toMatchObject({ t: 'hosted' });
    expect(ok({ hostName: 'x'.repeat(LIMITS.textLen) })).toBe(true);
  });

  it('hello needs a version string; join needs exactly one of room id or room code; wrong types are malformed', () => {
    const h = harness();
    for (const bad of [
      '{"t":"hello"}',
      '{"t":"hello","version":5}',
      '{"t":"join","room":5}',
      '{"t":"join","code":"ABCDEF","password":1}',
      '{"t":"host","name":"r","hostName":["h"],"max":4}',
      '{"t":"join","room":"a","code":"b"}',
      '{"t":"signal","to":"","data":1}',
      '{"t":"signal","to":"x"}',
      '[1,2]',
      'null',
      '{"t":"update","players":"1","state":"lobby"}',
    ]) {
      const c = h.conn('lan', null);
      c.send(bad);
      expect(h.closed.get(c.id), bad).toBe(CLOSE.protocol);
    }
  });

  it('text fields: an empty or too long text is refused with text and keeps the connection', () => {
    const h = harness();
    const long = 'x'.repeat(LIMITS.textLen + 1);
    const { room, code } = hostRoom(h, { password: 'pw' });
    const refusedWith = (c: ReturnType<typeof h.conn>, m: object): ServerMsg | undefined => {
      c.take();
      c.send(m);
      expect(h.closed.has(c.id), JSON.stringify(m)).toBe(false);
      return c.take().at(-1);
    };
    const c = h.conn();
    for (const extra of [{ name: '' }, { hostName: '' }, { name: long }, { hostName: long }, { password: long }]) {
      expect(refusedWith(c, { t: 'host', name: 'r', hostName: 'h', max: 4, ...extra }), JSON.stringify(extra)).toEqual({ t: 'refused', reason: 'text' });
    }
    // Multi-byte text is measured in UTF-16 code units, as the client measures it
    expect(refusedWith(c, { t: 'host', name: '€'.repeat(LIMITS.textLen), hostName: 'h', max: 4 })?.t).toBe('hosted');
    for (const m of [{ t: 'join', room: long }, { t: 'join', code: long }, { t: 'join', room, password: long }]) {
      expect(refusedWith(c, m), JSON.stringify(m)).toEqual({ t: 'refused', reason: 'text' });
    }
    // A too long password is not a wrong password: it does not count towards the disconnect
    for (let i = 0; i < LIMITS.passwordTries; i++) refusedWith(c, { t: 'join', code, password: long });
    expect(h.closed.has(c.id)).toBe(false);
    // hello with an empty or too long version is refused and leaves the connection without a version
    const v = h.conn('lan', null);
    expect(refusedWith(v, { t: 'hello', version: '' })).toEqual({ t: 'refused', reason: 'text' });
    expect(refusedWith(v, { t: 'hello', version: long })).toEqual({ t: 'refused', reason: 'text' });
    expect(refusedWith(v, { t: 'join', room })).toEqual({ t: 'refused', reason: 'no-hello' });
    expect(refusedWith(v, { t: 'hello', version: 'v1' })?.t).toBe('limits');
    expect(refusedWith(v, { t: 'join', room, password: 'pw' })?.t).toBe('joining');
  });

  it('messages from a closed connection are ignored and do not revive it', () => {
    const h = harness();
    const c = h.conn();
    c.close();
    expect(h.core.message(c.id, JSON.stringify({ t: 'watch' }))).toEqual([]);
    expect(h.core.state(c.id)).toBeUndefined();
    expect(h.core.size).toBe(0);
  });
});

describe('restore after eviction (more)', () => {
  it('a joiner whose host is gone is no longer joining after restore', () => {
    const h = harness();
    const { host, room } = hostRoom(h);
    const j = h.conn();
    j.send({ t: 'join', room });
    // Only the joiner's state was saved (the host's connection is gone)
    const states = [JSON.parse(JSON.stringify(h.core.state(j.id)))];
    host.close();
    const core2 = new SignalCore();
    core2.restore(states);
    const out = core2.message(j.id, JSON.stringify({ t: 'signal', to: host.id, data: 1 }));
    expect(out).toEqual([]);
    expect(core2.state(j.id)?.joining).toBeUndefined();
  });

  it('after restore the list holds the restored rooms, and a host leaving still withdraws its room', () => {
    const h = harness();
    const w = h.conn();
    w.send({ t: 'watch' });
    const a = hostRoom(h, { name: 'room A' });
    const b = hostRoom(h, { name: 'room B', password: 'pw' });
    const states = [w.id, a.host.id, b.host.id].map(id => JSON.parse(JSON.stringify(h.core.state(id))));
    const core2 = new SignalCore();
    core2.restore(states);
    expect(core2.size).toBe(3);
    const watch = core2.message(w.id, JSON.stringify({ t: 'watch' }));
    const list = (watch[0] as { msg: Extract<ServerMsg, { t: 'rooms' }> }).msg.list;
    expect(list.map(r => [r.name, r.locked]).sort()).toEqual([['room A', false], ['room B', true]]);
    const gone = core2.close(a.host.id);
    expect(gone).toContainEqual({ to: w.id, msg: { t: 'rooms', list: [expect.objectContaining({ name: 'room B' })] } });
  });
});

describe('private matches', () => {
  it('rotates invitations, scopes handshakes, and preserves the lease and credentials over hibernation', () => {
    const h = harness(), { host } = hostRoom(h);
    const member = h.conn(), outsider = h.conn(), wrong = h.conn('other', 'v2');
    host.send({ t: 'start-match', self: 0, ids: [0, 5] });
    const started = host.last() as Extract<ServerMsg, { t: 'started' }>;
    const invitation = started.tickets[1];
    member.send({ t: 'bind-match', ticket: invitation });
    const { ticket } = member.last() as Extract<ServerMsg, { t: 'bound' }>;
    expect(ticket.token).not.toEqual(invitation.token);
    member.close();
    outsider.send({ t: 'bind-match', ticket: invitation });
    expect(outsider.last()).toEqual({ t: 'match-error', reason: 'expired' });
    wrong.send({ t: 'resume-match', ticket });
    expect(wrong.last()).toEqual({ t: 'match-error', reason: 'version' });
    outsider.send({ t: 'resume-match', ticket });
    expect(host.last()).toEqual({ t: 'returning', peer: outsider.id, id: 5 });
    outsider.send({ t: 'claim', term: 1, serial: 1 });
    expect(outsider.last()).toEqual({ t: 'match-error', reason: 'unavailable' });
    outsider.send({ t: 'signal', to: host.id, data: 'offer' });
    expect(host.last()).toEqual({ t: 'signal', from: outsider.id, data: 'offer' });
    host.take();
    wrong.send({ t: 'signal', to: host.id, data: 'injected' });
    expect(host.take()).toEqual([]);
    host.send({ t: 'vacate', id: 5 });
    host.send({ t: 'activate', id: 5, peer: member.id });
    expect(h.core.state(outsider.id)?.binding?.pending).toBe(true);
    host.send({ t: 'activate', id: 5, peer: outsider.id });
    const states = [host.id, outsider.id].map(id => JSON.parse(JSON.stringify(h.core.state(id))));
    expect(JSON.stringify(states)).not.toContain(ticket.token);
    const restored = new SignalCore({ now: () => h.now.t });
    restored.restore(states);
    restored.close(host.id);
    const claim = JSON.stringify({ t: 'claim', term: 1, serial: 2 });
    expect(restored.message(outsider.id, claim)).toEqual([]);
    h.now.t = 13_000;
    expect(restored.message(outsider.id, claim)).toEqual([
      { to: outsider.id, msg: { t: 'authority', host: 5, term: 2, serial: 2 } },
    ]);
    expect(restored.message(outsider.id, JSON.stringify({ t: 'lease', term: 1, serial: 3 })))
      .toEqual([{ to: outsider.id, msg: { t: 'match-error', reason: 'unavailable' } }]);
  });
});
