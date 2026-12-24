/**
 * Netplay demo page: a lobby (create a room, list the rooms on this network, join by code), run by a `RoomFinder`, and
 * a room (members, chat, and host-authoritative room state: a title and a ready flag per member).
 *
 * Every session gets two channels, opened synchronously when the finder hands it over:
 * 'room' (HostState) and 'chat' (plain messages, also used for the session events the page shows).
 * A match adds 'seats' (`match.ts`) and can move to another session, which opens the same channels again.
 */
import {
  LIMITS, RoomFinder, channels,
  type Channel, type EntryFailure, type GameLimits, type RoomSession,
} from '@pocketrts/net';
import { connectLobby } from '@pocketrts/net/lobby/kit';
import { ChatGate, startBlocker, type Lobby, type LobbyRules } from '@pocketrts/net/lobby/core';
import { config } from './config.js';
import { CuttableNetwork } from './cuttableNetwork.js';
import { ClientMatch } from './match.js';
import { GOAL } from './race.js';
import { closeText, entryText, registerText } from './text.js';
import './style.css';

// ---- Room state, held by the host -------------------------------------------------------------------------

const TITLE_MAX = 40;
const CHAT_MAX = 200;

function roomRules(capacity: number, title: string): LobbyRules<string> {
  return {
    capacity, settings: title || 'Room',
    isSettings: (v): v is string => typeof v === 'string' && !!v.trim() && v.length <= TITLE_MAX,
    canStart: s => s.seats.filter(seat => seat.kind === 'human').length > 1,
    invalidate: () => 'changed',
  };
}

/** `resume`: the setup of the match this session returns to. */
function roomState(ch: Channel, rules: LobbyRules<string>, resume?: Lobby<string>) {
  const { session } = ch;
  return connectLobby(ch, rules, {
    resume,
    match: {
      resumable: true,
      signal: () => network.signal(),
      enter: (setup, ticket) => match.start(session as RoomSession, setup, ticket),
    },
  });
}

function ready(state: Lobby<string> | null, member: number): boolean {
  return !!state?.seats.some(s => s.kind === 'human' && s.member === member && s.ready);
}

// ---- DOM helpers ------------------------------------------------------------------------------------------

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} missing`);
  return el as T;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

const nameInput = $<HTMLInputElement>('name');
// The service refuses names, room names and passwords longer than this
for (const id of ['name', 'room-name', 'room-password', 'join-password']) $<HTMLInputElement>(id).maxLength = LIMITS.textLen;
const panel = new URLSearchParams(location.search).get('player');
if (panel === 'A' || panel === 'B') document.body.dataset.panel = panel;
if (panel === 'B') $('lobby').append($('create-form'));
nameInput.value = document.body.dataset.panel ? `Player ${panel}` : `Player-${Math.floor(Math.random() * 9000 + 1000)}`;

const network = new CuttableNetwork(config);
const match = new ClientMatch(network, `netplay-demo.match.${panel ?? ''}`, {
  attach: (session, setup) => enterRoom(session, setup.settings, setup),
  left: (text, error) => {
    enterLobby();
    setError(error ? text : '');
    setNotice(error ? '' : text);
  },
  log: text => logLine('', text, 'system'),
  changed: () => renderMatch(),
});
const playerName = (): string => nameInput.value.trim().slice(0, LIMITS.textLen) || 'Player';

/** A failure shown in the lobby (`#error`, an alert). */
function setError(text: string): void {
  $('error').textContent = text;
}

/** A plain lobby message that is not a failure (`#notice`), such as leaving a room yourself. */
function setNotice(text: string): void {
  if ($('notice').textContent !== text) $('notice').textContent = text;
}

function showView(view: 'lobby' | 'room'): void {
  $('lobby').hidden = view !== 'lobby';
  $('room').hidden = view !== 'room';
}

// ---- Lobby ------------------------------------------------------------------------------------------------

let finder: RoomFinder | null = null;
/** What had the focus when the attempt under way started. */
let opener: HTMLElement | null = null;

function enterLobby(): void {
  showView('lobby');
  nameInput.disabled = false;
  finder?.close();
  finder = new RoomFinder({
    config, socket: network.socket, links: network.links,
    entered: (session, request) => enterRoom(session, request.kind === 'create' ? request.room.name : ''),
    failed: showFailure,
  });
  finder.onStatus = renderFinder;
  finder.onRooms = renderRooms;
  renderRooms();
  renderFinder();
}

function showFailure({ reason, member, error }: EntryFailure): void {
  if (reason === 'error') console.error(error);
  setNotice('');
  setError(entryText(reason, member));
  restoreFocus();
}

/** After an attempt was started: clear the last message and offer to cancel. */
function attempt(started: boolean): void {
  if (!started) return;
  setError('');
  if (finder?.pending) $('cancel').focus();
}

function restoreFocus(): void {
  if (opener?.isConnected) opener.focus();
  opener = null;
}

function renderFinder(): void {
  if (!finder) return;
  const { stage, problem, pending, limits } = finder;
  const refused = problem === 'game', failed = problem !== null && stage !== 'verifying';
  const status = $('status');
  status.classList.toggle('error', failed);
  status.classList.toggle('muted', !failed);
  status.dataset.connected = String(stage === 'online');
  const text = stage === 'online' ? `Connected to ${config.signalUrl}`
    : failed ? `${entryText(problem)}${refused ? '' : ' Retrying…'}`
    : stage === 'verifying' ? 'Verifying this browser for online play…' : `Connecting to ${config.signalUrl}…`;
  // A live region: write it only when it says something new
  if (status.textContent !== text) status.textContent = text;
  $('reconnect').hidden = !failed || refused || pending !== null;
  if (pending) {
    opener ??= document.activeElement as HTMLElement | null;
    setNotice(stage !== 'online' ? 'Waiting for the connection…' : pending.kind === 'create' ? 'Creating the room…' : 'Joining…');
  }
  $('cancel').hidden = !pending;
  $<HTMLFieldSetElement>('create-fields').disabled = $<HTMLFieldSetElement>('join-fields').disabled = refused || pending !== null;
  if (limits) renderRoomSizes(limits);
  if (refused) $('rooms').replaceChildren();
  for (const button of $('rooms').querySelectorAll('button')) button.disabled = !!button.title || !finder.listed || pending !== null;
}

/** Offer only the room sizes the service allows for this game (until it tells, the page's own choice of 2, 3, 4, 6 or 8). */
function renderRoomSizes(limits: GameLimits): void {
  const select = $<HTMLSelectElement>('room-max');
  if (select.dataset.limits === `${limits.minPlayers}-${limits.maxPlayers}`) return;
  select.dataset.limits = `${limits.minPlayers}-${limits.maxPlayers}`;
  const current = Number(select.value);
  const sizes: number[] = [];
  for (let n = limits.minPlayers; n <= limits.maxPlayers; n++) sizes.push(n);
  if (sizes.length === 0) return;
  const keep = Math.min(Math.max(current, limits.minPlayers), limits.maxPlayers);
  select.replaceChildren(...sizes.map(n => {
    const option = el('option', String(n));
    option.selected = n === keep;
    return option;
  }));
}

function renderRooms(): void {
  const ul = $('rooms');
  ul.replaceChildren();
  if (!finder || finder.problem === 'game') return;
  const { rooms, listed } = finder;
  if (rooms.length === 0) ul.append(el('li', listed ? 'No rooms on this network yet.' : 'Waiting for the list…', 'muted'));
  for (const info of rooms) {
    const li = el('li');
    li.dataset.room = info.room;
    li.append(el('span', info.name, 'room-name'), el('span', ` by ${info.hostName} · ${info.players}/${info.max}${info.locked ? ' · locked' : ''}`));
    if (info.state === 'playing') li.append(el('span', ' · playing', 'muted'));
    if (info.version !== config.version) li.append(el('span', ` · version ${info.version}`, 'muted'));
    const full = info.state !== 'playing' && info.players >= info.max;
    if (full) li.append(el('span', ' · full', 'muted'));
    const btn = el('button', 'Join');
    // `renderFinder` disables the buttons with a reason
    btn.title = info.state === 'playing' ? 'The match has already started.'
      : info.version !== config.version ? `That room runs version ${info.version}; this page runs ${config.version}.`
      : full ? 'The room is full.' : '';
    btn.onclick = () => join({ room: info.room });
    li.append(btn);
    ul.append(li);
  }
  renderFinder();
}

$('create-form').onsubmit = e => {
  e.preventDefault();
  // The service refuses text longer than LIMITS.textLen, so cut the default name as well as a typed one
  if (!finder) return;
  const name = ($<HTMLInputElement>('room-name').value.trim() || `${playerName()}'s room`).slice(0, LIMITS.textLen);
  const password = $<HTMLInputElement>('room-password').value || undefined;
  const max = Number($<HTMLSelectElement>('room-max').value);
  attempt(finder.create({ name, hostName: playerName(), max, password }));
};

function join(target: { room: string } | { code: string }): void {
  const password = $<HTMLInputElement>('join-password').value || undefined;
  if (finder) attempt(finder.join(target, playerName(), password));
}

$('join-form').onsubmit = e => {
  e.preventDefault();
  const code = $<HTMLInputElement>('code').value.trim().toUpperCase();
  if (code) join({ code });
};

$('cancel').onclick = () => {
  if (!finder?.cancel()) return;
  setNotice('Cancelled.');
  restoreFocus();
};
$('reconnect').onclick = () => {
  // The button goes away while it connects
  if (finder?.retry()) $('join-code').focus();
};

// ---- Room -------------------------------------------------------------------------------------------------

/** Redraws the match card of the current room. */
let renderMatch = (): void => {};

function logLine(who: string, text: string, cls?: string): void {
  const li = el('li', undefined, cls);
  if (who) li.append(el('b', `${who}: `));
  li.append(text);
  const ul = $('chat');
  ul.append(li);
  // Scroll the chat list only, not the page
  ul.scrollTop = ul.scrollHeight;
}

function enterRoom(session: RoomSession, title: string, resume?: Lobby<string>): void {
  // Harmless after a hand-over: the room keeps the connection the finder used
  finder?.close();
  finder = opener = null;
  // Open every channel right away, before awaiting anything else
  const mux = channels(session);
  const rules = roomRules(resume?.seats.length ?? session.max, title);
  const state = roomState(mux.channel('room'), rules, resume);
  const chat = mux.channel('chat');

  /** Why this peer left, shown in the lobby: an error (dropped, link lost) or a plain notice (left on purpose). */
  let notice: { text: string; error: boolean } | null = null;
  /** Host: why registering the room failed, until a code arrives. */
  let unlisted = false;

  // Names stay known after a member leaves, for the messages about it
  const names = new Map<number, string>();
  const nameOf = (id: number): string => {
    const n = session.members.get(id)?.name;
    if (n !== undefined) names.set(id, n);
    return n ?? names.get(id) ?? `member #${id}`;
  };
  const log = logLine;

  const render = (): void => {
    const s = state.state;
    const isHost = session.self === session.host;
    $('title').textContent = s?.settings ?? '…';
    $('room-code').textContent = !isHost ? 'only the host sees the code'
      : session.code ?? (unlisted ? 'none, the room is not listed (see chat)' : 'registering…');
    $('role').textContent = isHost ? 'You are the host.' : `Host: ${nameOf(session.host)}`;
    const ul = $('members');
    ul.replaceChildren();
    for (const [id, m] of session.members) {
      names.set(id, m.name);
      const li = el('li');
      li.dataset.member = String(id);
      li.append(el('span', `${m.name} #${id}`));
      if (id === session.host) li.append(el('span', 'host', 'badge host'));
      if (id === session.self) li.append(el('span', 'you', 'badge'));
      if (ready(s, id)) li.append(el('span', 'ready', 'badge ready'));
      if (id !== session.self && m.rtt > 0) li.append(el('span', ` ${Math.round(m.rtt)} ms`, 'muted'));
      ul.append(li);
    }
    $<HTMLInputElement>('title-input').disabled = !isHost;
    $<HTMLButtonElement>('set-title').disabled = !isHost;
    $<HTMLButtonElement>('ready').textContent = ready(s, session.self) ? 'Not ready' : 'Ready';
    const inRoom = s?.phase === 'room';
    $<HTMLButtonElement>('ready').disabled = !inRoom;
    $<HTMLButtonElement>('start').disabled = !inRoom || !isHost || startBlocker(s, session.self, rules) !== null;
    $<HTMLButtonElement>('finish').disabled = !isHost || !match.active;
    drawMatch(session, id => nameOf(id));
  };
  renderMatch = render;

  const leaveRoom = (): void => {
    enterLobby();
    setError(notice?.error ? notice.text : '');
    setNotice(notice && !notice.error ? notice.text : '');
  };

  state.onChange = s => {
    if (s.phase === 'room' && match.active) match.end();
    render();
  };

  const gate = new ChatGate(8, 4000, CHAT_MAX);
  let sequence = 0;
  chat.onMessage = (from, msg) => {
    const text = (msg as { text?: unknown } | null)?.text;
    const seq = (msg as { seq?: unknown } | null)?.seq;
    if (typeof text === 'string' && typeof seq === 'number' && gate.accept(from, text, performance.now(), seq)) {
      log(nameOf(from), text);
    }
  };
  chat.onMember = (id, joined) => {
    if (joined) gate.restartSequence(id);
    log('', `${nameOf(id)} ${joined ? 'joined' : 'left'}.`, 'system');
    render();
  };
  chat.onHost = id => {
    log('', `${nameOf(id)} is now the host.`, 'system');
    render();
  };
  chat.onCode = () => {
    unlisted = false;
    render();
  };
  chat.onRegisterFailed = reason => {
    unlisted = true;
    log('', registerText(reason), 'system');
    render();
  };
  chat.onClosed = reason => {
    if (match.closed(session)) {
      renderMatch = () => drawMatch(null, nameOf);
      return renderMatch();
    }
    notice ??= { text: closeText(reason), error: reason !== 'left' };
    leaveRoom();
  };

  $('chat-form').onsubmit = e => {
    e.preventDefault();
    const input = $<HTMLInputElement>('chat-input');
    const text = input.value.trim().slice(0, CHAT_MAX);
    if (!text) return;
    if (!gate.accept(session.self, text, performance.now(), sequence)) {
      log('', 'Too many messages. Try again in a few seconds.', 'system');
      sequence++;
      return;
    }
    chat.send('all', { text, seq: sequence++ });
    log(nameOf(session.self), text, 'own');
    input.value = '';
  };
  $('title-form').onsubmit = e => {
    e.preventDefault();
    const settings = $<HTMLInputElement>('title-input').value.trim().slice(0, TITLE_MAX);
    if (settings && settings !== state.state?.settings) state.request({ type: 'settings', settings });
  };
  $('ready').onclick = () => state.request({ type: 'ready', ready: !ready(state.state, session.self) });
  $('leave').onclick = () => {
    if (match.active) match.leave();
    session.leave();
  };
  $('start').onclick = () => state.request({ type: 'start' });
  $('finish').onclick = () => {
    state.request({ type: 'finish' });
    state.request({ type: 'back' });
  };

  if (resume) match.play(session, resume);
  else $('chat').replaceChildren();
  // The name was sent when joining; changing it now would not reach anyone
  nameInput.disabled = true;
  showView('room');
  render();
}

// ---- Match ------------------------------------------------------------------------------------------------

/** The match whose members the host's checkboxes list. */
let returnsOf: Lobby<string> | null = null;

/** `session` is null while the connection is lost: the room is out of reach, the match card is not. */
function drawMatch(session: RoomSession | null, nameOf: (id: number) => string): void {
  const { setup, race, recovery } = match;
  $('match').hidden = !setup;
  $<HTMLInputElement>('chat-input').disabled = $<HTMLButtonElement>('send').disabled = !session;
  $<HTMLButtonElement>('leave').hidden = !session;
  if (!setup) return;
  const isHost = session !== null && session.self === session.host;
  if (!session) for (const id of ['ready', 'start', 'set-title', 'title-input', 'finish']) $<HTMLButtonElement>(id).disabled = true;
  // A live region: write it only when it says something new
  const status = match.statusText();
  if ($('match-status').textContent !== status) $('match-status').textContent = status;
  $('match-attempt').textContent = recovery.stage === 'waiting'
    ? `Attempt ${recovery.failures + 1} in ${Math.ceil(recovery.retryInMs / 1000)} s` : '';
  const humans = setup.seats.flatMap((seat, lane) => (seat.kind === 'human' ? [{ lane, member: seat.member }] : []));
  const covered = match.covered();
  $('lanes').replaceChildren(...humans.map(({ lane, member }) => {
    const computer = covered.includes(lane);
    const li = el('li', undefined, computer ? 'computer' : undefined);
    li.dataset.member = String(member);
    const bar = el('progress');
    bar.max = GOAL;
    bar.value = race?.lanes[lane] ?? 0;
    const label = `${lane + 1}. ${nameOf(member)}${computer ? ' (computer)' : ''}`;
    bar.setAttribute('aria-label', label);
    li.append(el('span', label), bar);
    return li;
  }));
  $('frame').textContent = race ? String(race.frame) : '—';
  $('sum').textContent = race ? (match.sum >>> 0).toString(16).padStart(8, '0') : '—';
  $<HTMLButtonElement>('advance').disabled = !match.canAct;
  $<HTMLButtonElement>('cut').disabled = !session || recovery.stage !== 'active';
  $<HTMLButtonElement>('damage').disabled = !match.canDamage;
  $<HTMLButtonElement>('retry').disabled = recovery.stage !== 'waiting' && !match.refused;
  $<HTMLButtonElement>('give-up').disabled = !match.recoverable || match.inControl;
  $('returns').hidden = !isHost;
  if (isHost && returnsOf !== setup) {
    returnsOf = setup;
    $('returns').replaceChildren($('returns').firstElementChild!, ...humans.filter(h => h.member !== session.self).map(({ member }) => {
      const input = el('input');
      input.type = 'checkbox';
      input.value = String(member);
      input.checked = !match.barred.has(member);
      input.onchange = () => { if (input.checked) match.barred.delete(member); else match.barred.add(member); };
      const label = el('label');
      label.append(input, nameOf(member));
      return label;
    }));
  }
}
$('advance').onclick = () => match.request();
$('cut').onclick = () => match.cut();
$('damage').onclick = () => match.damage();
$('retry').onclick = () => match.retry();
$('give-up').onclick = () => match.leave();

$('version').textContent = `game ${config.game} · version ${config.version}`;
if (match.resumeSaved(roomRules)) {
  $('title').textContent = match.setup!.settings;
  renderMatch = () => drawMatch(null, id => `member #${id}`);
  nameInput.disabled = true;
  showView('room');
  renderMatch();
} else enterLobby();
