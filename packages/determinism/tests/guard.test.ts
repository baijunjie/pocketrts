import { describe, expect, it } from 'vitest';
import { findNondeterminism } from '../src/index.js';

const hits = (s: string): number => findNondeterminism(s).length;

describe('findNondeterminism', () => {
  it('reports line, rule, message and the trimmed line', () => {
    expect(findNondeterminism('const a = 1;\n  const b = Math.sin(t);\n')).toEqual([
      { line: 2, rule: 'math', message: expect.stringContaining('dmath'), text: 'const b = Math.sin(t);' },
    ]);
    expect(findNondeterminism('const t = Date.now() + x ** 3;').map(v => v.rule)).toEqual(['pow', 'clock']);
  });

  it('catches every kind of call and lets comments and allowed forms through', () => {
    expect(hits('const a = Math.sin(t);')).toBe(1);
    expect(hits('const a = Math.hypot(x, y);')).toBe(1);
    expect(hits('const f = Math.atan2;')).toBe(1);
    expect(hits('const a = x ** 3;')).toBe(1);
    expect(hits('const a = x ** 2.5;')).toBe(1);
    expect(hits('const a = x ** n;')).toBe(1);
    expect(hits('a **= 2;')).toBe(1);
    expect(hits('const r = Math.random();')).toBe(1);
    expect(hits('const t = Date.now();')).toBe(1);
    expect(hits('const t = performance.now();')).toBe(1);
    expect(hits('const a = (x - y) ** 2 + z ** 2;')).toBe(0);
    expect(hits('const a = Math.sqrt(x) + Math.floor(y) + Math.abs(z);')).toBe(0);
    expect(hits('const a = dmath.sin(t); // was Math.sin(t)')).toBe(0);
    expect(hits('/** heading angle (atan2(dy, dx)), see Math.atan2 */')).toBe(0);
    expect(hits("const s = 'Math.random';")).toBe(0);
  });

  it('keeps line numbers across multi-line comments and template strings', () => {
    const src = '/*\n Math.sin\n*/\nconst s = `\nMath.cos\n`;\nconst a = Math.tan(x);';
    expect(findNondeterminism(src).map(v => v.line)).toEqual([7]);
  });
});

describe('findNondeterminism: ways around the rules', () => {
  it('bracket access, destructuring and aliasing Math before calling a banned function', () => {
    expect(hits("const a = Math['sin'](t);")).toBeGreaterThan(0);
    expect(hits('const { cos } = Math;')).toBeGreaterThan(0);
    expect(hits('const M = Math; const a = M.atan2(y, x);')).toBeGreaterThan(0);
    expect(hits('const f = globalThis.Math.hypot;')).toBeGreaterThan(0);
    expect(hits('use(Math);')).toBeGreaterThan(0);
  });

  it('no false reports for allowed Math members, comparisons with Math constants or similarly named variables', () => {
    expect(hits('const m = Math.max(Math.min(a, b), c), q = x === Math.PI;')).toBe(0);
    expect(hits('const isMath = MathLike; const y = myMath[0];')).toBe(0);
  });

  it('other forms of clock and randomness: new Date, performance.now, crypto.getRandomValues', () => {
    expect(hits('const d = new Date();')).toBe(1);
    expect(hits('const t = performance.now();')).toBe(1);
    expect(hits('const v = crypto.getRandomValues(a);')).toBe(1);
  });

  it('every form of passing Math as an argument, aliasing, destructuring or bracket access', () => {
    for (const line of ['f(Math);', 'f(a, Math);', 'f(a, Math, b);', 'const m = Math;', 'let m: typeof Math = Math;', 'const { sin, cos } = Math;',
      'Math["atan2"](y, x);', 'Math [ "exp" ](x);', "const k = 'sin'; Math[k](x);", 'const f = (m = Math) => m;']) {
      expect(hits(line), line).toBeGreaterThan(0);
    }
  });

  it('other ways of passing Math as a value: object property, return value, array element, branches of ?: || ??', () => {
    for (const line of ['const o = { m: Math };', 'return Math;', 'const a = [Math];', 'const f = c ? Math : other;', 'const g = y || Math;', 'const h = a ?? Math;']) {
      expect(hits(line), line).toBeGreaterThan(0);
    }
  });

  it('no false report for any allowed use: max / min / abs / floor / ceil / round / sqrt / fround / imul / sign / trunc, constants, inside expressions', () => {
    for (const line of ['const a = Math.max(x, y) + Math.min(x, y) + Math.abs(x);', 'const b = Math.floor(x) | 0, c = Math.ceil(y), d = Math.round(z);',
      'const e = Math.sqrt(x * x + y * y);', 'const f = Math.fround(x) + Math.imul(a, b) + Math.sign(c) + Math.trunc(d);',
      'const g = Math.PI * 2, h = Math.SQRT2, i = Math.E, j = a < Math.PI;', 'if (x === Math.PI) return Math.max(...xs);',
      'const k = [Math.abs(a), Math.abs(b)];', 'const l = c ? Math.sqrt(a) : Math.abs(b);', 'return Math.min(Math.max(x, lo), hi);',
      'const m = new Float32Array(3).fill(Math.PI);']) {
      expect(hits(line), line).toBe(0);
    }
  });

  it('no false report for other identifiers containing Math, or Math in comments and strings', () => {
    for (const line of ['const MathLike = 1; const s = MathLike + 1;', 'const myMath = [1]; const t = myMath[0];', '// f(Math)', '/* const m = Math; */',
      "const msg = 'Math[x] = Math';", 'const dmathSin = dmath.sin(x);']) {
      expect(hits(line), line).toBe(0);
    }
  });
});

describe('findNondeterminism over this package', () => {
  it('finds nothing in the deterministic sources', async () => {
    const { readFileSync } = await import('node:fs');
    for (const f of ['dmath', 'random', 'ease', 'checksum', 'bytes', 'fingerprint']) {
      const src = readFileSync(new URL(`../src/${f}.ts`, import.meta.url), 'utf8');
      expect(findNondeterminism(src), f).toEqual([]);
    }
  });
});

it('checks code inside nested templates while skipping literal text and escaped interpolation', () => {
  const src = [
    'const s = `Math.sin(x)',
    '${({ key: `value ${Math.cos(a)}` }).key}',
    '${/* } */ x ** 2_0}`;',
    'const literal = `\\${Math.sin(x)}`;',
    'crypto.randomUUID(); process.hrtime.bigint();',
  ].join('\n');
  expect(findNondeterminism(src).map(v => [v.line, v.rule])).toEqual([
    [2, 'math'], [3, 'pow'], [5, 'random'], [5, 'clock'],
  ]);
});

it('keeps scanning after punctuation inside regular expressions and division', () => {
  for (const re of ['/`/', '/[/*]/', '/}/']) {
    expect(hits('const re = ' + re + ';\nMath.random()')).toBe(1);
    expect(hits('const s = `${' + re + '.test(a) && Math.sin(x)}`')).toBe(1);
  }
  expect(hits('const f = a / Math.sin(x) / b;')).toBe(1);
});

it('recognizes regex literals after return, arrows and array delimiters', () => {
  for (const prefix of ['return ', 'const f = x => ', 'const a = [']) {
    expect(hits(prefix + '/`/' + (prefix.endsWith('[') ? ']' : '') + ';\nMath.random()')).toBe(1);
  }
});
