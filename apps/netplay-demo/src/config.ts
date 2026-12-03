/**
 * The demo's NetConfig. The packages read no environment: the game passes its own values.
 *
 * - `VITE_SIGNAL_URL`: signaling service base address. Default: the local Node service
 *   (`pnpm --filter @pocketrts/signal dev`) on port 8787 of the host that served this page, so phones on the LAN
 *   can open `http://<computer>:5180` and still reach it.
 * - `VITE_GAME`: game id. Default `demo`, registered by default on the Node dev service.
 * - `VITE_SIGNAL_TURNSTILE_SITE_KEY`: public Turnstile site key for a ticket-protected Worker. Empty: connect without a
 *   ticket, as the local Node service expects.
 * - `VITE_BUILD_VERSION`: a source hash filled in by `vite build`; `dev` in the dev server.
 */
import { turnstileSignalTicket, type NetConfig } from '@pocketrts/net';

const siteKey = import.meta.env.VITE_SIGNAL_TURNSTILE_SITE_KEY;

export const config: NetConfig = {
  signalUrl: import.meta.env.VITE_SIGNAL_URL || `ws://${location.hostname || 'localhost'}:8787`,
  game: import.meta.env.VITE_GAME || 'demo',
  version: import.meta.env.VITE_BUILD_VERSION || 'dev',
  getSignalTicket: siteKey ? turnstileSignalTicket(siteKey, () => document.getElementById('signal-verification')!) : undefined,
};
