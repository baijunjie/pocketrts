/**
 * The demo's own words for the reason codes of the shared layer. The packages carry no user-facing text; every
 * game keeps a table like this one in its own language.
 */
import { LIMITS, type CloseReason, type JoinReason, type SignalReason } from '@pocketrts/net';
import type { SelfDropReason } from '@pocketrts/lockstep';
import { config } from './config.js';

const JOIN_TEXT: Record<JoinReason, string> = {
  'no-room': 'No such room. It may have closed.',
  full: 'The room is full.',
  playing: 'The match has already started.',
  password: 'Wrong password.',
  version: 'That room runs a different version of the demo.',
  rooms: 'Your network already has too many rooms.',
  limits: 'That room size is not allowed for this game.',
  text: `A name, password or room code is empty or too long (at most ${LIMITS.textLen} characters).`,
  'no-hello': 'The signaling service was not ready. Try again.',
  disconnected: 'Lost the connection to the signaling service.',
  timeout: 'The signaling service did not answer. Is it running?',
  game: `The signaling service does not serve the game "${config.game}". Is it registered there?`,
  closed: 'The request was cancelled.',
  link: 'Could not link directly to {member}. Your networks may block direct connections.',
  'host-left': 'The host left while you were joining.',
  cancelled: 'The host gave up on your join.',
  'join-timeout': 'Joining took too long.',
};

/** Text for a failed createRoom / joinRoom; `member` names the unreachable member for `link`. */
export function joinText(reason: JoinReason, member?: string): string {
  return JOIN_TEXT[reason].replace('{member}', member ?? 'a member');
}

/** Text for `RoomSession.onRegisterFailed`: the room stays open but is not listed and has no code. */
export function registerText(reason: SignalReason): string {
  return `The room could not be listed, so it has no code for now: ${JOIN_TEXT[reason]}`;
}

const CLOSE_TEXT: Record<CloseReason, string> = {
  left: 'You left the room.',
  link: 'You lost the connection to the room.',
};

export function closeText(reason: CloseReason): string {
  return CLOSE_TEXT[reason];
}

const DROP_TEXT: Record<SelfDropReason, string> = {
  left: 'left the match',
  desync: 'went out of sync',
  stall: 'stopped responding',
  load: 'did not finish loading',
  isolated: 'was cut off from everyone',
  hidden: 'stayed in the background too long',
};

/** "<who> <reason>", for drops of other members and for this peer. */
export function dropText(who: string, reason: SelfDropReason): string {
  return `${who} ${DROP_TEXT[reason]}.`;
}
