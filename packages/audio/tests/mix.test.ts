import { expect, it } from 'vitest';
import { VoiceMixer } from '../src/index.js';

const listener = { x: 2, y: 1, radius: 10, right: { x: 0, y: 2 } };
const near = { key: 'clash', sound: 1, at: { x: 2, y: 6 }, cooldownMs: 50 };

it('culls distant events, rotates stereo and merges volleys without stacking gain', () => {
  const mixer = new VoiceMixer<number>(2);
  const { start } = mixer.mix(100, listener, [near, { ...near, at: { x: 2, y: -4 } },
    { ...near, key: 'far', at: { x: 12, y: 1 } }]);
  expect(start).toHaveLength(1);
  expect(start[0]).toMatchObject({ pan: 0, gain: 0.5, count: 2 });
  mixer.ended(start[0].id);
  expect(mixer.mix(149, listener, [near]).start).toEqual([]);
  expect(mixer.mix(150, listener, [near]).start[0].pan).toBe(0.5);
});

it('ranks the entire frame, steals only weaker voices and ignores stale ended events', () => {
  const mixer = new VoiceMixer<number>(1);
  const alarm = { key: 'alarm', sound: 2, priority: 5 };
  const first = mixer.mix(0, listener, [near, alarm]);
  expect(first.start.map(v => v.key)).toEqual(['alarm']);
  expect(first.stop).toEqual([]);
  mixer.ended(first.start[0].id);
  const id = mixer.mix(1, listener, [near]).start[0].id;
  const next = mixer.mix(2, listener, [alarm]);
  expect(next.stop).toEqual([id]);
  mixer.ended(id);
  expect(mixer.mix(3, listener, [alarm])).toEqual({ start: [], stop: [] });
  expect(mixer.clear()).toEqual([next.start[0].id]);
  expect(mixer.mix(4, listener, [near]).start[0].id).toBeGreaterThan(next.start[0].id);
});

it('chooses a representative by priority and checks limits', () => {
  const mixer = new VoiceMixer<number>(1);
  const frame = mixer.mix(0, listener, [near, { ...near, sound: 3, priority: 4, gain: 0.5 }]);
  expect(frame.start[0]).toMatchObject({ sound: 3, gain: 0.25, count: 2 });
  expect(() => new VoiceMixer(0)).toThrow(RangeError);
  expect(() => mixer.mix(1, { ...listener, radius: 0 }, [])).toThrow(RangeError);
});

it('ranks by the nearest representative scaled by audible count and rotates only scheduled keys', () => {
  const mixer = new VoiceMixer<number>(1, { grouping: 'nearest' });
  const burst = [
    { ...near, sound: 9, gainByCount: () => 0 },
    { ...near, at: { x: 2, y: 0 }, variants: [2, 3], gainByCount: (n: number) => n },
    { ...near, at: { x: 2, y: 11 } },
  ];
  const alarm = { key: 'alert', sound: 4, gain: 1.5 };
  const blocked = mixer.mix(0, listener, [...burst, { ...alarm, priority: 1 }]);
  expect(blocked.start[0].sound).toBe(4);
  mixer.ended(blocked.start[0].id);
  const first = mixer.mix(1, listener, [...burst, alarm]).start[0];
  expect(first).toMatchObject({ sound: 1, count: 2, gain: 1.8, pan: -0.1 });
  mixer.ended(first.id);
  expect(mixer.mix(50, listener, burst).start).toEqual([]);
  for (const [time, sound] of [[51, 2], [101, 3], [151, 1]]) {
    const voice = mixer.mix(time, listener, burst).start[0];
    expect(voice.sound).toBe(sound);
    mixer.ended(voice.id);
  }
  mixer.clear();
  expect(mixer.mix(152, listener, burst).start[0].sound).toBe(1);
});

it('weights projected batches by count and ignores a silent group without replacing its pending voice', () => {
  const mixer = new VoiceMixer<number>(1);
  const cue = { key: 'guns', sound: 1, count: 3, pan: -1 };
  const first = mixer.mix(0, listener, [cue, { ...cue, count: 1, pan: 1 }]).start[0];
  expect(first).toMatchObject({ gain: 1, pan: -0.5, count: 4 });
  const pending = new Set([first.id]);
  expect(mixer.mix(1, listener, [{ ...cue, gainByCount: () => 0 }], pending)).toEqual({ stop: [], start: [] });
  for (const invalid of [{ gainByCount: () => -1 }, { gainByCount: () => NaN }, { count: 0 }, { count: 1.5 }, { pan: 2 }]) {
    expect(() => mixer.mix(2, listener, [{ ...cue, ...invalid }], pending)).toThrow(RangeError);
  }
  expect(mixer.clear()).toEqual([first.id]);
});

it('snapshots scheduling policies even when the event producer mutates its scratch cue', () => {
  const mixer = new VoiceMixer<number>(2);
  const gun = { ...near, variants: [2], gainByCount: () => 0.5 };
  function* events() {
    const event = { ...gun };
    yield event;
    Object.assign(event, { key: 'bell', cooldownMs: 0, variants: [], gainByCount: () => 1 });
    yield event;
  }
  const { start } = mixer.mix(0, listener, events());
  expect(start.find(v => v.key === gun.key)?.gain).toBe(0.25);
  for (const voice of start) mixer.ended(voice.id);
  expect(mixer.mix(1, listener, [gun]).start).toEqual([]);
  expect(mixer.mix(50, listener, [gun]).start[0].sound).toBe(2);
});

it('rejects overflowing pan weights before they can steal a playing voice', () => {
  const mixer = new VoiceMixer<number>(1);
  const [playing] = mixer.mix(0, listener, [near]).start;
  const gun = { key: 'gun', sound: 2, gain: 1e308, pan: 1 };
  expect(() => mixer.mix(1, listener, [gun, { ...gun, pan: -1 }])).toThrow(RangeError);
  expect(() => mixer.mix(1, listener, [{ ...gun, count: 2 }])).toThrow(RangeError);
  expect(mixer.clear()).toEqual([playing.id]);
});
