/**
 * Named sub-channels over one RoomSession, so independent parts of a game (host-authoritative state, a lockstep
 * scheduler, chat, game messages) share the session without knowing about each other.
 *
 * Every message travels as `{ c: name, m: msg }`. Messages for a channel this peer has not opened are ignored,
 * so open every channel right after the session is created (synchronously, before awaiting anything).
 * `channels()` takes over the session's callbacks and hands every session event to every open channel, in the
 * order the channels were opened; use the channel callbacks instead of the session's from then on.
 *
 * A channel can be closed and its name opened again (for example one 'lockstep' channel per match while the
 * session lives on): a closed channel gets no more messages or events and its `send` does nothing.
 */
import type { CloseReason, RoomSession } from './room.js';
import type { SignalReason } from './signalClient.js';

export interface Channel {
  readonly name: string;
  readonly session: RoomSession;
  /** `close()` was called: no more messages or events, and `send` does nothing. */
  readonly closed: boolean;
  /**
   * Send to one member or to all other members, as `RoomSession.send` (same size limit, envelope included).
   * Does nothing once the channel is closed.
   */
  send(to: number | 'all', msg: unknown): void;
  /**
   * Close this channel: it gets no more messages or session events, `send` does nothing, and the name can be
   * opened again with `channel(name)`, which gives a new `Channel`. Messages for the name that arrive while it
   * is closed are dropped. Closing again does nothing. The session itself is not affected.
   */
  close(): void;
  onMessage: (from: number, msg: unknown) => void;
  onMember: (id: number, joined: boolean) => void;
  onHost: (id: number) => void;
  onClosed: (reason: CloseReason) => void;
  onCode: (code: string | null) => void;
  onRegisterFailed: (reason: SignalReason) => void;
}

export interface Channels {
  readonly session: RoomSession;
  /**
   * Open a channel. A name can be open only once at a time: opening a name that is open throws; after the
   * channel is closed, the name can be opened again.
   */
  channel(name: string): Channel;
}

interface Envelope {
  c: string;
  m: unknown;
}

const opened = new WeakMap<RoomSession, Channels>();

/** The channel multiplexer of a session; calling it again for the same session returns the same one. */
export function channels(session: RoomSession): Channels {
  const existing = opened.get(session);
  if (existing) return existing;
  /** Open channels in the order they were opened. */
  const list: Channel[] = [];
  const byName = new Map<string, Channel>();
  // Snapshot the list for each event: a callback may close or open channels; a channel closed meanwhile is skipped
  const each = (fn: (ch: Channel) => void): void => {
    for (const ch of [...list]) if (!ch.closed) fn(ch);
  };
  session.onMessage = (from, msg) => {
    if (typeof msg !== 'object' || msg === null) return;
    const e = msg as Partial<Envelope>;
    if (typeof e.c !== 'string') return;
    byName.get(e.c)?.onMessage(from, e.m);
  };
  session.onMember = (id, joined) => each(ch => ch.onMember(id, joined));
  session.onHost = id => each(ch => ch.onHost(id));
  session.onClosed = reason => each(ch => ch.onClosed(reason));
  session.onCode = code => each(ch => ch.onCode(code));
  session.onRegisterFailed = reason => each(ch => ch.onRegisterFailed(reason));
  const mux: Channels = {
    session,
    channel(name: string): Channel {
      if (typeof name !== 'string' || name === '') throw new TypeError('Channel name must be a non-empty string');
      if (byName.has(name)) throw new Error(`Channel "${name}" is already open`);
      let closed = false;
      const ch: Channel = {
        name,
        session,
        get closed() {
          return closed;
        },
        send: (to, msg) => {
          if (!closed) session.send(to, { c: name, m: msg } satisfies Envelope);
        },
        close: () => {
          if (closed) return;
          closed = true;
          const i = list.indexOf(ch);
          if (i >= 0) list.splice(i, 1);
          if (byName.get(name) === ch) byName.delete(name);
        },
        onMessage: () => {},
        onMember: () => {},
        onHost: () => {},
        onClosed: () => {},
        onCode: () => {},
        onRegisterFailed: () => {},
      };
      list.push(ch);
      byName.set(name, ch);
      return ch;
    },
  };
  opened.set(session, mux);
  return mux;
}
