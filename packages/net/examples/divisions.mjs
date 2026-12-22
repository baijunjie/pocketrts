// Run with Node after building @pocketrts/net. Replace this ordered pair with two room sessions in a game.
import assert from 'node:assert/strict';
import { channels } from '@pocketrts/net';
import { seatOf } from '@pocketrts/net/lobby/core';
import { connectLobby } from '@pocketrts/net/lobby/kit';

const members = new Map([[0, { name: 'Able' }], [1, { name: 'Baker' }]]);
const sessions = [0, 1].map(self => ({
  self, host: 0, members,
  send(to, message) {
    const copy = structuredClone(message);
    if (to === 'all' || to === 1 - self) queueMicrotask(() => sessions[1 - self].onMessage(self, copy));
  },
}));

const rules = {
  capacity: 4,
  settings: { theater: 'Normandy', year: 1944 },
  isSettings: value => value?.theater === 'Normandy' && value.year === 1944,
  seatData: {
    initial: () => ({ division: 'infantry' }),
    valid: value => ['infantry', 'armored'].includes(value?.division),
  },
  allowSpectate: false,
};
const [host, guest] = sessions.map(session => connectLobby(channels(session).channel('orders'), rules));
const flush = () => new Promise(resolve => setImmediate(resolve));
await flush();

const results = [];
guest.onReceipt = r => results.push(r.status);
guest.request({ type: 'seat', index: 3 });
guest.request((state, self) => ({
  type: 'data', index: seatOf(state, self), data: { division: 'armored' },
}));
await flush();
assert.deepEqual(results, ['accepted', 'accepted']);
assert.equal(host.state.seats[3].data.division, 'armored');
assert.equal(guest.pending, 0);

// A separate user decision after rendering the confirmed setup.
guest.request({ type: 'ready', ready: true });
await flush();
host.request({ type: 'start' });
await flush();
assert.equal(guest.state.phase, 'playing');
assert.deepEqual(guest.state, host.state);
console.log(guest.state.settings, guest.state.seats[3]);
