/** The browser's sockets and direct links, with a switch: `cut` breaks everything a client has open without a goodbye. */
import {
  SignalClient, rtcLinkFactory, webSocketFactory,
  type Link, type LinkFactory, type NetConfig, type RoomDeps, type SocketFactory, type SocketLike,
} from '@pocketrts/net';

export class CuttableNetwork {
  down = false;
  private readonly open = new Set<SocketLike | Link>();
  private readonly socket: SocketFactory = (url, protocols) => this.keep(webSocketFactory(url, protocols));
  private readonly links: LinkFactory;

  constructor(private readonly config: NetConfig) {
    const links = rtcLinkFactory(config.iceServers);
    this.links = initiator => this.keep(links(initiator));
  }

  signal(): SignalClient { return new SignalClient(this.config, { socket: this.socket }); }

  deps(): RoomDeps { return { signal: this.signal(), links: this.links, version: this.config.version }; }

  cut(): void {
    this.down = true;
    for (const transport of [...this.open]) {
      // Closing it here reports nothing, a failure would
      const failed = transport.onclose;
      transport.close();
      failed?.();
    }
  }

  restore(): void { this.down = false; }

  private keep<T extends SocketLike | Link>(transport: T): T {
    this.open.add(transport);
    const close = transport.close.bind(transport);
    transport.close = () => {
      this.open.delete(transport);
      close();
    };
    return transport;
  }
}
