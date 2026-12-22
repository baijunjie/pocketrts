/**
 * A line-based source check that keeps engine-dependent calls out of simulation code: the Math functions whose results
 * differ between engines, `**` with an exponent other than a literal 2, ways of passing `Math` around that would slip
 * past the first rule, engine randomness and wall-clock time. Meant to run in a test over every simulation source file.
 *
 * It is a set of regular expressions over the source with comments and string contents blanked out (line numbers are
 * kept), not a parser: it errs on the side of reporting. Allowed: Math.max / min / abs / floor / ceil / round / sqrt /
 * fround / imul / sign / trunc and the Math constants, and `x ** 2` (every engine computes it as x * x).
 */

export type NondeterminismRule = 'math' | 'pow' | 'math-escape' | 'random' | 'clock';

export interface Nondeterminism {
  /** 1-based line number. */
  line: number;
  rule: NondeterminismRule;
  /** What to use instead. */
  message: string;
  /** The offending line, trimmed. */
  text: string;
}

const RULES: [RegExp, NondeterminismRule, string][] = [
  [/\bMath\.(sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|hypot|cbrt)\b/, 'math',
    'Math function whose result differs between engines; use dmath'],
  [/\*\*(?!\s*2(?![\d.eE_n]))/, 'pow', '`**` with an exponent other than the literal 2; use dmath.pow'],
  // Ways around the first rule: bracket access (string contents are blanked, so which member cannot be seen, and none is
  // allowed), aliasing or destructuring Math, passing Math as an argument or any other value
  [/(?<![.\w])Math\b(?!\s*\.)|\bMath\s*\[/, 'math-escape',
    'Math accessed with brackets, aliased, destructured or passed as a value; call dmath.xxx or an allowed Math.xxx directly'],
  [/\bMath\.random\b|\bcrypto\.(getRandomValues|randomUUID)\b/, 'random', 'engine randomness; use a seeded RNG'],
  [/\bDate\b|\bperformance\.now\b|\bprocess\.hrtime\b/, 'clock', 'wall-clock time; use the simulation step count'],
];

/** `src` with comments and string contents replaced by spaces, newlines kept. */
function stripCode(src: string): string {
  // Recognize regex literals in common expression positions without swallowing division.
  const code = /(?<=(?:^|[=(:,!&|?{;\[]|=>|\breturn)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/|\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`|[{}]/g;
  const literal = /\\[\s\S]|\$\{|`/g;
  const blank = (s: string) => s.replace(/[^\n]/g, ' ');
  // Each interpolation has its own brace depth. Strings and comments inside it
  // are single tokens, so a closing brace in them cannot end the expression.
  const depth: number[] = [];
  let inText = false, at = 0, out = '';
  while (at < src.length) {
    const pattern = inText ? literal : code;
    pattern.lastIndex = at;
    const match = pattern.exec(src);
    const span = src.slice(at, match?.index);
    out += inText ? blank(span) : span;
    if (!match) break;
    at = pattern.lastIndex;
    const token = match[0];
    if (token === '`') inText = !inText;
    else if (inText && token === '${') {
      depth.push(0);
      inText = false;
    } else if (!inText && (token === '{' || token === '}')) {
      if (depth.length) {
        if (token === '{') depth[depth.length - 1]++;
        else if (depth[depth.length - 1]-- === 0) {
          depth.pop();
          inText = true;
        }
      }
      out += token;
      continue;
    }
    out += blank(token);
  }
  return out;
}

/** Every rule violation in one source file, in line order (a line may break several rules). */
export function findNondeterminism(src: string): Nondeterminism[] {
  const out: Nondeterminism[] = [];
  const raw = src.split('\n');
  stripCode(src).split('\n').forEach((l, k) => {
    for (const [re, rule, message] of RULES) if (re.test(l)) out.push({ line: k + 1, rule, message, text: raw[k].trim() });
  });
  return out;
}
