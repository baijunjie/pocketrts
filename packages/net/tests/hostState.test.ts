import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { HostState } from '../src/hostState.js';
import { PING_MS, PING_MISSES, type RoomSession } from '../src/room.js';
import { World, tick } from './harness.js';

/** Test state: who is in the room (kept by the member hooks) and the requests applied, in order. */
interface S {
  members: number[];
  log: string[];
}
/** `add` is appended to the log as `from:add`; with `need`, only a host whose id is `need` accepts it. */
interface R {
  add: string;
  need?: number;
}

const isS = (v: unknown): v is S =>
  typeof v === 'object' && v !== null && Array.isArray((v as S).members) && Array.isArray((v as S).log);

function sync(session: RoomSession) {
  const ch = channels(session).channel('state');
  const hs = new HostState<S, R>(ch, {
    initial: () => ({ members: [session.self], log: [] }),
    reduce: (s, from, r) => {
      if (typeof r?.add !== 'string') return null;
      if (r.need !== undefined && r.need !== session.host) return null;
      return { ...s, log: [...s.log, `${from}:${r.add}`] };
    },
    memberJoined: (s, id) => ({ ...s, members: [...s.members, id].sort((x, y) => x - y) }),
    memberLeft: (s, id) => ({ ...s, members: s.members.filter(m => m !== id) }),
    reconcile: (s, members) => ({ ...s, members: [...members.keys()] }),
    isState: isS,
  });
  const changes: S[] = [];
  hs.onChange = s => changes.push(s);
  return Object.assign(hs, { changes });
}

let w: World;
beforeEach(() => {
  vi.useFakeTimers();
  w = new World();
});
afterEach(() => vi.useRealTimers());

/** Host A, members B and C, each with its HostState opened right after the session was created. */
async function three() {
  const a = await w.create('A');
  const sa = sync(a);
  const b = await w.join('B', a.code!);
  const sb = sync(b);
  const c = await w.join('C', a.code!);
  const sc = sync(c);
  await tick();
  return { a, b, c, sa, sb, sc };
}

/** Time for a peer to judge a silent link as gone, plus margin. */
const TIMEOUT = PING_MS * (PING_MISSES + 2);

describe('HostState', () => {
  it('the host starts from initial(); members get the whole state; everybody agrees', async () => {
    const { sa, sb, sc } = await three();
    for (const s of [sa, sb, sc]) expect(s.state).toEqual({ members: [0, 1, 2], log: [] });
    expect(sa.isHost).toBe(true);
    expect(sb.isHost).toBe(false);
  });

  it("a member's request takes effect only when the host's broadcast returns; rejected requests change nothing", async () => {
    const { sa, sb, sc } = await three();
    sb.request({ add: 'x' });
    expect(sb.state!.log).toEqual([]);
    await tick();
    for (const s of [sa, sb, sc]) expect(s.state!.log).toEqual(['1:x']);
    const before = sc.changes.length;
    sb.request({ add: 'y', need: 99 });
    await tick();
    for (const s of [sa, sb, sc]) expect(s.state!.log).toEqual(['1:x']);
    expect(sc.changes.length).toBe(before);
  });

  it("the host's own requests apply at once and are broadcast", async () => {
    const { sa, sb, sc } = await three();
    sa.request({ add: 'h' });
    expect(sa.state!.log).toEqual(['0:h']);
    await tick();
    expect(sb.state!.log).toEqual(['0:h']);
    expect(sc.state!.log).toEqual(['0:h']);
  });

  it('members ignore state from anyone but the current host, and malformed state', async () => {
    const { b, sb, sc } = await three();
    // B is not host: a "state" it sends on the channel is not a broadcast
    channels(b).channel('forge').send('all', 'unrelated');
    sb.channel.send('all', { t: 'state', s: { members: [], log: ['forged'] }, a: [] });
    await tick();
    expect(sc.state).toEqual({ members: [0, 1, 2], log: [] });
  });

  it('members ignore malformed broadcasts from the host', async () => {
    const { sa, sc } = await three();
    const before = sc.changes.length;
    sa.channel.send('all', { t: 'state', s: { members: 'x' }, a: [] });
    await tick();
    expect(sc.state).toEqual({ members: [0, 1, 2], log: [] });
    expect(sc.changes.length).toBe(before);
    // A malformed list of handled requests is ignored on its own; the state still applies
    sa.channel.send('all', { t: 'state', s: { members: [], log: ['ok'] }, a: 'junk' });
    await tick();
    expect(sc.state).toEqual({ members: [], log: ['ok'] });
  });

  it('the host applies each numbered request once, even if it arrives again', async () => {
    const { sa, sb, sc } = await three();
    sb.channel.send(0, { t: 'req', n: 1, r: { add: 'dup' } });
    sb.channel.send(0, { t: 'req', n: 1, r: { add: 'dup' } });
    sb.channel.send(0, { t: 'req', n: 'x', r: { add: 'bad number' } });
    await tick();
    for (const s of [sa, sb, sc]) expect(s.state!.log).toEqual(['1:dup']);
  });

  it('member join and leave go through the host hooks', async () => {
    const { a, b, sa, sc } = await three();
    const d = await w.join('D', a.code!);
    const sd = sync(d);
    await tick();
    for (const s of [sa, sc, sd]) expect(s.state!.members).toEqual([0, 1, 2, 3]);
    b.leave();
    await tick();
    for (const s of [sa, sc, sd]) expect(s.state!.members).toEqual([0, 2, 3]);
  });

  it('a late joiner whose channel misses the first broadcast asks for a copy', async () => {
    const a = await w.create('A');
    const sa = sync(a);
    sa.request({ add: 'before' });
    const b = await w.join('B', a.code!);
    // Open the state channel only after the host's join broadcast has already arrived and been dropped
    await tick();
    const sb = sync(b);
    expect(sb.state).toBeNull();
    await tick();
    expect(sb.state).toEqual({ members: [0, 1], log: ['0:before'] });
  });

  describe('host migration', () => {
    it('the new host adopts the last state, reconciles it with the members and broadcasts it', async () => {
      const { a, sb, sc } = await three();
      sb.request({ add: 'kept' });
      await tick();
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      for (const s of [sb, sc]) expect(s.state).toEqual({ members: [1, 2], log: ['1:kept'] });
    });

    it('a member who leaves while the host changes is dropped by reconcile', async () => {
      const { a, c, sb } = await three();
      a.leave();
      c.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      expect(sb.state!.members).toEqual([1]);
    });

    it('a join cut short by the migration does not linger; joining the new host afterwards works', async () => {
      const { a, sb, sc } = await three();
      w.net.block('D', 'C');
      const failed: unknown[] = [];
      void w.join('D', a.code!).catch(e => failed.push(e));
      await tick(300);
      a.leave();
      await tick(2000);
      expect(failed).toHaveLength(1);
      for (const s of [sb, sc]) expect(s.state!.members).toEqual([1, 2]);
      const e = await w.join('E', sb.channel.session.code!);
      const se = sync(e);
      await tick();
      for (const s of [sb, sc, se]) expect(s.state!.members).toEqual([1, 2, e.self]);
    });

    it('a member that becomes host without ever receiving state starts from initial()', async () => {
      const a = await w.create('A');
      const b = await w.join('B', a.code!);
      await tick();
      // Only B runs HostState: A never broadcasts anything
      const sb = sync(b);
      await tick();
      expect(sb.state).toBeNull();
      a.leave();
      await tick(500);
      expect(sb.state).toEqual({ members: [1], log: [] });
    });

    it('a member still following the old host ignores the new host until it sees the change itself, then asks for a copy', async () => {
      const { a, sb, sc } = await three();
      // A's goodbye reaches B at once but never reaches C: C notices only by heartbeat timeout
      w.mute('A', 'C');
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      expect(sb.state!.members).toEqual([1, 2]);
      // C still follows A: B's broadcast is not from C's host
      expect(sc.channel.session.host).toBe(0);
      expect(sc.state!.members).toEqual([0, 1, 2]);
      await tick(TIMEOUT);
      expect(sc.channel.session.host).toBe(1);
      expect(sc.state).toEqual(sb.state);
    });
  });

  describe('requests across a host change', () => {
    it('a request sent to a host that is gone is resent to the new host and applied once', async () => {
      const { a, sb, sc } = await three();
      w.mute('A', 'C');
      w.mute('C', 'A');
      a.leave();
      await tick(500);
      // C still thinks A is host: this request goes to A and is lost
      sc.request({ add: 'lost?' });
      await tick(TIMEOUT);
      for (const s of [sb, sc]) expect(s.state!.log).toEqual(['2:lost?']);
    });

    it('a request the old host applied but whose broadcast the requester missed is not applied twice', async () => {
      const { a, sb, sc } = await three();
      // A applies C's request and broadcasts; B receives it, C does not, then A disappears
      w.filter('A', 'C', t => t.includes('"t":"state"'));
      sc.request({ add: 'once' });
      await tick();
      expect(sb.state!.log).toEqual(['2:once']);
      expect(sc.state!.log).toEqual([]);
      a.leave();
      await tick(500);
      for (const s of [sb, sc]) expect(s.state!.log).toEqual(['2:once']);
    });

    it('requests made right after the host change wait for the new host, so it does not drop them before it knows it is host', async () => {
      const { a, sb, sc } = await three();
      // C hears A's goodbye at once, B only by timeout: C follows B while B still follows A
      w.mute('A', 'B');
      a.leave();
      await tick(200);
      expect(sc.channel.session.host).toBe(1);
      expect(sb.channel.session.host).toBe(0);
      sc.request({ add: 'early' });
      await tick(TIMEOUT);
      expect(sb.isHost).toBe(true);
      for (const s of [sb, sc]) expect(s.state!.log).toEqual(['2:early']);
    });

    it('a request the old host rejected is not evaluated again by the new host', async () => {
      const { a, sb, sc } = await three();
      // Only host 1 would accept it: A (host 0) rejects it
      sc.request({ add: 'only-b', need: 1 });
      await tick();
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      for (const s of [sb, sc]) expect(s.state!.log).toEqual([]);
    });

    it('a member that becomes host applies its own requests the old host never handled', async () => {
      const { a, sb, sc } = await three();
      w.mute('B', 'A');
      sb.request({ add: 'mine' });
      await tick();
      expect(sb.state!.log).toEqual([]);
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      for (const s of [sb, sc]) expect(s.state!.log).toEqual(['1:mine']);
    });
  });

  describe('direct changes by the host', () => {
    it('set and update change the state on the host and broadcast it whole; no change broadcasts nothing', async () => {
      const { sa, sb, sc } = await three();
      sa.set({ ...sa.state!, log: ['set'] });
      expect(sa.state!.log).toEqual(['set']);
      await tick();
      for (const s of [sb, sc]) expect(s.state!.log).toEqual(['set']);
      sa.update(s => ({ ...s, log: [...s.log, 'upd'] }));
      await tick();
      for (const s of [sa, sb, sc]) expect(s.state!.log).toEqual(['set', 'upd']);
      const before = sb.changes.length;
      sa.update(s => s);
      sa.update(() => null);
      sa.set(sa.state!);
      await tick();
      expect(sb.changes.length).toBe(before);
    });

    it('set and update throw on a member and change nothing', async () => {
      const { sa, sb } = await three();
      expect(() => sb.set({ members: [], log: ['no'] })).toThrow(/only the host/);
      expect(() => sb.update(s => ({ ...s, log: ['no'] }))).toThrow(/only the host/);
      await tick();
      expect(sa.state!.log).toEqual([]);
      expect(sb.state!.log).toEqual([]);
    });

    it('a direct change keeps the handled request numbers, so requests are still applied once', async () => {
      const { sa, sb } = await three();
      sb.request({ add: 'x' });
      await tick();
      sa.update(s => ({ ...s, log: [...s.log, 'host'] }));
      await tick();
      expect(sb.state!.log).toEqual(['1:x', 'host']);
      expect((sb as unknown as { pending: unknown[] }).pending).toEqual([]);
    });
  });

  describe('a reconcile hook that returns null', () => {
    function quiet(session: RoomSession, paused: { on: boolean }) {
      const ch = channels(session).channel('state');
      const hs = new HostState<S, R>(ch, {
        initial: () => ({ members: [session.self], log: [] }),
        reduce: (s, from, r) => (typeof r?.add === 'string' ? { ...s, log: [...s.log, `${from}:${r.add}`] } : null),
        memberJoined: (s, id) => (paused.on ? s : { ...s, members: [...s.members, id] }),
        reconcile: (s, members) => (paused.on ? null : { ...s, members: [...members.keys()] }),
        isState: isS,
      });
      const changes: S[] = [];
      hs.onChange = s => changes.push(s);
      return Object.assign(hs, { changes });
    }

    it('keeps a new host from broadcasting when it takes over; a member asking for a copy still gets one', async () => {
      const paused = { on: false };
      const a = await w.create('A');
      quiet(a, paused);
      const b = await w.join('B', a.code!);
      const sb = quiet(b, paused);
      const c = await w.join('C', a.code!);
      const sc = quiet(c, paused);
      await tick();
      expect(sc.state!.members).toEqual([0, 1, 2]);
      paused.on = true;
      const changesBefore = sb.changes.length;
      let states = 0;
      w.filter('B', 'C', t => {
        if (t.includes('"t":"state"')) states++;
        return false;
      });
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      // Adopted as it was, without a change event; the only state C got is the answer to its own sync
      expect(sb.state).toEqual({ members: [0, 1, 2], log: [] });
      expect(sb.changes).toHaveLength(changesBefore);
      expect(states).toBe(1);
      expect(sc.state).toEqual(sb.state);
      // Requests keep working and are applied once
      sc.request({ add: 'r' });
      await tick(200);
      for (const s of [sb, sc]) expect(s.state).toEqual({ members: [0, 1, 2], log: ['2:r'] });
      // Once the game resumes, resync reconciles and broadcasts
      paused.on = false;
      sb.resync();
      await tick(200);
      for (const s of [sb, sc]) expect(s.state).toEqual({ members: [1, 2], log: ['2:r'] });
    });

    it('own unhandled requests of the new host are still applied and broadcast', async () => {
      const paused = { on: false };
      const a = await w.create('A');
      quiet(a, paused);
      const b = await w.join('B', a.code!);
      const sb = quiet(b, paused);
      const c = await w.join('C', a.code!);
      const sc = quiet(c, paused);
      await tick();
      paused.on = true;
      w.mute('B', 'A');
      sb.request({ add: 'mine' });
      await tick();
      a.leave();
      await tick(500);
      expect(sb.isHost).toBe(true);
      for (const s of [sb, sc]) expect(s.state).toEqual({ members: [0, 1, 2], log: ['1:mine'] });
    });

    it('on resync and at creation null means no change, and the state is still broadcast', async () => {
      const paused = { on: true };
      const a = await w.create('A');
      const sa = quiet(a, paused);
      expect(sa.state).toEqual({ members: [0], log: [] });
      const b = await w.join('B', a.code!);
      const sb = quiet(b, paused);
      await tick();
      sa.set({ members: [9], log: [] });
      await tick();
      const before = sb.changes.length;
      sa.resync();
      await tick();
      expect(sb.changes.length).toBe(before + 1);
      expect(sb.state).toEqual({ members: [9], log: [] });
    });
  });

  it('resync: the host reconciles and broadcasts; a member asks for a copy', async () => {
    const { a, sa, sb } = await three();
    a.enterMatch();
    sa.state = { ...sa.state!, members: [] };
    sa.resync();
    await tick();
    expect(sb.state!.members).toEqual([0, 1, 2]);
    sb.state = null;
    sb.resync();
    await tick();
    expect(sb.state).toEqual(sa.state);
  });
});
