/**
 * Netplay demo page: a lobby (create a room, list the rooms on this network, join by code) and a room (members,
 * chat, and host-authoritative room state: a title and a ready flag per member).
 *
 * Every session gets two channels, opened synchronously right after createRoom / joinRoom resolves:
 * 'room' (HostState) and 'chat' (plain messages, also used for the session events the page shows).
 */
import {
  HostState, JoinError, LIMITS, SignalClient, browserRoomDeps, channels, createRoom, joinRoom, webSocketFactory,
  type Channel, type GameLimits, type RoomDeps, type RoomInfo, type RoomSession,
} from '@pocketrts/net';
import { config } from './config.js';
import { closeText, joinText, registerText } from './text.js';
import './style.css';

// ---- Room state, held by the host -------------------------------------------------------------------------

interface RoomData {
  title: string;
  /** Member id → ready. */
  ready: Record<string, boolean>;
}

type RoomRequest = { title: string } | { ready: boolean };

const TITLE_MAX = 40;
const CHAT_MAX = 200;

function isRoomData(v: unknown): v is RoomData {
  if (typeof v !== 'object' || v === null) return false;
  const d = v as RoomData;
  if (typeof d.title !== 'string' || typeof d.ready !== 'object' || d.ready === null) return false;
  return Object.values(d.ready).every(r => typeof r === 'boolean');
}

function roomState(session: RoomSession, ch: Channel, title: string): HostState<RoomData, RoomRequest> {
  return new HostState<RoomData, RoomRequest>(ch, {
    initial: () => ({ title, ready: Object.fromEntries([...session.members.keys()].map(id => [id, false])) }),
    // Requests come from other peers: validate everything
    reduce: (s, from, r) => {
      if (typeof r !== 'object' || r === null) return null;
      if ('title' in r) {
        if (from !== session.host || typeof r.title !== 'string') return null;
        const t = r.title.trim().slice(0, TITLE_MAX);
        return t && t !== s.title ? { ...s, title: t } : s;
      }
      if ('ready' in r) {
        if (typeof r.ready !== 'boolean') return null;
        return { ...s, ready: { ...s.ready, [from]: r.ready } };
      }
      return null;
    },
    memberJoined: (s, id) => ({ ...s, ready: { ...s.ready, [id]: false } }),
    memberLeft: (s, id) => {
      const { [id]: _gone, ...ready } = s.ready;
      return { ...s, ready };
    },
    reconcile: (s, members) => ({
      ...s,
      ready: Object.fromEntries([...members.keys()].map(id => [id, s.ready[id] ?? false])),
    }),
    isState: isRoomData,
  });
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
  const client = new SignalClient(config, { socket: webSocketFactory });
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
    deps = browserRoomDeps(config);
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

function enterRoom(session: RoomSession, title: string): void {
  // Open every channel right away, before awaiting anything else
  const mux = channels(session);
  const state = roomState(session, mux.channel('room'), title);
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
  const log = (who: string, text: string, cls?: string): void => {
    const li = el('li', undefined, cls);
    if (who) li.append(el('b', `${who}: `));
    li.append(text);
    const ul = $('chat');
    ul.append(li);
    // Scroll the chat list only, not the page
    ul.scrollTop = ul.scrollHeight;
  };

  const render = (): void => {
    const s = state.state;
    const isHost = session.self === session.host;
    $('title').textContent = s?.title ?? '…';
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
      if (s?.ready[id]) li.append(el('span', 'ready', 'badge ready'));
      if (id !== session.self && m.rtt) li.append(el('span', ` ${Math.round(m.rtt)} ms`, 'muted'));
      ul.append(li);
    }
    $<HTMLInputElement>('title-input').disabled = !isHost;
    $<HTMLButtonElement>('set-title').disabled = !isHost;
    $<HTMLButtonElement>('ready').textContent = s?.ready[session.self] ? 'Not ready' : 'Ready';
    $<HTMLButtonElement>('ready').disabled = !s;
  };

  const leaveRoom = (): void => {
    enterLobby();
    setError(notice?.error ? notice.text : '');
    setNotice(notice && !notice.error ? notice.text : '');
  };

  state.onChange = render;

  chat.onMessage = (from, msg) => {
    const text = (msg as { text?: unknown } | null)?.text;
    if (typeof text === 'string' && text.length <= CHAT_MAX) log(nameOf(from), text);
  };
  chat.onMember = (id, joined) => {
    if (joined) log('', `${nameOf(id)} joined.`, 'system');
    else log('', `${nameOf(id)} left.`, 'system');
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
    notice ??= { text: closeText(reason), error: reason !== 'left' };
    leaveRoom();
  };

  $('chat-form').onsubmit = e => {
    e.preventDefault();
    const input = $<HTMLInputElement>('chat-input');
    const text = input.value.trim().slice(0, CHAT_MAX);
    if (!text) return;
    chat.send('all', { text });
    log(nameOf(session.self), text, 'own');
    input.value = '';
  };
  $('title-form').onsubmit = e => {
    e.preventDefault();
    state.request({ title: $<HTMLInputElement>('title-input').value });
  };
  $('ready').onclick = () => state.request({ ready: !state.state?.ready[session.self] });
  $('leave').onclick = () => session.leave();

  $('chat').replaceChildren();
  // The name was sent when joining; changing it now would not reach anyone
  nameInput.disabled = true;
  showView('room');
  render();
}

$('version').textContent = `game ${config.game} · version ${config.version}`;
enterLobby();
