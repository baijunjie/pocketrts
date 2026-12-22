import type { Channel } from './channels.js';
import { store, type Lobby, type LobbyRequest, type LobbyRules } from './seats.js';

export type LobbyAction<S, D = never> = Exclude<LobbyRequest<S, D>, { type: 'ready' }> | { type: 'ready'; ready: boolean };

export interface LobbyLifecycle<S, D = never> {
  /** Original playing state on a fresh recovery session. Default starts in the room. */
  resume?: Lobby<S, D>;
  /** Default leaves transport phases to the caller. */
  match?: {
    /** Default false. Handle a rejected ticket as session failure. */
    resumable?: boolean;
    /** Open match channels synchronously, before awaiting the ticket. */
    enter(setup: Lobby<S, D>, ticket?: Promise<import('./protocol.js').ResumeTicket>): void;
    /** A fresh signaling client on return to the room. */
    signal(): import('./signalClient.js').SignalClient;
  };
}

/** One authority for a channel lifetime. Stamp all requests with the setup the sender saw. */
export function connectLobby<S, D = never>(channel: Channel, rules: LobbyRules<S, D>, options: LobbyLifecycle<S, D> = {}) {
  const session = channel.session;
  const shared = store(channel, rules, options.resume, true);
  let inMatch = !!options.resume;
  let authority = session.host;
  const lobby = {
    get state() { return shared.state; },
    get isHost() { return shared.isHost; },
    onChange: (_state: Lobby<S, D>) => {},
    request(action: LobbyAction<S, D>) {
      if (!shared.state || channel.closed) return;
      shared.request({ ...action, host: authority, revision: shared.state.revision } as LobbyRequest<S, D>);
    },
    resync() { if (!channel.closed) shared.resync(); },
    dispose: () => channel.close(),
  };
  shared.onChange = state => {
    authority = session.host;
    const match = options.match;
    if (match && state.phase === 'playing' && !inMatch) {
      inMatch = true;
      const ticket = match.resumable ? session.enterResumableMatch() : undefined;
      if (!ticket) session.enterMatch();
      match.enter(structuredClone(state), ticket);
    } else if (match && state.phase === 'room' && inMatch) {
      inMatch = false;
      session.backToRoom(match.signal());
    }
    if (!channel.closed && shared.state === state) lobby.onChange(state);
  };
  return lobby;
}
