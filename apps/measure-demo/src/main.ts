import './style.css';
import type { report } from '../measure.js';

declare const __REPORTS__: ReturnType<typeof report>[];
const speed = document.querySelector<HTMLInputElement>('#speed')!;
const count = document.querySelector<HTMLSelectElement>('#count')!;
const text = (id: string, value: string) => { document.querySelector('#' + id)!.textContent = value; };

function draw(): void {
  const batch = __REPORTS__.find(b => b.count === Number(count.value) && b.speed === speed.valueAsNumber)!;
  const max = Math.max(batch.baseline, batch.trial);
  text('sample', batch.count + ' pairs');
  text('value', String(batch.speed));
  text('base', batch.baseline.toFixed(2) + ' ticks');
  text('trial', batch.trial.toFixed(2) + ' ticks');
  text('error', batch.saved.standardError.toFixed(2) + ' ticks');
  document.querySelector<HTMLElement>('#base-bar')!.style.width = 100 * batch.baseline / max + '%';
  document.querySelector<HTMLElement>('#trial-bar')!.style.width = 100 * batch.trial / max + '%';
  const delta = batch.saved.mean;
  text('status', delta === 0 ? 'Both couriers arrive together on average.' :
    `The trial arrives ${Math.abs(delta).toFixed(2)} ticks ${delta > 0 ? 'earlier' : 'later'} on average.`);
  const body = document.querySelector('tbody')!;
  body.replaceChildren();
  for (const row of batch.rows) {
    const tr = body.insertRow();
    for (const value of [row.seed, row.baseline, row.trial, row.baseline - row.trial]) {
      tr.insertCell().textContent = String(value);
    }
  }
}

speed.oninput = count.onchange = draw;
window.addEventListener('pageshow', draw);
draw();
