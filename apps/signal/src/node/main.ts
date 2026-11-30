/**
 * Command line for the Node entry: `pnpm --filter @pocketrts/signal dev [--games <file>]`.
 * Environment: PORT (default 8787), HOST (default 0.0.0.0, so other devices on the LAN can connect),
 * TRUST_PROXY=1 to take the client address from the first X-Forwarded-For entry (behind a reverse proxy),
 * SIGNAL_GAMES (JSON registry). `--games <file>` (a JSON file) takes precedence over SIGNAL_GAMES; with neither,
 * the development default `{"demo":{}}` is used.
 */
import type { GamesConfig } from '../games.js';
import { listenAddress, loadGames } from './config.js';
import { createSignalServer } from './server.js';

function main(): void {
  const { port, host } = listenAddress(process.env);
  let games: GamesConfig;
  let source: string;
  try {
    ({ games, source } = loadGames(process.argv.slice(2), process.env));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
  const { server } = createSignalServer({ games, trustProxy: process.env.TRUST_PROXY === '1' });
  server.listen(port, host, () => {
    const base = `ws://${host === '0.0.0.0' ? 'localhost' : host}:${port}`;
    console.log(`pocketrts signal (Node) listening on ${base}/<game>`);
    console.log(`games (${source}): ${Object.keys(games).join(', ') || '(none)'}`);
  });
}

main();
