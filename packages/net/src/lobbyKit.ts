import type { Channel } from './channels.js';
import { lobbyRequests, type LobbyReceipt } from './lobbyRequests.js';
import { store, type Lobby, type LobbyRequest, type LobbyRules } from './seats.js';
import type { SignalClient } from './signalClient.js';

export type { LobbyAction, LobbyEdit, LobbyReceipt } from './lobbyRequests.js';
export {
  connectSeats, type ReturnRefusal, type SeatEvent, type SeatGame, type SeatOptions, type SeatState, type SeatStatus,
} from './seatsKit.js';

export interface LobbyLifecycle<S, D = never> {
  /** Original playing state on a fresh recovery session. Default starts in the room. */
  resume?: Lobby<S, D>;
  /** Room membership and request filter, default all session members. Call resync after a policy change. */
  eligible?(member: number): boolean;
  /** Omit to manage transport phases yourself. By default follow the host with signal().
   * With individual return, call backToRoom(signal) on each peer when it dismisses results. */
  match?: {
    /** Default false. Handle a rejected ticket as session failure. */
    resumable?: boolean;
    /** Open match channels synchronously, before awaiting the ticket. */
    enter(setup: Lobby<S, D>, ticket?: Promise<import('./protocol.js').ResumeTicket>): void;
  } & (
    | { return?: 'automatic'; signal(): SignalClient }
    | { return: 'individual' }
  );
}

/** One authority for a channel lifetime. Stamp requests with the host and revision at dispatch. */
export function connectLobby<S, D = never>(channel: Channel, rules: LobbyRules<S, D>, options: LobbyLifecycle<S, D> = {}) {
  const session = channel.session, match = options.match;
  const spectatorRevision = new Map<number, number>();
  const individual = match?.return === 'individual';
  // Seated players must ready up again. Spectators have no ready button, so acknowledge
  // their room revision separately, including after the host changes.
  const waitingForSpectators = (state: Lobby<S, D>) => individual && state.phase === 'room' &&
    state.spectators.some(id => id !== session.self && spectatorRevision.get(id) !== state.revision);
  const shared = store(channel, rules, options.resume, { eligible: options.eligible, waiting: waitingForSpectators });
  let started = match && options.resume ? structuredClone(options.resume) : null;
  let waitingForRoom = false;
  const editable = () => shared.state?.phase === 'room' && !started &&
    session.members.has(session.self) && (options.eligible?.(session.self) ?? true);
  const requests = lobbyRequests(channel, shared, editable, result => lobby.onReceipt(result), () => lobby.onStatus());

  function acknowledgeRoom() {
    const state = shared.state;
    if (individual && !started && !shared.isHost && !requests.syncing() &&
        state?.phase === 'room' && state.spectators.includes(session.self)) {
      channel.send(session.host, { t: 'in-room', revision: state.revision });
    }
  }

  let returning = false;
  function returnHost() {
    if (returning) return false;
    returning = true;
    try {
      const transition = (type: 'finish' | 'back') => {
        shared.request({ type, host: session.host, revision: shared.state!.revision } as LobbyRequest<S, D>);
      };
      if (shared.state?.phase === 'playing') transition('finish');
      if (!channel.closed && shared.state?.phase === 'results') transition('back');
      return !channel.closed && shared.state?.phase === 'room';
    } finally {
      returning = false;
    }
  }

  const lobby = {
    get state() { return shared.state; },
    get isHost() { return shared.isHost; },
    /** Total queued and in flight, including the current request. */
    get pending() { return requests.pending; },
    get awaitingHost() { return requests.syncing(); },
    get canEdit() { return !channel.closed && !requests.syncing() && editable(); },
    /** Local match setup, retained independently of the host's results screen. */
    get started() { return started; },
    /** Host only. A spectator has not yet acknowledged the current room revision. */
    get waitingForSpectators() { return shared.isHost && !!shared.state && waitingForSpectators(shared.state); },
    get waitingForRoom() { return waitingForRoom; },
    onChange: (_state: Lobby<S, D>) => {},
    /** May run synchronously, including for the host and local rejections. */
    onReceipt: (_result: LobbyReceipt) => {},
    /** Re-read pending and local phase flags even if the replicated state did not change. */
    onStatus: () => {},
    /** Returns a local id for onReceipt. Builders run against the latest confirmed state. */
    request: requests.request,
    resync() { if (!channel.closed) shared.resync(); },
    /** True if this individual return consumed the new signaling client. */
    backToRoom(signal: SignalClient) {
      if (channel.closed || !individual || !started || (shared.isHost && !returnHost())) return false;
      started = null;
      waitingForRoom = shared.state?.phase !== 'room';
      session.backToRoom(signal);
      if (!channel.closed) {
        if (waitingForRoom) shared.resync();
        else acknowledgeRoom();
        lobby.onStatus();
      }
      return true;
    },
    dispose: requests.close,
  };
  channel.onClosed = requests.close;
  if (individual) {
    const receive = channel.onMessage;
    channel.onMessage = (from, message) => {
      const state = shared.state;
      if (shared.isHost && state?.phase === 'room' && state.spectators.includes(from) &&
          message && typeof message === 'object' && 't' in message && message.t === 'in-room' &&
          'revision' in message && message.revision === state.revision && spectatorRevision.get(from) !== state.revision) {
        spectatorRevision.set(from, state.revision);
        lobby.onStatus();
        return;
      }
      receive(from, message);
    };
  }
  shared.onChange = state => {
    requests.changed(state);
    if (channel.closed || shared.state !== state) return;
    if (state.phase === 'room') {
      waitingForRoom = false;
      for (const id of spectatorRevision.keys()) if (!state.spectators.includes(id)) spectatorRevision.delete(id);
      acknowledgeRoom();
      if (match && match.return !== 'individual' && started) {
        started = null;
        session.backToRoom(match.signal());
      }
    } else if (waitingForRoom) {
      if (shared.isHost) returnHost();
    } else if (match && state.phase === 'playing' && !started) {
      started = structuredClone(state);
      const ticket = match.resumable ? session.enterResumableMatch() : undefined;
      if (!ticket) session.enterMatch();
      match.enter(started, ticket);
    }
    if (!channel.closed && shared.state === state) lobby.onChange(state);
  };
  return lobby;
}
