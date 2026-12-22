/** Interactive demo of @pocketrts/determinism; each section of the page is one function below. */
import { ByteReader, ByteWriter, dmath, fbm, findNondeterminism, mathFingerprint, RNG, StateHasher } from '@pocketrts/determinism';
import './style.css';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

/** The fingerprint every engine must produce (the package's own tests pin it). */
const EXPECTED_FINGERPRINT = 'd71ccbc0';

// ---- 1. Math ----
function mathSection(): void {
  const fp = mathFingerprint();
  $('#fp').textContent = fp;
  const verdict = $('#fp-verdict');
  verdict.textContent = fp === EXPECTED_FINGERPRINT ? '✓ matches every other engine' : `✗ expected ${EXPECTED_FINGERPRINT}`;
  verdict.className = fp === EXPECTED_FINGERPRINT ? 'ok' : 'bad';

  const view = new DataView(new ArrayBuffer(8));
  const ordinal = (x: number): bigint => {
    view.setFloat64(0, x);
    const b = view.getBigInt64(0);
    return b < 0n ? -(b & 0x7fffffffffffffffn) : b;
  };
  const rows: [string, (a: number, b: number) => number, (a: number, b: number) => number, (r: RNG) => [number, number]][] = [
    ['sin', dmath.sin, Math.sin, r => [r.range(-1e4, 1e4), 0]],
    ['cos', dmath.cos, Math.cos, r => [r.range(-1e4, 1e4), 0]],
    ['tan', dmath.tan, Math.tan, r => [r.range(-4, 4), 0]],
    ['atan2', dmath.atan2, Math.atan2, r => [r.range(-1e3, 1e3), r.range(-1e3, 1e3)]],
    ['exp', dmath.exp, Math.exp, r => [r.range(-50, 50), 0]],
    ['log', dmath.log, Math.log, r => [r.range(1e-3, 1e6), 0]],
    ['pow', dmath.pow, Math.pow, r => [r.range(0.1, 10), r.range(-8, 8)]],
  ];
  const body = $('#ulps tbody');
  for (const [name, f, g, gen] of rows) {
    const r = new RNG(1);
    let diff = 0, worst = 0n;
    for (let i = 0; i < 10000; i++) {
      const [a, b] = gen(r);
      const d = ordinal(f(a, b)) - ordinal(g(a, b));
      const ad = d < 0n ? -d : d;
      if (ad) diff++;
      if (ad > worst) worst = ad;
    }
    const tr = document.createElement('tr');
    for (const text of [name, `${diff} of 10\u202f000`, worst ? `${worst} ulp` : 'none']) {
      const td = document.createElement('td');
      td.textContent = text;
      tr.append(td);
    }
    body.append(tr);
  }
}

// ---- 2. Replay ----
const SWARM = 300, STEPS = 300, EVERY = 30;

interface Swarm {
  x: Float64Array;
  y: Float64Array;
  heading: Float64Array;
  rng: RNG;
  step: number;
}

function newSwarm(seed: number): Swarm {
  const rng = new RNG(seed);
  const s: Swarm = { x: new Float64Array(SWARM), y: new Float64Array(SWARM), heading: new Float64Array(SWARM), rng, step: 0 };
  for (let i = 0; i < SWARM; i++) {
    s.x[i] = rng.range(20, 460);
    s.y[i] = rng.range(20, 280);
    s.heading[i] = rng.range(-Math.PI, Math.PI);
  }
  return s;
}

/** One step: every particle turns towards a moving attractor, with a little seeded jitter. */
function stepSwarm(s: Swarm, cheat: boolean): void {
  const t = s.step++ * 0.02;
  const ax = 240 + 160 * dmath.cos(t), ay = 150 + 100 * dmath.sin(t * 1.7);
  for (let i = 0; i < SWARM; i++) {
    const want = dmath.atan2(ay - s.y[i], ax - s.x[i]);
    let turn = want - s.heading[i];
    turn = dmath.atan2(dmath.sin(turn), dmath.cos(turn));
    // The stray call replaces one seeded draw, so every later draw of this run shifts too: one engine-dependent call
    // is enough to change the whole run
    const jitter = cheat && i === 0 && s.step === 100 ? Math.random() - 0.5 : s.rng.range(-0.15, 0.15);
    s.heading[i] += turn * 0.08 + jitter;
    s.x[i] += 1.6 * dmath.cos(s.heading[i]);
    s.y[i] += 1.6 * dmath.sin(s.heading[i]);
  }
}

function checksum(s: Swarm): number {
  const h = new StateHasher();
  h.fields(s);
  return h.digest();
}

function drawSwarm(a: Swarm, b: Swarm): void {
  const ctx = $<HTMLCanvasElement>('#swarm').getContext('2d')!;
  ctx.clearRect(0, 0, 480, 300);
  for (const [s, color] of [[a, 'rgba(59,130,246,0.8)'], [b, 'rgba(239,68,68,0.8)']] as [Swarm, string][]) {
    ctx.fillStyle = color;
    for (let i = 0; i < SWARM; i++) ctx.fillRect(s.x[i] - 1.5, s.y[i] - 1.5, 3, 3);
  }
}

let replayTimer = 0;
function runReplay(): void {
  cancelAnimationFrame(replayTimer);
  const seed = Number($<HTMLInputElement>('#seed').value) || 1;
  const cheat = $<HTMLInputElement>('#cheat').checked;
  const a = newSwarm(seed), b = newSwarm(seed);
  const body = $('#sums tbody');
  const result = $('#result');
  result.textContent = 'Comparing two runs…';
  let firstDifference = 0;
  body.textContent = '';
  const tick = (): void => {
    for (let k = 0; k < 3 && a.step < STEPS; k++) {
      stepSwarm(a, false);
      stepSwarm(b, cheat);
      if (a.step % EVERY === 0) {
        const ca = checksum(a), cb = checksum(b);
        if (ca !== cb && !firstDifference) firstDifference = a.step;
        const tr = document.createElement('tr');
        for (const text of [String(a.step), ca.toString(16).padStart(8, '0'), cb.toString(16).padStart(8, '0'), ca === cb ? '✓ same' : '✗ diverged']) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.append(td);
        }
        tr.lastElementChild!.className = ca === cb ? 'ok' : 'bad';
        body.append(tr);
      }
    }
    drawSwarm(a, b);
    if (a.step < STEPS) replayTimer = requestAnimationFrame(tick);
    else result.textContent = firstDifference
      ? `First differing checksum at step ${firstDifference}.`
      : 'All ten checkpoints match through step 300.';
  };
  tick();
}

// ---- 3. Noise ----
function drawNoise(): void {
  const canvas = $<HTMLCanvasElement>('#noise');
  const ctx = canvas.getContext('2d')!;
  const seed = Number($<HTMLInputElement>('#noise-seed').value) | 0;
  const oct = Number($<HTMLInputElement>('#octaves').value);
  const scale = Number($<HTMLInputElement>('#noise-scale').value);
  const img = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) {
    for (let x = 0; x < canvas.width; x++) {
      const v = fbm((x / canvas.width) * scale, (y / canvas.width) * scale, seed, oct);
      // Water, sand, grass, forest, rock
      const c = v < 0.42 ? [52, 120, 190] : v < 0.46 ? [222, 205, 150] : v < 0.6 ? [110, 170, 80] : v < 0.7 ? [50, 115, 60] : [130, 125, 120];
      const o = (y * canvas.width + x) * 4;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
}

// ---- 4. Codec ----
function codec(): void {
  const units = $<HTMLInputElement>('#cmd-units').value.split(/[\s,]+/).filter(Boolean).map(Number);
  const x = Number($<HTMLInputElement>('#cmd-x').value), y = Number($<HTMLInputElement>('#cmd-y').value);
  try {
    const w = new ByteWriter();
    w.list(units, 4096);
    w.float(x);
    w.float(y);
    const bytes = w.done();
    $('#cmd-hex').textContent = `${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(' ')} (${bytes.length} bytes)`;
    const r = new ByteReader(bytes);
    const back = { units: r.list(4096), x: r.float(), y: r.float() };
    $('#cmd-out').textContent = JSON.stringify(back, null, 2);
    $('#cmd-error').textContent = '';
  } catch (e) {
    $('#cmd-hex').textContent = '';
    $('#cmd-out').textContent = '';
    $('#cmd-error').textContent = (e as Error).message;
  }
}

// ---- 5. Source check ----
const SAMPLE = `function steer(u, target) {
  const a = Math.atan2(target.y - u.y, target.x - u.x); // engine-dependent
  const d = Math.sqrt(dx * dx + dy * dy);               // fine: sqrt is exact
  u.speed = base * dmath.pow(0.9, u.wounds);           // fine
  u.jitter = Math.random() * 0.1;                      // engine randomness
  const k = dist ** 1.5;                               // use dmath.pow
  u.lastMove = Date.now();                              // wall clock
}`;

function sourceCheck(): void {
  const list = $('#hits');
  list.textContent = '';
  const hits = findNondeterminism($<HTMLTextAreaElement>('#src').value);
  if (!hits.length) {
    const li = document.createElement('li');
    li.className = 'ok';
    li.textContent = 'Nothing found.';
    list.append(li);
  }
  for (const h of hits) {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = `Line ${h.line} (${h.rule}): `;
    li.append(b, h.message);
    list.append(li);
  }
}

mathSection();
$('#run').addEventListener('click', runReplay);
for (const id of ['#noise-seed', '#octaves', '#noise-scale']) $(id).addEventListener('input', drawNoise);
for (const id of ['#cmd-units', '#cmd-x', '#cmd-y']) $(id).addEventListener('input', codec);
$<HTMLTextAreaElement>('#src').value = SAMPLE;
$('#src').addEventListener('input', sourceCheck);

// History navigation can restore form fields after the module first runs, without firing input events.
window.addEventListener('pageshow', () => {
  runReplay();
  drawNoise();
  codec();
  sourceCheck();
});
