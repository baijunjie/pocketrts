/**
 * The demo's own words for the reason codes of the shared layer. The packages carry no user-facing text; every
 * game keeps a table like this one in its own language.
 */
import { LIMITS, type CloseReason, type EntryFailureReason, type JoinReason, type RecoveryFailure, type SignalReason } from '@pocketrts/net';
import type { ResumeReason } from '@pocketrts/net/protocol';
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

const ENTRY_TEXT: Record<EntryFailureReason, string> = {
  ...JOIN_TEXT,
  verification: 'Could not verify this browser for online play.',
  unreachable: 'Could not reach the signaling service.',
  error: 'Something unexpected went wrong.',
};

/** Text for an attempt or a connection of `RoomFinder` that failed; `member` names the unreachable member for `link`. */
export function entryText(reason: EntryFailureReason, member?: string): string {
  return ENTRY_TEXT[reason].replace('{member}', member ?? 'a member');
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

const RESUME_TEXT: Record<ResumeReason, string> = {
  expired: 'The match no longer exists.',
  duplicate: 'Your old connection has not closed yet.',
  version: 'The match runs a different version of the demo.',
  unavailable: 'The match cannot take you back right now.',
  link: 'Could not link directly to every player.',
  timeout: 'Nobody answered in time.',
  game: JOIN_TEXT.game,
  cancelled: 'The attempt was cancelled.',
};

/** Text for one failed attempt to return, which is followed by another. */
export function resumeText(reason: ResumeReason): string {
  return RESUME_TEXT[reason];
}

const RECOVERY_TEXT: Record<RecoveryFailure, string> = {
  expired: RESUME_TEXT.expired,
  version: RESUME_TEXT.version,
  game: RESUME_TEXT.game,
  exhausted: 'You could not return to the match. All attempts failed.',
  unrecoverable: 'You could not return to the match. The host refused your copy.',
  error: 'You could not return to the match.',
};

/** Text for `MatchRecovery` giving up. */
export function recoveryText(reason: RecoveryFailure): string {
  return RECOVERY_TEXT[reason];
}
