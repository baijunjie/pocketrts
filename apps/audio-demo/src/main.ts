import './style.css';
import { VoiceMixer } from '@pocketrts/audio';

const slider = document.querySelector<HTMLInputElement>('#position')!;
const limit = document.querySelector<HTMLSelectElement>('#limit')!;
const play = document.querySelector<HTMLButtonElement>('#play')!;
const status = document.querySelector('#status')!;
const mix = document.querySelector('#mix')!;
let context: AudioContext | undefined;
let mixer = new VoiceMixer<number>(Number(limit.value));
const playing = new Map<number, OscillatorNode>();
const position = () => 30 + slider.valueAsNumber * 4.2;

function draw(): void {
  document.querySelector('#listener')!.setAttribute('transform', `translate(${position()} 65)`);
  document.querySelector('#voices')!.textContent = `${playing.size} / ${mixer.capacity} active`;
}

function stopAll(): void {
  for (const id of mixer.clear()) playing.get(id)?.stop();
  playing.clear();
}

function refresh(): void {
  if (mixer.capacity !== Number(limit.value)) {
    stopAll();
    mixer = new VoiceMixer(Number(limit.value));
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
    const audio = context ??= new AudioContext();
    await audio.resume();
    stopAll();
    const drums = [50, 74, 42].map(x => ({ key: 'Drums', sound: 175, at: { x, y: 0 } }));
    const signal = { key: 'Signal', sound: 660, priority: 1, at: { x: 426, y: 0 } };
    const { start } = mixer.mix(audio.currentTime * 1000, { x: position(), y: 0, radius: 320 }, [...drums, signal]);
    mix.replaceChildren();
    for (const voice of start) {
      const tone = audio.createOscillator(), volume = audio.createGain(), pan = audio.createStereoPanner();
      const now = audio.currentTime;
      tone.frequency.value = voice.sound;
      volume.gain.setValueAtTime(0, now);
      volume.gain.linearRampToValueAtTime(voice.gain * 0.18, now + 0.025);
      volume.gain.exponentialRampToValueAtTime(0.0001, now + 0.85);
      pan.pan.value = voice.pan;
      tone.connect(volume).connect(pan).connect(audio.destination);
      playing.set(voice.id, tone);
      tone.onended = () => {
        if (playing.get(voice.id) !== tone) return;
        playing.delete(voice.id);
        mixer.ended(voice.id);
        draw();
      };
      tone.start(now);
      tone.stop(now + 0.9);
      const row = document.createElement('div');
      if (voice.key === 'Signal') row.className = 'signal';
      row.textContent = `${voice.key} × ${voice.count} · gain ${voice.gain.toFixed(2)} · pan ${voice.pan.toFixed(2)}`;
      mix.append(row);
    }
    status.textContent = `Last burst · 4 cues → ${start.length} scheduled. Move the listener and play again to compare.`;
    draw();
  } catch {
    stopAll();
    draw();
    status.textContent = 'Audio could not start. Allow sound in your browser and try again.';
  } finally {
    play.disabled = false;
  }
};
