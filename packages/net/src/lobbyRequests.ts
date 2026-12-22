import type { Channel } from './channels.js';
import { MAX_PENDING_REQUESTS, type HostState } from './hostState.js';
import type { Lobby, LobbyRequest } from './seats.js';

export type LobbyAction<S, D = never> = Exclude<LobbyRequest<S, D>, { type: 'ready' }> | { type: 'ready'; ready: boolean };
type Edit<S, D> = Extract<LobbyAction<S, D>, { index: number } | { type: 'settings' }> | { type: 'spectate' };
/** A pure builder evaluated at the head of the queue. Return null to skip an obsolete edit. */
export type LobbyEdit<S, D = never> = (state: Lobby<S, D>, self: number) => Edit<S, D> | null;

export type LobbyReceipt =
  | { id: number; status: 'accepted' }
  | { id: number; status: 'rejected'; reason: 'denied' | 'invalid' | 'busy' | 'syncing' | 'host-changed' | 'closed' | 'phase' };

type Reason = Extract<LobbyReceipt, { status: 'rejected' }>['reason'];
const immediate = (type: string) => type === 'ready' || type === 'start' || type === 'finish' || type === 'back';

function handled(message: unknown, self: number): number {
  if (!message || typeof message !== 'object' || !('a' in message) || !Array.isArray(message.a)) return 0;
  for (const entry of message.a) {
    if (Array.isArray(entry) && entry[0] === self && Number.isSafeInteger(entry[1])) return entry[1];
  }
  return 0;
}

export function lobbyRequests<S, D>(channel: Channel, shared: HostState<Lobby<S, D>, LobbyRequest<S, D>>,
  editable: () => boolean, receipt: (result: LobbyReceipt) => void, status: () => void) {
  const session = channel.session;
  type Input = LobbyAction<S, D> | LobbyEdit<S, D>;
  const queue: { id: number; input: Input }[] = [];
  let sequence = 0, nextId = 0, sending = false;
  let authority = session.host;
  let waiting = !shared.isHost;
  const syncing = () => waiting || authority !== session.host || !session.members.has(authority);
  const reject = (id: number, reason: Reason) => receipt({ id, status: 'rejected', reason });

  function cancel(reason: Reason) {
    sending = false;
    for (const item of queue.splice(0)) reject(item.id, reason);
  }

  function pump(caller?: number) {
    while (!sending && queue.length && !syncing()) {
      const { id, input } = queue[0], state = shared.state!;
      try {
        const action = typeof input === 'function' ? input(state, session.self) : input;
        if (!action || (typeof input === 'function' && immediate(action.type))) {
          queue.shift();
          reject(id, 'invalid');
          continue;
        }
        const request = { ...action, host: authority, revision: state.revision } as LobbyRequest<S, D>;
        if (shared.isHost) {
          queue.shift();
          shared.request(request);
          if (shared.state === state) reject(id, 'denied');
          else receipt({ id, status: 'accepted' });
        } else {
          // Send once. A generic store request would be kept for replay to a successor.
          sending = true;
          channel.send(authority, { t: 'req', n: ++sequence, r: request });
        }
      } catch (error) {
        if (queue[0]?.id !== id) throw error;
        sending = false;
        queue.shift();
        reject(id, 'invalid');
        // A deferred builder or send has no caller left to catch the error.
        if (id === caller) throw error;
      }
    }
  }

  function request(input: Input) {
    const id = ++nextId;
    const type = typeof input === 'function' ? 'edit' : input.type;
    if (channel.closed) reject(id, 'closed');
    else if (syncing() || !shared.state) reject(id, 'syncing');
    else if (queue.length >= MAX_PENDING_REQUESTS || (queue.length && immediate(type))) reject(id, 'busy');
    else if (type !== 'finish' && type !== 'back' && !editable()) reject(id, 'phase');
    else {
      queue.push({ id, input: typeof input === 'function' ? input : { ...input } });
      pump(id);
      if (queue.length) status();
    }
    return id;
  }

  function settle(accepted: boolean) {
    const { id } = queue.shift()!;
    sending = false;
    if (accepted) receipt({ id, status: 'accepted' });
    else reject(id, 'denied');
    pump();
    status();
  }

  // Only the store's validated state callback can acknowledge acceptance. Keep the envelope
  // for that synchronous callback so a recovered member also learns its previous sequence.
  let incoming: unknown;
  const receive = channel.onMessage;
  channel.onMessage = (from, message) => {
    if (from === authority && !shared.isHost && message && typeof message === 'object' &&
        't' in message && message.t === 'ack') {
      if (sending && 'n' in message && message.n === sequence) settle(false);
      return;
    }
    incoming = message;
    try { receive(from, message); } finally { incoming = undefined; }
  };
  const host = channel.onHost, member = channel.onMember;
  channel.onMember = (id, joined) => {
    if (!joined && id === authority) {
      waiting = true;
      cancel('host-changed');
      status();
    }
    member(id, joined);
  };
  channel.onHost = id => {
    waiting = true;
    authority = id;
    cancel('host-changed');
    host(id);
    status();
  };

  return {
    request, syncing,
    get pending() { return queue.length; },
    changed(state: Lobby<S, D>) {
      waiting = false;
      authority = session.host;
      if (shared.isHost) return;
      const n = handled(incoming, session.self);
      if (state.phase !== 'room') cancel('phase');
      else if (sending && n === sequence) settle(true);
      if (!sending) sequence = Math.max(sequence, n);
    },
    close() { channel.close(); cancel('closed'); },
  };
}
