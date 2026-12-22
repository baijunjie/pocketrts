import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { findNondeterminism } from '@pocketrts/determinism';

describe('sources', () => {
  const dir = new URL('../src/', import.meta.url);
  for (const file of readdirSync(dir).filter(f => f.endsWith('.ts'))) {
    it(`${file} has no engine-dependent calls`, () => {
      expect(findNondeterminism(readFileSync(new URL(file, dir), 'utf8'))).toEqual([]);
    });
  }
});
