import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { ResumeError } from '../src/match.js';
import { MatchRecovery, type RecoveryOptions } from '../src/recovery.js';
import { MATCH_LEASE_MS, type ResumeReason } from '../src/protocol.js';
import { resumeMatch, type RoomSession } from '../src/room.js';
import { connectSeats } from '../src/seatsKit.js';
import { createLobby, type LobbyRules } from '../src/seats.js';
import { World, settle, tick } from './harness.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const ticket = { self: 1, match: 'm'.repeat(36), token: 't'.repeat(36) };
const connection = () => ({ leave: vi.fn() }) as unknown as RoomSession & { leave: ReturnType<typeof vi.fn> };
const refuse = (reason: ResumeReason) => () => Promise.reject(new ResumeError(reason));

function recovery(options: Partial<RecoveryOptions> = {}) {
  const open = vi.fn(options.open ?? (async () => connection() as RoomSession));
  const attach = vi.fn(options.attach ?? (() => {}));
  const failed = vi.fn(options.failed ?? (() => {}));
  // The backoff alone, except where a test asks for the gap
  const r = new MatchRecovery({ minGapMs: 0, ...options, open, attach, failed });
  const stages: string[] = [];
  r.onStatus = () => stages.push(r.stage);
  return { r, open, attach, failed, stages };
}

/** Lost while playing and connected again: waiting for the host's check. */
async function restoring(options: Partial<RecoveryOptions> = {}, retained = true) {
  const all = recovery(options), first = connection();
  all.r.track(first, ticket);
  all.r.lost(first, { retained });
  await tick(0);
  return { ...all, first, session: all.attach.mock.calls[0][0] as ReturnType<typeof connection> };
}

describe('attempts', () => {
  it('retries transient refusals with growing, bounded waits and a fresh attempt each time', async () => {
    const { r, open, attach } = recovery({ open: refuse('duplicate'), retryMs: 100, maxRetryMs: 300 });
    r.resume(ticket);
    await tick(0);
    for (const [wait, calls] of [[100, 2], [200, 3], [300, 4], [300, 5]]) {
      expect([r.stage, r.reason, r.retryInMs]).toEqual(['waiting', 'duplicate', wait]);
      await tick(wait - 1);
      expect(open).toHaveBeenCalledTimes(calls - 1);
      await tick(1);
      expect(open).toHaveBeenCalledTimes(calls);
    }
    expect(new Set(open.mock.calls.map(c => c[1])).size).toBe(5);
    open.mockResolvedValueOnce(connection());
    await tick(300);
    expect([r.stage, r.reason, attach.mock.calls.length]).toEqual(['restoring', null, 1]);
    r.cancel();
  });

  it.each(['expired', 'version', 'game'] as const)('stops at once on %s', async reason => {
    const { r, open, failed } = recovery({ open: refuse(reason) });
    r.resume(ticket);
    await tick(60_000);
    expect(open).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledExactlyOnceWith(reason, expect.any(ResumeError));
    expect(r.stage).toBe('failed');
  });

  it('treats an unknown error as final and passes it on', async () => {
    const error = new Error('broken');
    const { r, failed } = recovery({ open: () => { throw error; } });
    r.resume(ticket);
    await tick(60_000);
    expect(failed).toHaveBeenCalledExactlyOnceWith('error', error);
  });

  it('gives up after maxFailures without a return, however far each attempt got', async () => {
    const { r, open, failed } = recovery({ maxFailures: 3 });
    r.resume(ticket);
    await tick(0);
    r.lost(await open.mock.results[0].value);
    await tick(500);
    open.mockImplementationOnce(refuse('link'));
    r.lost(await open.mock.results[1].value);
    await tick(60_000);
    expect(open).toHaveBeenCalledTimes(3);
    expect(failed).toHaveBeenCalledExactlyOnceWith('exhausted', expect.objectContaining({ reason: 'link' }));
  });

  it('retry skips the wait without adding a second attempt', async () => {
    const { r, open } = recovery({ open: refuse('unavailable') });
    r.resume(ticket);
    expect(r.retry()).toBe(false);
    await tick(0);
    open.mockImplementation(() => new Promise(() => {}));
    expect(r.retry()).toBe(true);
    await tick(60_000);
    expect(open).toHaveBeenCalledTimes(2);
    r.cancel();
  });

  it('waits minGapMs from one connection to the next attempt, even after a return', async () => {
    const { r, open, session } = await restoring({ minGapMs: 2000 });
    r.lost(session);
    expect(r.retryInMs).toBe(2000);
    await tick(2000);
    const back = await open.mock.results[1].value;
    r.returned(back);
    await tick(1500);
    r.lost(back, { retained: true });
    expect([r.stage, r.retryInMs]).toEqual(['waiting', 500]);
    await tick(500);
    const stable = await open.mock.results[2].value;
    r.returned(stable);
    await tick(2000);
    r.lost(stable);
    expect(r.stage).toBe('connecting');
  });

  it('rejects unusable options', () => {
    for (const bad of [{ retryMs: 0 }, { retryMs: NaN }, { retryMs: 10, maxRetryMs: 5 }, { minGapMs: -1 }, { minGapMs: Infinity }, { maxFailures: 0 }, { maxFailures: 1.5 }]) {
      expect(() => recovery(bad)).toThrow(RangeError);
    }
  });
});

describe('one recovery at a time', () => {
  it('ignores repeated loss reports, reports about older sessions and a second resume', async () => {
    const { r, open, first, session } = await restoring();
    expect(first.leave).toHaveBeenCalledOnce();
    expect(r.lost(first)).toBe(false);
    expect(r.returned(first)).toBe(false);
    expect(r.resume(ticket)).toBe(false);
    expect(session.leave).not.toHaveBeenCalled();
    expect([r.stage, open.mock.calls.length]).toEqual(['restoring', 1]);
  });

  it('counts the return once per session and starts the waits over', async () => {
    const { r, open, session, stages } = await restoring();
    r.lost(session);
    await tick(500);
    const next = await open.mock.results[1].value;
    expect(r.failures).toBe(1);
    expect(r.returned(session)).toBe(false);
    expect([r.returned(next), r.returned(next), r.failures]).toEqual([true, false, 0]);
    expect(stages.filter(s => s === 'active')).toHaveLength(2); // tracked, then returned
    r.lost(next);
    expect(r.stage).toBe('connecting');
  });

  it('a session that closes during attach starts one new attempt, whatever attach then answers', async () => {
    let answer!: (usable: boolean) => void;
    const { r, open, failed, session } = await restoring({ attach: () => new Promise<boolean>(ok => { answer = ok; }) });
    r.lost(session);
    answer(false);
    await tick(499);
    expect(open).toHaveBeenCalledOnce();
    await tick(1);
    expect([open.mock.calls.length, r.stage, failed.mock.calls.length]).toEqual([2, 'restoring', 0]);
  });
});

describe('where to restore from', () => {
  it('offers a retained world to one connection, then asks for a snapshot until the return', async () => {
    const { r, attach, open, session } = await restoring();
    expect(attach).toHaveBeenLastCalledWith(session, 'retained');
    r.lost(session, { retained: true });
    await tick(500);
    expect(attach.mock.lastCall![1]).toBe('snapshot');
    r.lost(await open.mock.results[1].value, { retained: true });
    await tick(1000);
    expect(attach.mock.lastCall![1]).toBe('snapshot');
    const back = await open.mock.results[2].value;
    r.returned(back);
    r.lost(back, { retained: true });
    await tick(0);
    expect(attach.mock.lastCall![1]).toBe('retained');
  });

  it('keeps the retained world while no connection could be opened', async () => {
    const { r, open, attach } = recovery();
    const first = connection();
    open.mockImplementationOnce(refuse('duplicate')).mockImplementationOnce(refuse('unavailable'));
    r.track(first, ticket);
    r.lost(first, { retained: true });
    await tick(2000);
    expect(attach).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'retained');
  });

  it('falls back when attach cannot use the retained world, and stops when a snapshot is refused', async () => {
    const { r, attach, failed, session, open } = await restoring({ attach: (_s, source) => source === 'snapshot' });
    expect(session.leave).toHaveBeenCalledOnce();
    await tick(500);
    expect(attach.mock.calls.map(c => c[1])).toEqual(['retained', 'snapshot']);
    const last = await open.mock.results[1].value;
    r.lost(last, { transient: false });
    await tick(60_000);
    expect(last.leave).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledExactlyOnceWith('unrecoverable', undefined);
  });

  it('without snapshots repeats a retained recovery only while the world is intact and not refused', async () => {
    const { r, attach, open, failed, session } = await restoring({ snapshot: false });
    r.lost(session, { retained: true });
    await tick(500);
    expect(attach.mock.lastCall![1]).toBe('retained');
    r.lost(await open.mock.results[1].value, { retained: true, transient: false });
    expect(failed).toHaveBeenCalledExactlyOnceWith('unrecoverable', undefined);
    expect(() => r.resume(ticket)).toThrow('snapshot');
  });

  it('closes the session and passes the error on when attach throws', async () => {
    const error = new Error('no world');
    const { failed, session } = await restoring({ attach: () => { throw error; } });
    expect(session.leave).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledExactlyOnceWith('error', error);
  });
});

describe('leaving', () => {
  it('cancels a wait for good and can start over', async () => {
    const { r, open, failed } = recovery({ open: refuse('link') });
    r.resume(ticket);
    await tick(0);
    r.cancel();
    await tick(60_000);
    expect([open.mock.calls.length, r.stage, failed.mock.calls.length]).toEqual([1, 'idle', 0]);
    expect(r.resume(ticket)).toBe(true);
    r.cancel();
  });

  it.each(['cancel', 'finish'] as const)('%s aborts an open attempt and closes a session that arrives late', async leave => {
    let arrive!: (s: RoomSession) => void;
    const { r, open, attach } = recovery({ open: () => new Promise<RoomSession>(ok => { arrive = ok; }) });
    r.resume(ticket);
    r[leave]();
    expect(open.mock.calls[0][1].aborted).toBe(true);
    const late = connection();
    arrive(late);
    await tick(0);
    expect(late.leave).toHaveBeenCalledOnce();
    expect([attach.mock.calls.length, r.stage]).toEqual([0, 'idle']);
  });

  it('cancel closes a session that is still restoring, finish leaves it open', async () => {
    const a = await restoring(), b = await restoring();
    a.r.cancel();
    b.r.finish();
    expect(a.session.leave).toHaveBeenCalledOnce();
    expect(b.session.leave).not.toHaveBeenCalled();
    expect([a.r.lost(a.session), b.r.lost(b.session)]).toEqual([false, false]);
  });

  it('stops when the game gives up while the lost session closes', async () => {
    const { r, open } = recovery();
    const first = connection();
    first.leave.mockImplementation(() => r.cancel());
    r.track(first, ticket);
    r.lost(first, { retained: true });
    await tick(60_000);
    expect([open.mock.calls.length, r.stage]).toEqual([0, 'idle']);
  });

  it('cancel closes a session whose seat this peer holds, finish leaves it to the game', () => {
    for (const leave of ['cancel', 'finish'] as const) {
      const { r } = recovery(), session = connection();
      r.track(session, ticket);
      r[leave]();
      expect([session.leave.mock.calls.length, r.stage]).toEqual([leave === 'cancel' ? 1 : 0, 'idle']);
    }
  });

  it('stops when a status callback gives up at any stage', async () => {
    for (const stage of ['connecting', 'restoring', 'waiting']) {
      const { r, open, attach, failed } = recovery(stage === 'waiting' ? { open: refuse('link') } : {});
      r.onStatus = () => { if (r.stage === stage) r.cancel(); };
      r.resume(ticket);
      await tick(60_000);
      expect([open.mock.calls.length, attach.mock.calls.length, failed.mock.calls.length, r.stage])
        .toEqual([stage === 'connecting' ? 0 : 1, 0, 0, 'idle']);
    }
  });
});

describe('another match', () => {
  const other = { ...ticket, match: 'n'.repeat(36) };

  /** A second match is tracked and nothing of the first may reach it. */
  function expectOnly(all: ReturnType<typeof recovery>, session: ReturnType<typeof connection>, opens: number): void {
    expect([all.r.stage, all.open.mock.calls.length, all.failed.mock.calls.length]).toEqual(['active', opens, 0]);
    expect(session.leave).not.toHaveBeenCalled();
  }

  it('closes a session that is still restoring, or arrives after the replacement', async () => {
    const a = await restoring(), next = connection();
    a.r.track(next, other);
    expect(a.session.leave).toHaveBeenCalledOnce();
    expect([a.r.lost(a.session), a.r.returned(a.session)]).toEqual([false, false]);
    expectOnly(a, next, 1);

    let arrive!: (s: RoomSession) => void;
    const b = recovery({ open: () => new Promise<RoomSession>(ok => { arrive = ok; }) }), late = connection(), second = connection();
    b.r.resume(ticket);
    b.r.track(second, other);
    arrive(late);
    await tick(60_000);
    expect(late.leave).toHaveBeenCalledOnce();
    expect(b.attach).not.toHaveBeenCalled();
    expectOnly(b, second, 1);
  });

  it('cancels a pending wait, and leaves a session alone whose seat was held', async () => {
    const waiting = recovery({ open: refuse('link') }), next = connection();
    waiting.r.resume(ticket);
    await tick(0);
    waiting.r.track(next, other);
    await tick(60_000);
    expectOnly(waiting, next, 1);

    const { r } = recovery(), held = connection();
    r.track(held, ticket);
    r.track(connection(), other);
    expect(held.leave).not.toHaveBeenCalled();
  });

  it('keeps a restoring session that is itself tracked', async () => {
    const all = await restoring();
    all.r.track(all.session, other);
    expectOnly(all, all.session, 1);
  });

  it.each(['reject', 'false'] as const)('is untouched when the earlier attach ends late with %s', async how => {
    let end!: () => void;
    const all = await restoring({
      attach: () => new Promise<boolean>((ok, no) => { end = () => (how === 'false' ? ok(false) : no(new Error('late'))); }),
    });
    const next = connection();
    all.r.track(next, other);
    end();
    await tick(60_000);
    expectOnly(all, next, 1);
  });

  /** An attempt is under way, and `react` runs synchronously once its signal aborts. */
  function aborting(react: (r: MatchRecovery) => void) {
    const all = recovery({
      open: (used, signal) => used !== ticket ? Promise.resolve(connection()) : new Promise(() => {
        signal.addEventListener('abort', () => react(all.r));
      }),
    });
    all.r.resume(ticket);
    return all;
  }
  const third = { ...ticket, match: 'p'.repeat(36) };

  it('track keeps its match when aborting the old attempt asks to resume another', async () => {
    let accepted: boolean | undefined;
    const { r, open, attach } = aborting(r => { accepted = r.resume(third); });
    const session = connection();
    r.track(session, other);
    await tick(60_000);
    expect(accepted).toBe(false);
    expect([r.stage, attach.mock.calls.length, session.leave.mock.calls.length]).toEqual(['active', 0, 0]);
    r.lost(session);
    await tick(0);
    expect(open.mock.calls.map(c => c[0])).toEqual([ticket, other]);
    r.cancel();
  });

  it('a match tracked while track aborts the old attempt is the one that stays', async () => {
    const newest = connection();
    const { r, open, stages } = aborting(r => r.track(newest, third));
    const session = connection();
    r.track(session, other);
    await tick(60_000);
    expect([r.stage, stages.filter(s => s === 'active').length]).toEqual(['active', 1]);
    expect(r.lost(session)).toBe(false);
    expect(r.lost(newest)).toBe(true);
    await tick(0);
    expect(open.mock.calls.map(c => c[0])).toEqual([ticket, third]);
    r.cancel();
  });

  it.each(['finish', 'cancel'] as const)('%s leaves alone a match resumed while it aborts the old attempt', async how => {
    const { r, open, attach } = aborting(r => { r.resume(other); });
    r[how]();
    await tick(0);
    expect(open.mock.calls.map(c => c[0])).toEqual([ticket, other]);
    expect([r.stage, attach.mock.calls.length]).toEqual(['restoring', 1]);
    expect(attach.mock.calls[0][0]).toBe(await open.mock.results[1].value);
    expect((attach.mock.calls[0][0] as ReturnType<typeof connection>).leave).not.toHaveBeenCalled();
    r.cancel();
  });

  it('a verified seat survives an attach that ends late with an error', async () => {
    let end!: () => void;
    const all = await restoring({ attach: () => new Promise((_ok, no) => { end = () => no(new Error('late')); }) });
    all.r.returned(all.session);
    end();
    await tick(60_000);
    expectOnly(all, all.session, 1);
  });

  it.each(['connecting', 'restoring', 'waiting', 'failed'])('can start from the status callback at %s', async stage => {
    const all = recovery(stage === 'waiting' ? { open: refuse('link') } : stage === 'failed' ? { open: refuse('expired') } : {});
    const next = connection();
    all.r.onStatus = () => { if (all.r.stage === stage) all.r.track(next, other); };
    all.r.resume(ticket);
    await tick(60_000);
    expectOnly(all, next, stage === 'connecting' ? 0 : 1);
    expect(all.attach).not.toHaveBeenCalled();
    if (stage === 'restoring') expect((await all.open.mock.results[0].value).leave).toHaveBeenCalledOnce();
  });

  it.each(['lost', 'cancel', 'track', 'attach'])('can start while %s closes the earlier session', async how => {
    const all = await restoring(how === 'attach' ? { attach: async () => { await new Promise(ok => setTimeout(ok, 10)); throw new Error('no world'); } } : {});
    const next = connection();
    all.session.leave.mockImplementation(() => { if (all.r.stage !== 'active' || how === 'track') all.r.track(next, other); });
    if (how === 'lost') all.r.lost(all.session);
    if (how === 'cancel') all.r.cancel();
    if (how === 'track') all.r.track(connection(), ticket);
    await tick(60_000);
    expectOnly(all, next, 1);
    expect(all.r.lost(next)).toBe(true);
    all.r.cancel();
  });
});

describe('over real sessions', () => {
  const rules: LobbyRules<string> = { capacity: 8, settings: 'x', isSettings: (v): v is string => typeof v === 'string', invalidate: () => 'changed' };

  /** Peers a, b and c in a match. b recovers by itself and holds a world it can spoil. */
  async function match() {
    const w = new World();
    const a = await w.create('a'), b = await w.join('b', a.code!), c = await w.join('c', a.code!);
    const tickets = await settle(Promise.all([a, b, c].map(p => p.enterResumableMatch())));
    const setup = { ...createLobby(rules, [0, 1, 2]), phase: 'playing' as const };
    const confirmed = [a, c].map(p => vi.spyOn(p, 'confirmReturn'));
    const seats = (session: RoomSession, damage = () => 0) => {
      let world = 0;
      return connectSeats<number, never, string>(channels(session).channel('seats'), setup, {
        initial: 7, isData: (v): v is number => typeof v === 'number', reduce: () => null,
        apply: data => { world = data + damage(); }, checksum: () => world,
      });
    };
    [a, c].forEach(p => seats(p));
    let spoiled = 0, attempts = 0;
    const sessions: RoomSession[] = [];
    const play = (session: RoomSession) => {
      sessions.push(session);
      const kit = seats(session, () => spoiled);
      const own = channels(session).channel('own');
      own.onClosed = () => r.lost(session, { retained: true });
      kit.onEvent = e => {
        if (e.type === 'refused') r.lost(session, { retained: true, transient: e.reason === 'unavailable' });
        else if (e.type === 'returned' && e.member === session.self) returned(r.returned(session));
      };
    };
    const returned = vi.fn(), failed = vi.fn(), sources: string[] = [];
    const r = new MatchRecovery({
      open: (t, signal) => resumeMatch(w.deps(`b${++attempts}`), t, signal),
      attach(session, source) {
        sources.push(source);
        if (source === 'snapshot') spoiled = 0;
        play(session);
      },
      failed,
    });
    play(b);
    r.track(b, tickets[1]);
    return { w, a, b, c, r, returned, failed, sources, sessions, confirmed, spoil: () => { spoiled = 1; } };
  }

  it('returns with the world it kept, confirmed once by the host', async () => {
    const m = await match();
    m.w.sever('a', 'b');
    await tick(10_000);
    expect(m.r.stage).toBe('active');
    expect(m.sources).toEqual(['retained']);
    expect(m.returned).toHaveBeenCalledExactlyOnceWith(true);
    expect(m.confirmed[0]).toHaveBeenCalledExactlyOnceWith(1);
    expect([...m.a.members.keys()]).toEqual([0, 1, 2]);
  });

  it('is refused with a diverged world and returns from a snapshot', async () => {
    const m = await match();
    m.spoil();
    m.w.sever('a', 'b');
    await tick(20_000);
    expect(m.sources).toEqual(['retained', 'snapshot']);
    expect(m.returned).toHaveBeenCalledExactlyOnceWith(true);
    expect(m.confirmed[0]).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('keeps trying through a host change and returns under the new host', async () => {
    const m = await match();
    m.a.leave();
    m.w.sever('b', 'c');
    m.b.leave();
    await tick(1000);
    expect(m.r.stage).not.toBe('active');
    await tick(MATCH_LEASE_MS + 20_000);
    expect(m.r.stage).toBe('active');
    expect(m.sessions.at(-1)!.host).toBe(2);
    expect(m.confirmed[1]).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('fails as expired once everybody has left', async () => {
    const m = await match();
    m.a.leave();
    m.c.leave();
    m.b.leave();
    await tick(60_000);
    expect(m.failed).toHaveBeenCalledExactlyOnceWith('expired', expect.any(ResumeError));
    expect(m.w.server.sockets.size).toBe(0);
  });

  it('leaves nothing behind when cancelled in the middle of a handshake', async () => {
    const m = await match();
    m.w.net.block('b1', 'a');
    m.w.sever('a', 'b');
    await tick(1000);
    expect(m.r.stage).toBe('connecting');
    m.r.cancel();
    await tick(60_000);
    expect(m.w.server.sockets.size).toBe(2);
    expect([m.sessions.length, m.r.stage]).toEqual([1, 'idle']);
  });
});
