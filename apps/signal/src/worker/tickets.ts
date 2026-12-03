import { SIGNAL_TICKET_PROTOCOL } from '@pocketrts/net/protocol';
import { netKey } from '../netKey.js';

const TICKET_ACTION = 'netplay';
const TICKET_MS = 60_000;
// Keep the redemption until both the ticket and the original Turnstile token have expired.
const REDEMPTION_MS = 360_000;
const TOKEN_LIMIT = 2048;
const encoder = new TextEncoder();

export interface TicketEnv {
  TURNSTILE_SECRET?: string;
  SIGNAL_TICKET_SECRET?: string;
}

export function offeredTicket(req: Request): string | undefined {
  const protocols = req.headers.get('Sec-WebSocket-Protocol')?.split(',').map(part => part.trim());
  if (protocols?.length === 2 && protocols[0] === SIGNAL_TICKET_PROTOCOL) return protocols[1];
  return undefined;
}

export async function issueTicket(req: Request, env: TicketEnv, game: string, origin: string): Promise<Response> {
  const headers = ticketHeaders(origin);
  if (!env.TURNSTILE_SECRET || !env.SIGNAL_TICKET_SECRET) return new Response(null, { status: 503, headers });
  // Tickets are bound to the client's network, so a request without an address can never redeem one. Cloudflare fills
  // in CF-Connecting-IP (also under local wrangler dev), so only an unusual setup reaches this refusal.
  const ip = req.headers.get('CF-Connecting-IP');
  if (!ip) return new Response(null, { status: 403, headers });
  const token = await readToken(req);
  if (!token) return new Response(null, { status: 400, headers });
  try {
    const result = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!result.ok) return new Response(null, { status: 503, headers });
    const verified = await result.json<{ success?: boolean; hostname?: string; action?: string }>();
    if (verified.success !== true || verified.hostname !== new URL(origin).hostname || verified.action !== TICKET_ACTION) {
      return new Response(null, { status: 403, headers });
    }
    // Hash the challenge token so simultaneous successful verifications still yield only one usable ticket.
    const nonce = toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(token))));
    const expires = Date.now() + TICKET_MS;
    const data = claims(game, origin, netKey(ip), nonce, expires);
    const signature = await crypto.subtle.sign('HMAC', await ticketKey(env.SIGNAL_TICKET_SECRET), data);
    return Response.json({ ticket: `ticket.${nonce}.${expires}.${toHex(new Uint8Array(signature))}` }, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}

export function ticketHeaders(origin: string) {
  return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
}

/** The ticket's nonce and the network it was issued to, or `null` when the ticket does not hold for this request. */
export async function verifyTicket(
  req: Request, secret: string, game: string, origin: string, ticket: string,
): Promise<{ nonce: string; net: string } | null> {
  const parts = /^ticket\.([a-f0-9]{64})\.(\d{13})\.([a-f0-9]{64})$/.exec(ticket);
  if (!parts) return null;
  const [, nonce, timestamp, signature] = parts as RegExpExecArray & [string, string, string, string];
  const expires = Number(timestamp);
  if (expires <= Date.now()) return null;
  const ip = req.headers.get('CF-Connecting-IP');
  if (!ip) return null;
  const bytes = Uint8Array.from(signature.match(/../g)!, byte => Number.parseInt(byte, 16));
  const net = netKey(ip);
  const data = claims(game, origin, net, nonce, expires);
  return await crypto.subtle.verify('HMAC', await ticketKey(secret), bytes, data) ? { nonce, net } : null;
}

export function redeemTicket(sql: SqlStorage, nonce: string): boolean {
  sql.exec('CREATE TABLE IF NOT EXISTS redeemed_tickets (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS redeemed_expiry ON redeemed_tickets (expires)');
  const now = Date.now();
  sql.exec('DELETE FROM redeemed_tickets WHERE expires <= ?', now);
  // A single SQL write decides the winner across concurrent upgrades and survives lobby eviction.
  return sql.exec('INSERT OR IGNORE INTO redeemed_tickets (nonce, expires) VALUES (?, ?)', nonce, now + REDEMPTION_MS).rowsWritten > 0;
}

async function readToken(req: Request): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let token = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return token + decoder.decode();
      size += chunk.value.byteLength;
      if (size > TOKEN_LIMIT) {
        await reader.cancel();
        return null;
      }
      token += decoder.decode(chunk.value, { stream: true });
    }
  } catch {
    return null;
  }
}

function claims(game: string, origin: string, net: string, nonce: string, expires: number) {
  return encoder.encode(JSON.stringify([game, origin, net, nonce, expires]));
}

function ticketKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
