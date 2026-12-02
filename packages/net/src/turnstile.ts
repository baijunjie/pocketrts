import type { NetConfig } from './config.js';
import { RefusedError } from './signalClient.js';

type Theme = 'auto' | 'dark' | 'light';

interface Turnstile {
  render(container: HTMLElement, options: {
    sitekey: string;
    action: string;
    theme: Theme;
    language: string;
    appearance: 'interaction-only';
    size: 'normal' | 'compact';
    retry: 'never';
    callback: (token: string) => void;
    'error-callback': () => void;
    'expired-callback': () => void;
    'timeout-callback': () => void;
  }): string;
  remove(id: string): void;
}

let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = (): void => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error('Could not load Turnstile'));
    };
    const timeout = setTimeout(fail, 12_000);
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => {
      const turnstile = (window as Window & { turnstile?: Turnstile }).turnstile;
      if (!turnstile) return fail();
      clearTimeout(timeout);
      resolve(turnstile);
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch(error => {
    loading = undefined;
    throw error;
  });
  return loading;
}

/** Configure a browser client's ticket provider with the public Turnstile site key. */
export function turnstileSignalTicket(sitekey: string, mount?: () => HTMLElement, theme: Theme = 'auto'): NonNullable<NetConfig['getSignalTicket']> {
  return async (endpoint, signal) => {
    const url = new URL(endpoint);
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    url.pathname = `/ticket/${url.pathname.split('/').at(-1)}`;
    url.search = '';
    url.hash = '';
    const token = await challenge(sitekey, signal, theme, mount);
    const response = await fetch(url, { method: 'POST', body: token, signal, credentials: 'omit' });
    if (response.status === 404) throw new RefusedError('game');
    if (!response.ok) throw new Error('The signaling service could not issue a ticket');
    const { ticket } = await response.json() as { ticket?: unknown };
    if (typeof ticket !== 'string') throw new Error('Invalid signaling ticket');
    return ticket;
  };
}

async function challenge(sitekey: string, signal: AbortSignal, theme: Theme, mount?: () => HTMLElement): Promise<string> {
  const turnstile = await loadTurnstile();
  signal.throwIfAborted();
  const host = mount?.();
  const container = document.createElement('div');
  if (!host) container.style.cssText = 'position:fixed;bottom:0;right:0;z-index:10000;';
  (host ?? document.body).append(container);
  const size = host && container.getBoundingClientRect().width >= 300 ? 'normal' : 'compact';
  let widget: string | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      const fail = (): void => reject(new Error('Turnstile verification did not complete'));
      abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      widget = turnstile.render(container, {
        sitekey,
        action: 'netplay',
        theme,
        language: document.documentElement?.lang?.toLowerCase() || 'auto',
        appearance: 'interaction-only',
        size,
        retry: 'never',
        callback: resolve,
        'error-callback': fail,
        'expired-callback': fail,
        'timeout-callback': fail,
      });
    });
  } finally {
    if (abort) signal.removeEventListener('abort', abort);
    if (widget !== undefined) turnstile.remove(widget);
    container.remove();
  }
}
