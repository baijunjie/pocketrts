/**
 * The two transports the client depends on, injected through interfaces: in browsers a WebSocket and WebRTC
 * data channels (see `browser.ts`), in tests in-memory fakes.
 */

/** A text message connection to the signaling service (a minimal subset of WebSocket). */
export interface SocketLike {
  send(text: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((text: string) => void) | null;
  /**
   * The connection closed (including a failed connect). Fires once. `code` is the WebSocket close code when the
   * service closed the connection (such as `CLOSE.game`); absent or another value otherwise.
   */
  onclose: ((code?: number) => void) | null;
}

export type SocketFactory = (url: string, protocols?: string[]) => SocketLike;

/**
 * A direct connection to another member: a reliable, ordered text message channel.
 * Both sides exchange handshake data to connect: whatever one side's `onsignal` emits is passed verbatim to the
 * other side's `signal()`, carried by the caller over the signaling service or an existing link.
 */
export interface Link {
  signal(data: unknown): void;
  send(text: string): void;
  close(): void;
  onsignal: ((data: unknown) => void) | null;
  onopen: (() => void) | null;
  onmessage: ((text: string) => void) | null;
  /** The channel closed (handshake failure, closed by the other side). Fires once; not fired when the caller calls `close()`. */
  onclose: (() => void) | null;
}

/** The side with `initiator` true starts the handshake (emits the first handshake message). */
export type LinkFactory = (initiator: boolean) => Link;
