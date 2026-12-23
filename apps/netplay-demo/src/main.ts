/**
 * Netplay demo page: a lobby (create a room, list the rooms on this network, join by code) and a room (members,
 * chat, and host-authoritative room state: a title and a ready flag per member).
 *
 * Every session gets two channels, opened synchronously right after createRoom / joinRoom resolves:
 * 'room' (HostState) and 'chat' (plain messages, also used for the session events the page shows).
 * A match adds 'seats' (`match.ts`) and can move to another session, which opens the same channels again.
 */
import {
  JoinError, LIMITS, channels, createRoom, joinRoom,
  type Channel, type GameLimits, type RoomDeps, type RoomInfo, type RoomSession, type SignalClient,
} from '@pocketrts/net';
import { connectLobby } from '@pocketrts/net/lobby/kit';
import { ChatGate, startBlocker, type Lobby, type LobbyRules } from '@pocketrts/net/lobby/core';
import { config } from './config.js';
import { CuttableNetwork } from './cuttableNetwork.js';
import { ClientMatch } from './match.js';
import { GOAL } from './race.js';
import { closeText, joinText, registerText } from './text.js';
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
  $('notice').textContent = text;
}

function showView(view: 'lobby' | 'room'): void {
  $('lobby').hidden = view !== 'lobby';
  $('room').hidden = view !== 'room';
}

// ---- Lobby ------------------------------------------------------------------------------------------------

let lobbyClient: SignalClient | null = null;
let busy = false;
/** The service does not serve this game: nothing in the lobby can work. */
let gameRefused = false;
const verificationError = 'Could not verify this browser for online play.';
const verifying = 'Verifying this browser for online play…';

function waitingForVerification(): boolean {
  return Boolean(config.getSignalTicket && !lobbyClient?.connected);
}

function enterLobby(): void {
  showView('lobby');
  nameInput.disabled = false;
  lobbyClient?.close();
  const client = network.signal();
  lobbyClient = client;
  const status = $('status');
  const showStatus = (): void => {
    gameRefused = client.gameRefused;
    status.classList.toggle('error', gameRefused);
    status.classList.toggle('muted', !gameRefused);
    status.dataset.connected = String(client.connected && !gameRefused);
    status.textContent = gameRefused ? joinText('game')
      : client.connected ? `Connected to ${config.signalUrl}`
      : config.getSignalTicket ? verifying : `Connecting to ${config.signalUrl}…`;
    $<HTMLFieldSetElement>('create-fields').disabled = gameRefused || waitingForVerification();
    $<HTMLFieldSetElement>('join-fields').disabled = gameRefused || waitingForVerification();
    renderRooms(client.rooms);
  };
  client.onStatus = showStatus;
  client.onTicketError = () => {
    status.textContent = `${verificationError} Retrying…`;
  };
  // Fires once when the service closes the connection because it does not serve this game (an invalid game id is
  // refused at construction: gameRefused is already true then)
  client.onGameRefused = showStatus;
  client.onRooms = renderRooms;
  client.onLimits = renderRoomSizes;
  if (client.limits) renderRoomSizes(client.limits);
  client.watch();
  showStatus();
}

/** Offer only the room sizes the service allows for this game (until it tells, the page's own choice of 2, 3, 4, 6 or 8). */
function renderRoomSizes(limits: GameLimits): void {
  const select = $<HTMLSelectElement>('room-max');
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

function renderRooms(list: RoomInfo[]): void {
  const ul = $('rooms');
  ul.replaceChildren();
  if (gameRefused) return;
  if (list.length === 0) ul.append(el('li', 'No rooms on this network yet.', 'muted'));
  for (const info of list) {
    const li = el('li');
    li.dataset.room = info.room;
    li.append(el('span', info.name, 'room-name'), el('span', ` by ${info.hostName} · ${info.players}/${info.max}${info.locked ? ' · locked' : ''}`));
    if (info.state === 'playing') li.append(el('span', ' · playing', 'muted'));
    if (info.version !== config.version) li.append(el('span', ` · version ${info.version}`, 'muted'));
    const full = info.state !== 'playing' && info.players >= info.max;
    if (full) li.append(el('span', ' · full', 'muted'));
    const btn = el('button', 'Join');
    const why = info.state === 'playing' ? 'The match has already started.'
      : info.version !== config.version ? `That room runs version ${info.version}; this page runs ${config.version}.`
      : full ? 'The room is full.' : '';
    btn.disabled = why !== '' || waitingForVerification();
    if (why) btn.title = why;
    btn.onclick = () => void join({ room: info.room });
    li.append(btn);
    ul.append(li);
  }
}

async function attempt(start: (deps: RoomDeps) => Promise<RoomSession>, title: string): Promise<void> {
  if (busy || gameRefused || waitingForVerification()) return;
  busy = true;
  setError('');
  setNotice(config.getSignalTicket ? verifying : '');
  $('lobby').classList.add('busy');
  let deps: RoomDeps | undefined;
  let verificationFailed = false;
  try {
    deps = network.deps();
    const { signal } = deps;
    signal.onStatus = connected => {
      if (connected) setNotice('');
    };
    signal.onTicketError = () => {
      verificationFailed = true;
      signal.close();
    };
    const session = await start(deps);
    signal.onStatus = null;
    signal.onTicketError = null;
    lobbyClient?.close();
    lobbyClient = null;
    enterRoom(session, title);
  } catch (e) {
    deps?.signal.close();
    setError(verificationFailed ? `${verificationError} Try again.` : e instanceof JoinError ? joinText(e.reason, e.member) : String(e));
    setNotice('');
  } finally {
    busy = false;
    $('lobby').classList.remove('busy');
  }
}

$('create-form').onsubmit = e => {
  e.preventDefault();
  // The service refuses text longer than LIMITS.textLen, so cut the default name as well as a typed one
  const name = ($<HTMLInputElement>('room-name').value.trim() || `${playerName()}'s room`).slice(0, LIMITS.textLen);
  const password = $<HTMLInputElement>('room-password').value || undefined;
  const max = Number($<HTMLSelectElement>('room-max').value);
  void attempt(deps => createRoom(deps, { name, hostName: playerName(), max, password }), name);
};

function join(target: { room: string } | { code: string }): Promise<void> {
  const password = $<HTMLInputElement>('join-password').value || undefined;
  return attempt(deps => joinRoom(deps, target, playerName(), password), '');
}

$('join-form').onsubmit = e => {
  e.preventDefault();
  const code = $<HTMLInputElement>('code').value.trim().toUpperCase();
  if (code) void join({ code });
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
