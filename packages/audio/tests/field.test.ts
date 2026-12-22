import { expect, it, vi } from 'vitest';
import { SourceField, VoiceMixer } from '../src/index.js';

const listener = { x: 1, y: 2, radius: 10, right: { x: 0, y: 1 } };

it('projects only the closest audible position, preserving the first tie and the whole count', () => {
  const pan = vi.fn((x: number) => (x - 1) / 2);
  const field = new SourceField<string>(listener, { falloff: 2, pan });
  for (const x of [8, -1, 3, 11]) field.add('guns', x, 2);
  field.add('engines', 1, 12);
  expect(field.get('engines')).toMatchObject({ count: 0, gain: 0, pan: 0 });
  const [[key, group]] = [...field];
  expect(group).toMatchObject({ count: 3, pan: -1, x: -1, y: 2 });
  expect(group.gain).toBeCloseTo(0.64);
  expect(pan).toHaveBeenCalledOnce();
  const mixer = new VoiceMixer<string>(1);
  const { start } = mixer.mix(0, listener, [{ ...group, key, sound: 'shot', gainByCount: n => n / 4 }]);
  expect(start[0]).toMatchObject({ count: 3, pan: -1 });
  expect(start[0].gain).toBeCloseTo(0.48);
});

it('shares samples across loops, supports different hearing ranges and checks projection limits', () => {
  const field = new SourceField<string>(listener);
  const gain = field.gainAt(1, 7, 20);
  for (const key of ['tracks', 'engine']) field.add(key, 1, 7, gain);
  expect(field.get('tracks')).toEqual(field.get('engine'));
  expect(field.get('tracks')).toMatchObject({ gain: 0.75, pan: 0.5 });
  expect(() => new SourceField(listener, { falloff: 0 })).toThrow(RangeError);
  expect(() => field.gainAt(1, 7, 0)).toThrow(RangeError);
  expect(() => field.add('wind', 1, 2, NaN)).toThrow(RangeError);
  const bad = new SourceField(listener, { pan: () => 2 });
  bad.add('wind', 1, 2);
  expect(() => bad.get('wind')).toThrow(RangeError);
});
