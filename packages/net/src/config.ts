/**
 * Caller-supplied configuration. The package reads no environment: games pass their signaling address,
 * game id and build version (for example from their bundler's environment variables).
 */

export interface NetConfig {
  /** Signaling service base address, `ws://` or `wss://`. A trailing slash is tolerated. */
  signalUrl: string;
  /** Game id registered on the signaling service; must match `GAME_ID`. Rooms of different games never meet. */
  game: string;
  /**
   * Build version. Only peers with exactly the same version can share a room (the service lists other
   * versions but refuses joins, and the host checks again). Lockstep games need identical code on every peer.
   */
  version: string;
  /** Acquire a fresh ticket before each connection to a protected signaling service. */
  getSignalTicket?: (endpoint: string, signal: AbortSignal) => Promise<string>;
  /** ICE servers for WebRTC links; defaults to `DEFAULT_ICE_SERVERS` (STUN only). */
  iceServers?: readonly RTCIceServer[];
}

/** The WebSocket address of a game's lobby: `${signalUrl}/${game}`. */
export function signalEndpoint(config: Pick<NetConfig, 'signalUrl' | 'game'>): string {
  return `${config.signalUrl.replace(/\/+$/, '')}/${config.game}`;
}
