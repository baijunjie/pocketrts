/**
 * The room finder on the page: a visitor's `RoomFinder` on the simulated network, three rooms to try it on, and switches
 * for what can go wrong. Which rooms to offer, the password and every word are this page's; the rest is the package's.
 */
import {
  RoomFinder, SignalClient, createRoom,
  type EntryFailure, type NetConfig, type RoomRequest, type RoomSession,
} from '@pocketrts/net';
import { MemoryNetwork } from './memoryNetwork.js';
import { entryText } from './text.js';

const VISITOR = 0;
const SLOW_MS = 700;
const NAME = 'Visitor';
const PASSWORD = 'sesame';

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(`find-${id}`) as T;

/** Assign only on change: some of these are live regions. */
function setText(e: Element, text: string): void {
  if (e.textContent !== text) e.textContent = text;
}

const net = new MemoryNetwork(4);
const config: NetConfig = { signalUrl: 'ws://page', game: 'demo', version: 'simulated' };
let finder: RoomFinder | null = null;
let session: RoomSession | null = null;
let entered: RoomRequest | null = null;
/** Settles the verification the finder waits for. */
let answer: ((human: boolean) => void) | null = null;
/** What had the focus when the attempt under way started. */
let opener: HTMLElement | null = null;
const started = performance.now();

function note(kind: 'info' | 'action' | 'good' | 'bad', text: string): void {
  const li = document.createElement('li'), time = document.createElement('time');
  li.dataset.kind = kind;
  time.textContent = `${((performance.now() - started) / 1000).toFixed(1)} s`;
  li.append(time, text);
  $('log').prepend(li);
  while ($('log').childElementCount > 60) $('log').lastElementChild!.remove();
}

/** Stands in for `turnstileSignalTicket`: the visitor takes as long as they like. */
function verify(_endpoint: string, abort: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const done = (settle: () => void): void => {
      if (answer === mine) answer = null;
      settle();
      render();
    };
    const mine = (human: boolean): void => done(() => (human ? resolve('ticket') : reject(new Error('not verified'))));
    answer = mine;
    abort.addEventListener('abort', () => done(() => reject(abort.reason)), { once: true });
  });
}

function open(): void {
  finder?.close();
  session = entered = null;
  setText($('error'), '');
  finder = new RoomFinder({
    config: { ...config, getSignalTicket: $<HTMLInputElement>('verify').checked ? verify : undefined },
    socket: net.socketsOf(VISITOR),
    links: net.linksOf(VISITOR),
    entered: enter,
    failed: fail,
  });
  let seen = '';
  finder.onStatus = () => {
    const now = connection();
    if (now !== seen) note(finder!.problem ? 'bad' : 'info', (seen = now));
    render();
  };
  finder.onRooms = renderRooms;
  renderRooms();
}

function enter(room: RoomSession, request: RoomRequest): void {
  session = room;
  entered = request;
  room.onMember = render;
  room.onHost = render;
  room.onClosed = reason => {
    note(reason === 'left' ? 'info' : 'bad', reason === 'left' ? 'You left the room.' : 'You lost the room.');
    open();
  };
  // As a page would when it is torn down. The room now owns the connection, so nothing happens to it
  finder!.close();
  note('good', 'In a room. It took over the connection to the service, and the finder is closed.');
  renderRooms();
  $('leave').focus();
}

function fail({ reason, member, request, error }: EntryFailure): void {
  if (reason === 'error') console.error(error);
  const text = `Could not ${request.kind === 'create' ? 'create the room' : 'join'}: ${entryText(reason, member)}`;
  note('bad', text);
  setText($('error'), text);
  render();
  if (reason === 'password') $('password').focus();
  else restoreFocus();
}

function joinButton(room?: string): HTMLElement | undefined {
  return room === undefined ? undefined : [...$('rooms').querySelectorAll('button')].find(b => b.dataset.room === room);
}

function restoreFocus(): void {
  // The list may have been drawn again meanwhile
  const again = opener?.isConnected ? opener : joinButton(opener?.dataset.room);
  // Stay at the message, which is above the list
  again?.focus({ preventScroll: true });
  opener = null;
}

function start(what: string, begin: (finder: RoomFinder) => boolean): void {
  opener = document.activeElement as HTMLElement | null;
  if (!finder || !begin(finder)) return;
  note('action', what);
  setText($('error'), '');
  if (finder.pending) $('cancel').focus();
}

function join(target: { room: string } | { code: string }, label: string): void {
  start(`Join ${label}`, f => f.join(target, NAME, $<HTMLInputElement>('password').value || undefined));
}

function connection(): string {
  const { stage, problem } = finder!;
  if (stage === 'online') return 'Connected to the service.';
  if (stage === 'verifying') return 'Waiting for your verification. This time does not count as a connection timeout.';
  if (stage === 'connecting') return problem ? `${entryText(problem)} Trying again…` : 'Connecting to the service…';
  return problem ? `${entryText(problem)} It tries again on its own.` : '';
}

function render(): void {
  if (!finder) return;
  const { stage, pending } = finder;
  const room = session && [...session.members.values()].map(m => m.name).join(', ');
  setText($('title'), session ? 'In a room' : pending ? (pending.kind === 'create' ? 'Creating a room' : 'Joining') : 'Find a room');
  setText($('status'), session
    ? `${entered?.kind === 'create' ? `You host a room with code ${session.code ?? '…'}.` : 'You joined.'} Members: ${room}.`
    : connection());
  $('cancel').hidden = !pending;
  $('retry').hidden = stage !== 'offline' || pending !== null;
  $('leave').hidden = !session;
  $('challenge').hidden = !answer;
  // Changing it opens a new finder, which would drop the attempt
  $<HTMLInputElement>('verify').disabled = pending !== null;
  for (const b of document.querySelectorAll<HTMLButtonElement>('#finder [data-enter]')) b.disabled = !!session || pending !== null;
  const count = (all: Iterable<{ client: number }>): number => [...all].filter(x => x.client === VISITOR).length;
  setText($('open'), `${count(net.sockets)} to the service, ${count(net.links.values())} to players`);
}

function renderRooms(): void {
  const { rooms, listed } = finder!;
  const focused = $('rooms').contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.room : undefined;
  $('rooms').replaceChildren(...rooms.map(r => {
    const li = document.createElement('li'), text = document.createElement('span'), button = document.createElement('button');
    const name = document.createElement('strong');
    name.textContent = r.name;
    text.append(name, ` ${r.players}/${r.max}${r.locked ? ' · password' : ''}`);
    button.type = 'button';
    button.dataset.enter = '';
    button.dataset.room = r.room;
    button.textContent = 'Join';
    button.setAttribute('aria-label', `Join ${r.name}`);
    button.onclick = () => join({ room: r.room }, r.name);
    li.append(text, button);
    return li;
  }));
  if (!rooms.length) $('rooms').append(Object.assign(document.createElement('li'), { textContent: listed ? 'No rooms.' : 'Waiting for the list…' }));
  render();
  joinButton(focused)?.focus();
}

/** The rooms to try: one open, one full, one with a password. */
async function host(client: number, name: string, max: number, password?: string): Promise<void> {
  const room = await createRoom({
    signal: new SignalClient(config, { socket: net.socketsOf(client) }), links: net.linksOf(client), version: config.version,
  }, { name, hostName: name, max, password });
  if (max === 2) room.setOccupancy(2, 2);
  if (!password && max > 2) $<HTMLInputElement>('code').value = room.code!;
}

/** Called when the view is first opened. */
export function startFinder(): void {
  if (finder) return;
  $('cancel').onclick = () => {
    if (!finder!.cancel()) return;
    note('action', 'Cancelled. A room it still reaches is left at once.');
    restoreFocus();
  };
  $('retry').onclick = () => {
    // The button goes away while it connects
    if (finder!.retry()) $('create').focus({ preventScroll: true });
  };
  $('leave').onclick = () => {
    session?.leave();
    $('create').focus();
  };
  $('create').onclick = () => start('Create a room', f => f.create({ name: 'Your room', hostName: NAME, max: 4 }));
  $('code-form').onsubmit = e => {
    e.preventDefault();
    const code = $<HTMLInputElement>('code').value.trim();
    if (code) join({ code }, `with code ${code.toUpperCase()}`);
  };
  const reply = (human: boolean): void => {
    answer?.(human);
    // The buttons go away; stay at the status, which is above
    $(finder!.pending ? 'cancel' : 'create').focus({ preventScroll: true });
  };
  $('human').onclick = () => reply(true);
  $('robot').onclick = () => reply(false);
  $('reachable').onchange = e => {
    const up = (e.target as HTMLInputElement).checked;
    note('action', up ? 'The service is reachable again.' : 'The service is unreachable for you.');
    if (up) net.restore(VISITOR);
    else net.cutService(VISITOR);
  };
  $('slow').onchange = e => { net.latency[VISITOR] = (e.target as HTMLInputElement).checked ? SLOW_MS : 0; };
  $('verify').onchange = () => { if (!session) open(); };
  open();
  void Promise.all([host(1, 'Harbor', 4), host(2, 'Citadel', 2), host(3, 'Vault', 4, PASSWORD)]);
  // Connections close a moment after they are given up
  setInterval(render, 250);
}
