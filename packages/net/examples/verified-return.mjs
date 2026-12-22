// Copy into a consumer with @pocketrts/net and @pocketrts/lockstep (0.4 or later).
// Run with node --test verified-return.mjs. The scheduler owns recovery and the game owns admission.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Lockstep } from '@pocketrts/lockstep';
import { applyControl, createLobby, matchHooks, reduceLobby } from '@pocketrts/net/lobby/core';

const rules = { capacity: 2, settings: 1, isSettings: Number.isInteger };
const room = createLobby(rules, [0, 1]);
const ready = reduceLobby(room, 0, 1, { type: 'ready', host: 0, revision: room.revision, ready: true }, rules);
const setup = reduceLobby(ready, 0, 0, { type: 'start' }, rules);

for (const outcome of ['verified', 'desync', 'unavailable']) {
  test('refresh with ' + outcome + ' result', async () => {
    let now = 0, admit = true, restored = false;
    const confirmed = [], failures = [], peers = [];
    const controls = [{ paused: false, delegated: [] }, { paused: false, delegated: [] }];
    const flush = () => new Promise(resolve => setImmediate(resolve));

    function attach(self) {
      const hooks = matchHooks(setup, JSON.stringify, () => null, id => {
        if (self === 0) confirmed.push(id);
      });
      peers[self] = new Lockstep({
        self, host: 0, members: [0, 1], now: () => now, canAdvance: () => true,
        mayReturn: id => id === 1 && admit,
        authorize: hooks.authorize, dropCommands: hooks.dropCommands, returnCommands: hooks.returnCommands,
        options: { turnTicks: 2, checkTurns: 2 },
        snapshot: {
          async save() {
            const data = new TextEncoder().encode(JSON.stringify(controls[self]));
            return { slot: peers[self].slot, data };
          },
          async restore(bytes) {
            controls[self] = JSON.parse(new TextDecoder().decode(bytes));
            restored = true;
            if (outcome === 'unavailable') admit = false;
          },
        },
      }, {
        send(to, msg) {
          const target = peers[1 - self];
          if (target && (to === 'all' || to === 1 - self)) queueMicrotask(() => target.receive(self, msg));
        },
        dropped() {}, status() {}, selfDropped: assert.fail, dropHost: assert.fail,
        returned: hooks.returned, resumeFailed: reason => failures.push(reason),
      });
    }

    async function advance(beats) {
      for (let i = 0; i < beats; i++) {
        now += 100;
        for (const peer of peers) {
          if (!peer) continue;
          peer.update();
          const control = controls[peer.self];
          while (peer.available()) {
            for (const command of peer.take()) applyControl(control, JSON.parse(command), () => {});
            const turn = peer.stepped();
            if (turn !== null && peer.isCheckTurn(turn)) {
              const skew = restored && outcome === 'desync' && peer.self === 1 ? 1 : 0;
              peer.checksum(turn, peer.slot + control.delegated.length + skew);
            }
          }
          await flush();
        }
      }
    }

    attach(0);
    attach(1);
    peers.forEach(peer => peer.ready());
    await flush();
    await advance(4);
    peers[1].close();
    peers[1] = null;
    peers[0].memberLost(1);
    await advance(3);
    assert.deepEqual(controls[0].delegated, [1]);
    attach(1);
    peers[1].resume();
    await flush();
    assert.ok(restored);
    assert.deepEqual(confirmed, []);
    await advance(12);
    assert.deepEqual(failures, outcome === 'verified' ? [] : [outcome]);
    assert.deepEqual(confirmed, outcome === 'verified' ? [1] : []);
    assert.deepEqual(controls[0].delegated, outcome === 'verified' ? [] : [1]);
    if (outcome === 'verified') assert.deepEqual(controls[1], controls[0]);
    peers.forEach(peer => peer.close());
  });
}
