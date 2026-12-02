/**
 * Browser implementations of the transports: WebSocket (to the signaling service) and WebRTC data channels
 * (direct links between members). The default ICE configuration is STUN only (stun.cloudflare.com), no TURN:
 * peers that cannot reach each other (symmetric NAT and the like) fail by timeout in the room session.
 */
import type { NetConfig } from './config.js';
import type { RoomDeps } from './room.js';
import { SignalClient } from './signalClient.js';
import type { Link, LinkFactory, SocketFactory, SocketLike } from './transport.js';

export const webSocketFactory: SocketFactory = (url, protocols) => {
  const ws = new WebSocket(url, protocols);
  const s: SocketLike = {
    send: text => {
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    },
    close: () => {
      s.onclose = null;
      ws.close();
    },
    onopen: null,
    onmessage: null,
    onclose: null,
  };
  ws.onopen = () => s.onopen?.();
  ws.onmessage = e => {
    if (typeof e.data === 'string') s.onmessage?.(e.data);
  };
  ws.onclose = e => {
    const cb = s.onclose;
    s.onclose = null;
    // Pass the close code on (CLOSE.game tells the client not to reconnect)
    cb?.(e?.code);
  };
  return s;
};

/**
 * Default ICE servers: one public STUN server, no TURN. Pass your own (for example with TURN) through
 * `NetConfig.iceServers`. Frozen, entries included: it is shared by every link of every session.
 */
export const DEFAULT_ICE_SERVERS: readonly RTCIceServer[] = Object.freeze([Object.freeze({ urls: 'stun:stun.cloudflare.com:3478' })]);

/** Longest wait (ms) for the send buffer to drain when a link is closed. */
const CLOSE_DRAIN_MS = 1000;

/** A mutable copy of one ICE server entry (its `urls` array included). */
const copyIceServer = (s: RTCIceServer): RTCIceServer => ({ ...s, urls: Array.isArray(s.urls) ? [...s.urls] : s.urls });

/** Handshake data: a session description or one candidate (null when gathering is complete). */
type RtcSignal = { sdp: RTCSessionDescriptionInit } | { ice: RTCIceCandidateInit | null };

class RtcLink implements Link {
  onsignal: ((data: unknown) => void) | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  private readonly pc: RTCPeerConnection;
  private readonly dc: RTCDataChannel;
  /** Handshake data is processed one by one in arrival order (setRemoteDescription is asynchronous). */
  private chain: Promise<void> = Promise.resolve();
  private pendingIce: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(initiator: boolean, iceServers: readonly RTCIceServer[]) {
    // RTCConfiguration takes a mutable array: hand it a copy, never the caller's (possibly frozen) objects
    this.pc = new RTCPeerConnection({ iceServers: iceServers.map(copyIceServer) });
    // Both sides agree on the same channel (negotiated), so neither waits for an announcement
    this.dc = this.pc.createDataChannel('room', { negotiated: true, id: 0, ordered: true });
    this.pc.onicecandidate = e => this.emit({ ice: e.candidate ? e.candidate.toJSON() : null });
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') this.fail();
    };
    this.dc.onopen = () => {
      if (!this.closed) this.onopen?.();
    };
    this.dc.onmessage = e => {
      if (!this.closed && typeof e.data === 'string') this.onmessage?.(e.data);
    };
    this.dc.onclose = () => this.fail();
    if (initiator) {
      this.chain = this.chain.then(async () => {
        await this.pc.setLocalDescription(await this.pc.createOffer());
        this.emit({ sdp: this.pc.localDescription!.toJSON() });
      }).catch(() => this.fail());
    }
  }

  signal(data: unknown): void {
    const s = data as RtcSignal;
    this.chain = this.chain.then(async () => {
      if (this.closed) return;
      if ('sdp' in s) {
        await this.pc.setRemoteDescription(s.sdp);
        if (s.sdp.type === 'offer') {
          await this.pc.setLocalDescription(await this.pc.createAnswer());
          this.emit({ sdp: this.pc.localDescription!.toJSON() });
        }
        for (const c of this.pendingIce.splice(0)) await this.addIce(c);
      } else if ('ice' in s && s.ice) {
        if (this.pc.remoteDescription) await this.addIce(s.ice);
        else this.pendingIce.push(s.ice);
      }
    }).catch(() => this.fail());
  }

  /**
   * A candidate that cannot be added (unsupported address family, stale and so on) is not a handshake failure:
   * ignore it, other candidates can still connect. Only a failed session description closes the link.
   */
  private async addIce(c: RTCIceCandidateInit): Promise<void> {
    try {
      await this.pc.addIceCandidate(c);
    } catch {
      // Ignore this one candidate
    }
  }

  send(text: string): void {
    if (!this.closed && this.dc.readyState === 'open') this.dc.send(text);
  }

  /**
   * Closing the connection at once discards what is still in the send buffer, such as a last message sent just
   * before (a verdict telling the other side why it is dropped): let the buffer drain first, for at most
   * CLOSE_DRAIN_MS. Nothing is sent, received or reported meanwhile.
   */
  close(): void {
    this.onclose = null;
    if (this.closed) return;
    if (this.dc.readyState !== 'open' || this.dc.bufferedAmount === 0) return this.shut();
    this.closed = true;
    const done = (): void => {
      clearTimeout(timer);
      this.dc.onbufferedamountlow = null;
      this.release();
    };
    const timer = setTimeout(done, CLOSE_DRAIN_MS);
    this.dc.bufferedAmountLowThreshold = 0;
    this.dc.onbufferedamountlow = done;
  }

  private emit(s: RtcSignal): void {
    if (!this.closed) this.onsignal?.(s);
  }

  private fail(): void {
    if (this.closed) return;
    const cb = this.onclose;
    this.onclose = null;
    this.shut();
    cb?.();
  }

  private shut(): void {
    if (this.closed) return;
    this.closed = true;
    this.release();
  }

  private release(): void {
    this.dc.close();
    this.pc.close();
  }
}

export function rtcLinkFactory(iceServers: readonly RTCIceServer[] = DEFAULT_ICE_SERVERS): LinkFactory {
  return initiator => new RtcLink(initiator, iceServers);
}

/**
 * Everything `createRoom` / `joinRoom` need in a browser: a new signaling client (owned by the session from then
 * on), WebRTC links with `config.iceServers`, and the build version.
 */
export function browserRoomDeps(config: NetConfig): RoomDeps {
  return {
    signal: new SignalClient(config, { socket: webSocketFactory }),
    links: rtcLinkFactory(config.iceServers),
    version: config.version,
  };
}
