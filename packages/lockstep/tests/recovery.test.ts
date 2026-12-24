import { expect, it, vi } from 'vitest';
import { Lockstep, MAX_SNAPSHOT_BYTES, type LockstepMsg, type ResumeFailure, type SnapshotProvider } from '../src/index.js';

class Match {
  now = 0;
  host: Lockstep;
  guest: Lockstep;
  connected = true;
  allowed = true;
  admit = true;
  skew = 0;
  rejectReturn = false;
  left?: string;
  failures: ResumeFailure[] = [];
  returns: number[] = [];
  messages: { from: number; msg: LockstepMsg }[] = [];
  logs: string[][] = [[], []];
  provider?: SnapshotProvider;

  constructor(readonly keep = 32) {
    this.host = this.create(0);
    this.guest = this.create(1);
    this.host.ready();
    this.guest.ready();
    this.pump();
    this.advance(3);
  }

  create(self: number): Lockstep {
    const match = this;
    return new Lockstep({
      self, host: 0, members: [0, 1], authorize: () => true, now: () => this.now,
      options: { turnTicks: 2, checkTurns: 2, keepTurns: this.keep },
      canAdvance: () => this.allowed,
      mayReturn: id => this.admit && id === 1,
      dropCommands: () => ['takeover'], returnCommands: () => ['return'],
      get snapshot() { return match.provider; },
    }, {
      send: (_, msg) => {
        if (this.rejectReturn && msg.k === 'turn' && msg.t.returned) throw new RangeError('transport limit');
        if (this.connected) this.messages.push({ from: self, msg: JSON.parse(JSON.stringify(msg)) });
      },
      returned: id => this.returns.push(id),
      dropped: () => {},
      dropHost: () => { throw new Error('unexpected migration'); },
      selfDropped: reason => { this.left = reason; },
      status: () => {},
      resumeFailed: reason => this.failures.push(reason),
    });
  }

  pump(): void {
    while (this.messages.length) {
      const { from, msg } = this.messages.shift()!;
      (from ? this.host : this.guest).receive(from, msg);
    }
  }

  step(ls: Lockstep, count: number): void {
    for (let i = 0; i < count; i++) {
      const commands = ls.take();
      if (!commands) break;
      this.logs[ls.self].push(commands.join(','));
      const n = ls.stepped();
      if (n !== null && ls.isCheckTurn(n)) ls.checksum(n, this.logs[ls.self].join('/').length + ls.self * this.skew);
    }
  }

  advance(beats: number): void {
    for (let i = 0; i < beats; i++) {
      this.now += 100;
      this.host.update();
      this.pump();
      this.step(this.host, 2);
      if (this.connected) {
        this.guest.update();
        this.step(this.guest, this.guest.recovering ? 12 : 2);
      }
      this.pump();
    }
  }

  drop(): number {
    this.connected = false;
    this.guest.close();
    this.host.memberLost(1);
    this.advance(1);
    return this.guest.slot;
  }

  resume(slot?: number): void {
    this.connected = true;
    this.guest = this.create(1);
    this.guest.resume(slot);
    this.guest.submit('premature');
    this.pump();
  }
}

it.each(['request', 'commit'])('lets the host deny a return at %s', stage => {
  const m = new Match();
  const slot = m.drop();
  m.admit = stage !== 'request';
  m.resume(slot);
  if (stage === 'request') expect(m.failures).toEqual(['unavailable']);
  m.admit = false;
  m.advance(10);
  expect(m.failures).toEqual(['unavailable']);
  expect(m.returns).toEqual([]);
  expect(m.host.members.has(1)).toBe(false);
});

it('answers a member that is back before the turn announcing its drop', () => {
  const m = new Match();
  m.connected = false;
  m.guest.close();
  m.host.memberLost(1);
  const { slot } = m.guest;
  m.resume(slot);
  expect(m.host.members.has(1)).toBe(true);
  m.advance(10);
  expect(m.failures).toEqual([]);
  expect(m.returns).toEqual([1, 1]);
  expect(m.logs[1].slice(0, m.logs[0].length)).toEqual(m.logs[0]);
  expect(m.logs[0].filter(Boolean)).toEqual(['takeover', 'return']);
});

it('forgets the request of a member that leaves again before its drop is announced', () => {
  const m = new Match();
  m.connected = false;
  m.guest.close();
  m.host.memberLost(1);
  m.resume(m.guest.slot);
  m.connected = false;
  m.guest.close();
  m.host.memberLost(1);
  const send = vi.spyOn(m.messages, 'push');
  m.connected = true;
  m.now += 100;
  m.host.update();
  m.host.update();
  expect(m.host.members.has(1)).toBe(false);
  expect(send.mock.calls.map(([{ msg }]) => msg.k)).not.toContain('replay');
});

it.each(['before', 'after'])('refuses an early return when the host finished %s the request', when => {
  const m = new Match();
  m.connected = false;
  m.guest.close();
  m.host.memberLost(1);
  if (when === 'before') m.host.finish();
  m.resume(m.guest.slot);
  if (when === 'after') m.host.finish();
  m.pump();
  expect(m.failures).toEqual(['unavailable']);
});

/** One of three peers on its own, with everything it sends and every drop it reports. */
function peer(self: number) {
  const sent: [number | 'all', LockstepMsg][] = [], dropped: [number, boolean][] = [];
  const clock = { now: 0 };
  const ls = new Lockstep({
    self, host: 0, members: [0, 1, 2], authorize: () => true, now: () => clock.now, canAdvance: () => true,
    options: { turnTicks: 2, checkTurns: 2 },
  }, {
    send: (to, msg) => { sent.push([to, msg]); },
    dropped: (id, _reason, gone) => { dropped.push([id, gone]); },
    selfDropped: () => {}, dropHost: () => {}, status: () => {},
  });
  return { ls, sent, dropped, clock };
}

it('answers a former host that is back during the migration and spares its new link', () => {
  const { ls, sent, dropped, clock } = peer(1);
  ls.ready();
  ls.receive(0, { k: 'go' });
  ls.receive(0, { k: 'turn', t: { n: 0, c: [] } });
  sent.length = 0;
  ls.hostChanged(1);
  ls.receive(0, { k: 'resume', slot: 2, snapshot: false });
  clock.now += 50;
  ls.update();
  expect(ls.migrating).toBe(true);
  expect(sent.filter(([to]) => to === 0)).toEqual([]);
  ls.receive(2, { k: 'rep', last: 0, done: -1, run: true });
  expect(dropped).toEqual([[0, true]]);
  ls.update();
  expect(sent.filter(([to]) => to === 0).map(([, msg]) => msg.k)).toEqual(['replay', 'history', 'live']);
});

it('tells a lost connection from a verdict on a member whose earlier drop came as history', () => {
  const { ls, dropped } = peer(1);
  ls.resume(0);
  ls.receive(0, { k: 'replay', slot: 0 });
  ls.memberLost(2);
  ls.receive(0, { k: 'history', t: { n: 0, c: [], drop: [[2, 'left']] } });
  ls.receive(0, { k: 'history', t: { n: 1, c: [], returned: [2] } });
  ls.receive(0, { k: 'live', next: 2, members: [0, 2], seen: [], seq: 0 });
  ls.receive(0, { k: 'turn', t: { n: 2, c: [], drop: [[2, 'stall']] } });
  expect(dropped).toEqual([[2, false]]);
});

it('keeps ordered input during a brief authority gap and declines new recovery', () => {
  const m = new Match();
  m.allowed = false;
  m.guest.submit('first');
  m.pump();
  m.advance(1);
  m.allowed = true;
  m.guest.submit('second');
  m.pump();
  m.advance(5);
  expect(m.logs[0].filter(Boolean)).toEqual(['first,second']);
  const slot = m.drop();
  m.allowed = false;
  m.resume(slot);
  expect(m.failures).toEqual(['unavailable']);
});

it('replays from a partial turn, validates a live checksum and returns control once in the same slot', () => {
  const m = new Match();
  m.guest.submit('first');
  m.pump();
  m.advance(2);
  m.step(m.guest, 1);
  const slot = m.drop();
  expect(slot % 2).toBe(1);
  m.advance(12);
  m.resume(slot);
  expect(m.guest.recovering).toBe(true);
  expect(m.host.members.has(1)).toBe(false);
  m.advance(10);
  expect(m.returns).toEqual([1, 1]);
  expect(m.guest.recovering).toBe(false);
  m.guest.submit('second');
  m.pump();
  m.advance(6);
  expect(m.logs[1].slice(0, m.host.slot)).toEqual(m.logs[0]);
  expect(m.logs[0].filter(Boolean)).toEqual(['first', 'takeover', 'return', 'second']);
});

it('rejects divergence, expired history, stale attempts and a host change mid-transfer', () => {
  const m = new Match(8);
  const slot = m.drop();
  m.skew = 1;
  m.resume(slot);
  m.advance(10);
  expect(m.failures).toEqual(['desync']);
  expect(m.returns).toEqual([]);
  m.host.memberLost(1);
  m.resume(slot);
  expect(m.failures.at(-1)).toBe('history');
  m.resume(m.host.slot);
  m.guest.hostChanged(1);
  expect(m.failures.at(-1)).toBe('host-changed');
  expect(m.guest.available()).toBe(0);
});

it.each([false, true])('restores a multi-window snapshot and replays steps during async restore, refresh=%s', async refresh => {
  const m = new Match(10);
  const slot = m.drop();
  m.advance(15);
  m.logs[1] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const bytes = new Uint8Array(300_001).fill(137);
  bytes[bytes.length - 1] = 43;
  let saved: string[] = [];
  m.provider = {
    async save() {
      saved = [...m.logs[0]];
      return { slot: m.host.slot, data: bytes };
    },
    async restore(data, next) {
      expect(next).toBe(saved.length);
      expect(data.every((x, i) => bytes[i] === x)).toBe(true);
      await gate;
      m.logs[1] = saved;
    },
  };
  m.resume(refresh ? undefined : slot);
  await Promise.resolve();
  m.pump();
  m.host.submit('during');
  m.advance(3);
  expect(m.guest.available()).toBe(0);
  release();
  await gate;
  await Promise.resolve();
  m.pump();
  m.advance(12);
  expect(m.failures).toEqual([]);
  expect(m.returns).toEqual([1, 1]);
  expect(m.logs[1].slice(0, m.host.slot)).toEqual(m.logs[0]);
  expect(m.logs[0].filter(Boolean)).toEqual(['takeover', 'during', 'return']);
});

it('does not advance on a stale lease or allow an unverified player to stall the host', () => {
  const m = new Match();
  const slot = m.drop();
  m.allowed = false;
  const before = m.host.slot;
  m.advance(2);
  expect(m.host.slot).toBe(before);
  m.allowed = true;
  m.resume(slot);
  m.connected = false;
  m.advance(610);
  expect(m.host.slot).toBeGreaterThan(before + 1000);
  expect(m.host.members.has(1)).toBe(false);
  m.guest.update();
  expect(m.failures).toEqual(['timeout']);
});

it('refuses oversized and incomplete snapshots without invoking restore', () => {
  const m = new Match();
  m.drop();
  m.provider = { save: () => new Promise(() => {}), restore: () => { throw new Error('unexpected restore'); } };
  m.resume();
  m.guest.receive(0, { k: 'snapshot', slot: 0, bytes: MAX_SNAPSHOT_BYTES + 1 });
  expect(m.failures).toEqual(['snapshot']);
  m.host.memberLost(1);
  m.resume();
  m.guest.receive(0, { k: 'snapshot', slot: 0, bytes: 10 });
  m.guest.receive(0, { k: 'chunk', offset: 1, data: 'AQ==' });
  expect(m.failures).toEqual(['snapshot', 'snapshot']);
});

it.each([false, true])('settles a return found in migration history, followed by drop=%s', droppedAgain => {
  let now = 0;
  const dropped: number[] = [];
  const ls = new Lockstep({
    self: 1, host: 0, members: [0, 1, 2, 3], authorize: () => true, now: () => now, canAdvance: () => true,
    options: { migrateMs: 500 },
  }, {
    send: () => {}, dropped: id => dropped.push(id), dropHost: () => {}, status: () => {},
    selfDropped: reason => { throw new Error(reason); },
  });
  ls.receive(0, { k: 'turn', t: { n: 0, c: [], drop: [[3, 'left']] } });
  ls.memberLost(3);
  ls.hostChanged(1);
  ls.receive(2, { k: 'old', t: { n: 1, c: [], returned: [3] } });
  if (droppedAgain) ls.receive(2, { k: 'old', t: { n: 2, c: [], drop: [[3, 'left']] } });
  ls.receive(2, { k: 'rep', last: droppedAgain ? 2 : 1, done: 1, run: true });
  now = 600;
  ls.update();
  expect(ls.migrating).toBe(false);
  expect([...ls.members]).toEqual([1, 2]);
  expect(dropped.filter(id => id === 3)).toHaveLength(2);
});

it('reserves the system command budget before filling a return turn', () => {
  const m = new Match();
  const slot = m.drop();
  m.resume(slot);
  for (let beat = 0; beat < 8; beat++) {
    m.host.submit('x'.repeat(39_968));
    m.advance(1);
    if (m.returns.length) break;
  }
  expect(m.returns).toEqual([1, 1]);
  m.advance(4);
  expect(m.logs[0]).toContain('return');
  expect(m.logs[0].some(row => row.startsWith('x') && row.endsWith('return'))).toBe(false);
});

it('compares a buffered checksum even if the host worker catches up after readmission', () => {
  const m = new Match();
  const slot = m.drop();
  m.resume(slot);
  // Process the live stream on the guest first. Its second checkpoint is wrong and the host is still behind.
  for (let beat = 0; beat < 4; beat++) {
    m.now += 100;
    m.host.update();
    m.pump();
    if (beat === 2) m.skew = 1;
    m.step(m.guest, 12);
    m.pump();
  }
  m.step(m.host, 8);
  m.now += 100;
  m.host.update();
  expect(m.host.members.has(1)).toBe(true);
  m.step(m.host, 6);
  m.now += 100;
  m.host.update();
  expect(m.host.members.has(1)).toBe(false);
});

it('does not confirm the seat locally when broadcasting the return fails', () => {
  const m = new Match();
  const slot = m.drop();
  m.resume(slot);
  m.rejectReturn = true;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    m.advance(10);
    expect(m.left).toBe('left');
    expect(m.returns).toEqual([]);
    expect(m.host.members.has(1)).toBe(false);
  } finally {
    error.mockRestore();
  }
});

it('does not lose a checksum or leave a recovery window hanging when authority lapses', () => {
  const m = new Match();
  m.allowed = false;
  m.host.receive(1, { k: 'sum', n: 1, v: -123 });
  m.allowed = true;
  m.advance(3);
  expect(m.left).toBe('desync');
  m.allowed = false;
  m.host.receive(1, { k: 'pull', offset: 0 });
  expect(m.messages).toContainEqual({ from: 0, msg: { k: 'failed', reason: 'unavailable' } });
});
