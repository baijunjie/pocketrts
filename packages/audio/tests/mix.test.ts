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
