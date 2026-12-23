/** The simulated network on the page: one panel per client, and the controls of the selected one. */
import { GOAL } from './race.js';
import { Simulation, name, type Client, type ClientStage } from './simulation.js';

const LATENCIES = [0, 100, 300, 800];
const STAGE: Record<ClientStage, string> = {
  out: 'Not in a room', joining: 'Connecting', room: 'In the room', match: 'Playing', results: 'Results', offline: 'Offline',
};
const STEPS = ['Connection lost', 'Computer holds the seat', 'Connected again', 'Match state received', 'Checksum matches', 'Player in control'];

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
}

/** Assign only on change: some of these are live regions, and the match changes several times a second. */
function setText(e: Element, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

/** Unlike `disabled`, this keeps the keyboard focus while a step is under way. */
function available(button: HTMLButtonElement, yes: boolean): void {
  button.setAttribute('aria-disabled', String(!yes));
}

let sim!: Simulation;
let selected = 2;

// ---- One panel per client ------------------------------------------------------------------------------------

function buildPanel(i: number) {
  const radio = el('input', { type: 'radio', name: 'client', checked: i === selected });
  radio.onchange = () => {
    selected = i;
    render();
  };
  const host = el('span', { className: 'host', textContent: 'host' });
  const lanes = [0, 1, 2].map(k => el('i', { className: 'lane', textContent: 'ABC'[k] }));
  const track = el('div', { className: 'track' }, ...lanes.map(l => el('div', {}, l)));
  track.setAttribute('role', 'img');
  const act = el('button', { type: 'button' });
  act.onclick = () => {
    const c = sim.clients[i];
    if (act.getAttribute('aria-disabled') === 'true') return;
    if (c.stage === 'match') c.seats?.request('advance');
    else c.toggleReady();
    render();
  };
  const link = el('dd'), seat = el('dd'), frame = el('dd'), sum = el('dd');
  const fact = (term: string, value: HTMLElement) => el('div', {}, el('dt', { textContent: term }), value);
  const chat = el('ul', { className: 'chat' });
  chat.setAttribute('aria-label', `Chat as ${name(i)} sees it`);
  const root = el('article', { className: 'client' },
    el('label', {}, radio, el('span', { textContent: name(i) }), host), track, act,
    el('dl', {}, fact('Client', link), fact('Seat', seat), fact('Frame', frame), fact('Checksum', sum)), chat);
  return { root, host, lanes, track, act, link, seat, frame, sum, chat, heard: 0 as unknown };
}

const panels = [0, 1, 2].map(buildPanel);
$('#clients').append(...panels.map(p => p.root));
const steps = STEPS.map(text => el('li', { textContent: text }));
$('#steps').append(...steps);
$('#latency').append(...LATENCIES.map(ms => el('option', { value: String(ms), textContent: ms ? `+${ms} ms` : 'none' })));

function renderPanel(c: Client): void {
  const p = panels[c.index], { stage } = c;
  const inMatch = stage === 'match' || stage === 'offline';
  p.root.classList.toggle('selected', c.index === selected);
  p.root.classList.toggle('away', !c.session);
  p.host.hidden = !c.isHost;
  const race = c.race;
  p.lanes.forEach((lane, k) => {
    const owner = sim.clients.find(o => o.lane === k);
    setText(lane, owner ? 'ABC'[owner.index] : '');
    lane.style.setProperty('--at', String((race?.lanes[k] ?? 0) / GOAL));
    lane.classList.toggle('computer', !!owner && inMatch && sim.controller(owner) === 'computer');
  });
  p.track.setAttribute('aria-label', race ? `The race as ${name(c.index)} sees it: ${race.lanes.join(', ')} of ${GOAL}` : 'No match yet');

  const verifying = stage === 'match' && c.seats?.status(c.session!.self) !== 'active';
  setText(p.link, verifying ? 'Verifying' : STAGE[stage]);
  p.link.dataset.tone = stage === 'offline' || stage === 'out' ? 'bad' : verifying || stage === 'joining' ? 'wait' : 'good';
  const computer = inMatch && sim.controller(c) === 'computer';
  setText(p.seat, inMatch ? (computer ? 'Computer' : 'Player') : stage === 'room' ? (c.isHost ? 'Host' : c.ready ? 'Ready' : 'Not ready') : '—');
  p.seat.dataset.tone = computer ? 'wait' : inMatch || c.ready ? 'good' : '';
  setText(p.frame, race ? String(race.frame) : '—');
  setText(p.sum, race ? (c.checksum() >>> 0).toString(16).padStart(8, '0').slice(-4) : '—');

  setText(p.act, stage === 'match' || stage === 'offline' ? 'Advance' : c.ready ? 'Not ready' : 'Ready');
  available(p.act, stage === 'match' ? !!c.seats?.canAct && !race?.lanes.includes(GOAL) : stage === 'room' && !c.isHost && !!c.lobby?.canEdit);

  const last = c.chat.at(-1);
  if (p.heard !== last) {
    p.heard = last;
    p.chat.replaceChildren(...c.chat.slice(-2).map(m => el('li', {}, el('b', { textContent: `${m.from.slice(-1)}: ` }), m.text)));
  }
}

// ---- The selected client -------------------------------------------------------------------------------------

function progress(c: Client): number {
  if (!c.wasAway) return 0;
  if (c.stage === 'offline' || c.stage === 'joining') return sim.controller(c) === 'computer' ? 2 : 1;
  if (c.stage !== 'match') return 0;
  if (c.seats?.status(c.session!.self) === 'active') return 6;
  return c.seats?.state ? 4 : 3;
}

function summary(c: Client): string {
  const who = name(c.index), running = sim.clients.some(o => o.stage === 'match');
  if (running && !sim.host) return 'The match has no host right now. The signaling service names a new one when the old lease ends, within about 15 seconds.';
  switch (c.stage) {
    case 'out': return sim.code ? `${who} is in no room. It can join the others.` : `${who} is in no room. It can join once the others are back in theirs.`;
    case 'joining': return `${who} is opening its connections.`;
    case 'room': return `${who} is in room ${sim.code ?? '…'} ${c.isHost ? 'as the host' : c.ready ? 'and ready' : 'and not ready yet'}.`;
    case 'offline': return running ? `${who} is offline. ${sim.controller(c) === 'computer' ? 'The computer plays its seat.' : 'The host is about to cover its seat.'}`
      : `${who} is offline, and nobody is left in the match.`;
    case 'results': return 'The match is over. Go back to the room to play again.';
    case 'match':
      if (c.refused) return `${who} is connected, but was refused. The computer keeps the seat.`;
      if (c.seats?.status(c.session!.self) !== 'active') return `${who} is connected, but the computer still controls the seat.`;
      if (c.race?.lanes.includes(GOAL)) {
        const winner = sim.clients.find(player => player.lane === c.race!.lanes.indexOf(GOAL));
        return `${winner ? name(winner.index) : 'A player'} won the race. Choose “Finish the match” to return to the room.`;
      }
      return c.wasAway ? `${who} is verified and its player is in control again.` : `${who} is connected and its player is in control.`;
  }
}

function mainAction(c: Client): [string, (() => void) | null] {
  const room = sim.clients.filter(o => o.stage === 'room');
  switch (c.stage) {
    case 'out': return ['Join the room', sim.code ? () => void c.join() : null];
    case 'joining': return ['Connecting…', null];
    case 'room': return ['Get ready and start', room.length > 1 && sim.host ? () => sim.start() : null];
    case 'offline': return ['Reconnect', () => c.resume()];
    case 'results': return ['Back to the room', sim.host ? () => sim.finish() : null];
    case 'match':
      if (c.refused) return ['Verify again', () => {
        c.refused = null;
        c.seats?.retry();
      }];
      if (c.seats?.status(c.session!.self) !== 'active') return ['Verifying…', null];
      return ['Cut the network', sim.canCut ? () => sim.cut(c.index) : null];
  }
}

/** Kept out of the summary, a live region that would announce every second. */
function attempts(c: Client): string {
  const { stage, failures, retryInMs } = c.recovery;
  if (stage === 'connecting') return `Attempt ${failures + 1} is under way.`;
  if (stage === 'waiting') return `Attempt ${failures + 1} starts in ${Math.ceil(retryInMs / 1000)} s.`;
  return '';
}

let act: (() => void) | null = null;
let shown: Simulation['log'][number] | undefined;

function render(): void {
  sim.clients.forEach(renderPanel);
  const c = sim.clients[selected];
  setText($('#target'), name(selected));
  setText($('#summary'), summary(c));
  setText($('#attempts'), attempts(c));
  const [label, action] = mainAction(c);
  act = action;
  setText($('#main'), label);
  available($('#main'), !!action);
  const done = progress(c);
  steps.forEach((li, i) => {
    li.classList.toggle('done', i < done);
    if (i === done && done > 0) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  const message = $<HTMLInputElement>('#text');
  message.disabled = $<HTMLButtonElement>('#say button').disabled = !c.session;
  message.placeholder = c.session ? 'Message' : 'Connect to chat';
  available($('#leave'), c.stage === 'room');
  available($('#give-up'), !c.session && c.canReturn);
  available($('#finish'), sim.host?.stage === 'match');
  $<HTMLSelectElement>('#latency').value = String(sim.net.latency[selected]);
  $<HTMLInputElement>('#spoil').checked = c.spoiled;
  const member = sim.memberOf(selected);
  $<HTMLInputElement>('#allowed').checked = member === undefined || !sim.barred.has(member);
  $<HTMLInputElement>('#allowed').disabled = member === undefined;

  if (sim.log[0] !== shown) {
    const fresh = sim.log.slice(0, shown ? Math.max(0, sim.log.indexOf(shown)) : undefined);
    shown = sim.log[0];
    const list = $('#log');
    list.prepend(...fresh.map(e => {
      const li = el('li', {}, el('time', { textContent: `${(e.at / 1000).toFixed(1)} s` }), el('span', { textContent: e.text }));
      li.dataset.kind = e.kind;
      return li;
    }));
    while (list.children.length > 60) list.lastElementChild!.remove();
  }
}

// ---- Controls -----------------------------------------------------------------------------------------------

function on(id: string, run: () => void): void {
  const button = $<HTMLButtonElement>(id);
  button.onclick = () => {
    if (button.getAttribute('aria-disabled') === 'true') return;
    run();
    render();
  };
}
on('#main', () => act?.());
on('#leave', () => {
  sim.note('action', `${name(selected)} leaves the room.`);
  sim.clients[selected].leave();
});
on('#give-up', () => sim.clients[selected].giveUp());
on('#finish', () => sim.finish());
on('#reset', start);
$('#say').onsubmit = e => {
  e.preventDefault();
  const input = $<HTMLInputElement>('#text');
  if (!sim.clients[selected].session) return;
  sim.clients[selected].say(input.value);
  input.value = '';
};
$<HTMLSelectElement>('#latency').onchange = e => {
  const ms = Number((e.target as HTMLSelectElement).value);
  sim.net.latency[selected] = ms;
  sim.note('action', `Latency of ${name(selected)}: ${ms ? `+${ms} ms each way` : 'none'}.`);
};
$<HTMLInputElement>('#allowed').onchange = e => sim.setBarred(selected, !(e.target as HTMLInputElement).checked);
$<HTMLInputElement>('#spoil').onchange = e => { sim.clients[selected].spoiled = (e.target as HTMLInputElement).checked; };

function start(): void {
  sim?.dispose();
  sim = new Simulation();
  $<HTMLInputElement>('#text').value = '';
  shown = undefined;
  $('#log').replaceChildren();
  // Several events of one moment draw once
  let queued = false;
  const mine = sim;
  sim.onChange = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (sim === mine) render();
    });
  };
  render();
  void sim.open();
}
start();
setInterval(() => setText($('#attempts'), attempts(sim.clients[selected])), 250);
