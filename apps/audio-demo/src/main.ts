import './style.css';
import { BrowserAudio } from '@pocketrts/audio/kit';

const slider = document.querySelector<HTMLInputElement>('#position')!;
const limit = document.querySelector<HTMLSelectElement>('#limit')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const status = document.querySelector('#status')!;
const mix = document.querySelector('#mix')!;
function player() {
  return new BrowserAudio<number>({
    capacity: Number(limit.value),
    async load(frequency, ctx) {
      const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.9), ctx.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) {
        const t = i / ctx.sampleRate;
        samples[i] = Math.sin(2 * Math.PI * frequency * t) * Math.min(1, t / 0.025) * 0.18 * Math.exp(-8 * t);
      }
      return buffer;
    },
  });
}
let audio = player();
let capacity = limit.value;
let frame = 0;
const position = () => 30 + slider.valueAsNumber * 4.2;

function draw(): void {
  const listener = document.querySelector('#listener')!;
  const transform = `translate(${position()} 65)`;
  if (listener.getAttribute('transform') !== transform) listener.setAttribute('transform', transform);
  const voices = document.querySelector('#voices')!;
  const label = `${audio.active} / ${capacity} active`;
  if (voices.textContent !== label) voices.textContent = label;
  cancelAnimationFrame(frame);
  if (audio.active) frame = requestAnimationFrame(draw);
}

function refresh(): void {
  if (capacity !== limit.value) {
    void audio.dispose();
    capacity = limit.value;
    audio = player();
  }
  draw();
}

limit.onchange = refresh;
window.addEventListener('pageshow', refresh);
slider.oninput = draw;
draw();

play.onclick = async () => {
  play.disabled = true;
  try {
    if (!await audio.unlock()) throw new Error('Audio locked');
    audio.clear();
    const drums = [50, 74, 42].map(x => ({ key: 'Drums', sound: 175, at: { x, y: 0 } }));
    const signal = { key: 'Signal', sound: 660, priority: 1, at: { x: 426, y: 0 } };
    const start = audio.mix(performance.now(), { x: position(), y: 0, radius: 320 }, [...drums, signal]);
    mix.replaceChildren();
    for (const voice of start) {
      const row = document.createElement('div');
      if (voice.key === 'Signal') row.className = 'signal';
      row.textContent = `${voice.key} × ${voice.count} · gain ${voice.gain.toFixed(2)} · pan ${voice.pan.toFixed(2)}`;
      mix.append(row);
    }
    status.textContent = `Last burst · 4 cues → ${start.length} scheduled. Move the listener and play again to compare.`;
    draw();
  } catch {
    audio.clear();
    draw();
    status.textContent = 'Audio could not start. Allow sound in your browser and try again.';
  } finally {
    play.disabled = false;
  }
};
