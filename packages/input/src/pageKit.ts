export interface PageGuard {
  /** Stop guarding and remove every listener and timer. Safe to repeat. */
  dispose(): void;
}

export interface BackGuard extends PageGuard {
  /**
   * Whether the next back navigation will be absorbed. False after each one until the player acts again, and at first
   * too, unless the page is still on an entry that an earlier guard left.
   */
  readonly armed: boolean;
}

export interface BackGuardOptions {
  /** Property set to true in the `history.state` of the guard's own entries. Pick a name no other code on the page uses. */
  marker: string;
  /**
   * A back navigation was absorbed: the page stayed and is unguarded until the player's next press or key.
   *
   * Also runs when `history.back()` called by the application removes the guard entry, and on going forward from it to
   * an entry the application added for the same URL.
   */
  blocked?(): void;
}

export interface EdgeSwipeOptions {
  /**
   * Whether a touch on this element belongs to an interface driven by pointer or touch events. Guarded touches produce
   * no click, so return false for anything that relies on one, such as a button inside the surface.
   */
  owns(target: Element): boolean;
  /** Width of the strip at each side of the screen where a swipe can start, in CSS pixels. Default 24. */
  edgePx?: number;
}

const ZOOM_TOLERANCE = 0.01;
const ZOOM_SETTLE_MS = 250;
const ZOOM_APPLY_MS = 300;

const zoomed = (scale: number): boolean => Math.abs(scale - 1) > ZOOM_TOLERANCE;

function viewportParts(content: string, ...removed: string[]): string[] {
  return content.split(/[,;]/).map(part => part.trim())
    .filter(part => part && !removed.includes(part.split('=')[0].trim().toLowerCase()));
}

const limitedContent = (content: string): string => [...viewportParts(content, 'maximum-scale'), 'maximum-scale=1'].join(', ');

function pinnedContent(content: string, scale: number): string {
  const parts = viewportParts(content, 'initial-scale', 'minimum-scale', 'maximum-scale');
  // Without an initial scale or a width the page would be laid out for a desktop
  if (!parts.some(part => /^width\s*=/i.test(part))) parts.push('width=device-width');
  return [...parts, `minimum-scale=${scale}`, `maximum-scale=${scale}`].join(', ');
}

/**
 * Return the page to its normal size after the browser zoomed it, once the zoom has settled and no pinch is in progress.
 * iOS Safari lets players zoom despite `user-scalable=no`. The viewport meta element is changed for about half a second
 * and put back.
 *
 * Safari sometimes keeps the zoom regardless. The next pinch starts another attempt.
 * Does nothing without `visualViewport` or a viewport meta element.
 */
export function mountZoomReset(): PageGuard {
  const viewport = window.visualViewport;
  if (!viewport) return { dispose() {} };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let applied: { meta: HTMLMetaElement; original: string; content: string; pinned: boolean } | undefined;
  // Zoom of the last attempt. Trying it again without a pinch in between would only repeat a failure.
  let tried: number | undefined;
  // `waiting`: a step came due during a pinch
  let pinching = false, waiting = false;

  function schedule(ms: number): void {
    clearTimeout(timer);
    timer = setTimeout(step, ms);
  }
  function apply(meta: HTMLMetaElement, original: string, content: string, pinned: boolean): void {
    applied = { meta, original, content, pinned };
    meta.content = content;
    tried = viewport!.scale;
    schedule(ZOOM_APPLY_MS);
  }
  function restore(): void {
    // Leave content the application has set in the meantime
    if (applied && applied.meta.content === applied.content) applied.meta.content = applied.original;
    applied = undefined;
  }
  function step(): void {
    // Changing the viewport under the fingers makes the browser and the page fight over the zoom
    waiting = pinching;
    if (waiting) return;
    const { scale } = viewport!;
    if (applied) {
      const { meta, original, content } = applied;
      if (zoomed(scale) && !applied.pinned && meta.content === content) {
        // iOS Safari ignores an upper limit below the current zoom. It does follow the lower limit when that changes
        // while the page rests on it, so make the current zoom the lower limit. Restoring the original then lifts it.
        apply(meta, original, pinnedContent(original, scale), true);
      } else {
        restore();
        schedule(ZOOM_SETTLE_MS);
      }
      return;
    }
    if (!zoomed(scale)) {
      tried = undefined;
      return;
    }
    if (tried !== undefined && Math.abs(scale - tried) <= ZOOM_TOLERANCE) return;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport" i]');
    if (meta) apply(meta, meta.content, limitedContent(meta.content), false);
  }
  function resize(): void {
    if (!applied) schedule(ZOOM_SETTLE_MS);
  }
  function touch(event: TouchEvent): void {
    pinching = event.touches.length > 1;
    if (pinching) tried = undefined;
    if (pinching || !waiting) return;
    waiting = false;
    schedule(ZOOM_SETTLE_MS);
  }
  const touches = ['touchstart', 'touchend', 'touchcancel'] as const;
  const options = { capture: true, passive: true };
  viewport.addEventListener('resize', resize);
  for (const type of touches) window.addEventListener(type, touch, options);
  // The page may be zoomed already
  schedule(ZOOM_SETTLE_MS);

  return {
    dispose() {
      clearTimeout(timer);
      viewport.removeEventListener('resize', resize);
      for (const type of touches) window.removeEventListener(type, touch, options);
      restore();
    },
  };
}

/**
 * Absorb accidental back navigation (button, key or gesture) with an extra history entry for the same URL. Going back
 * only removes that entry, so the page stays.
 *
 * The entry is added on the player's next press or key, because browsers skip entries added without user activation.
 * Until then the page is unguarded. `dispose` leaves an entry already added in the history.
 */
export function mountBackGuard({ marker, blocked }: BackGuardOptions): BackGuard {
  const marked = (): boolean => (history.state as Record<string, unknown> | null)?.[marker] === true;
  // URL of the guard entry the page is on, which is also that of the entry below it
  let guarded = marked() ? location.href : undefined;

  function arm(): void {
    if (marked() || navigator.userActivation?.isActive === false) return;
    const state: unknown = history.state;
    try {
      // Keep the application's state, which a router may read back
      history.pushState({ ...(typeof state === 'object' ? state : null), [marker]: true }, '');
      guarded = location.href;
    } catch {
      // Refused in some sandboxed frames and when called too often. The next press tries again.
    }
  }
  function popped(): void {
    const from = guarded;
    guarded = marked() ? location.href : undefined;
    // Following a fragment link also fires popstate, but changes the URL
    if (!guarded && from === location.href) blocked?.();
  }
  // Which of these grants user activation depends on the device: a mouse on press, a finger on release
  const events = ['pointerdown', 'pointerup', 'keydown'] as const;
  const options = { capture: true, passive: true };
  for (const type of events) window.addEventListener(type, arm, options);
  window.addEventListener('popstate', popped);

  return {
    get armed() { return marked(); },
    dispose() {
      for (const type of events) window.removeEventListener(type, arm, options);
      window.removeEventListener('popstate', popped);
    },
  };
}

/**
 * Keep iOS Safari from starting its back or forward swipe on the game's own touch surfaces, by preventing the default
 * of touches that begin at either side of the screen.
 */
export function mountEdgeSwipeGuard({ owns, edgePx = 24 }: EdgeSwipeOptions): PageGuard {
  if (!(edgePx >= 0 && Number.isFinite(edgePx))) throw new RangeError('edgePx must be finite and nonnegative');

  function atEdge(clientX: number): boolean {
    const view = window.visualViewport;
    // Client coordinates belong to the unzoomed page, the swipe to the screen
    const x = view ? (clientX - view.offsetLeft) * view.scale : clientX;
    const width = view ? view.width * view.scale : window.innerWidth;
    return x <= edgePx || x >= width - edgePx;
  }
  function start(event: TouchEvent): void {
    if (!event.cancelable || !Array.from(event.changedTouches).some(touch => atEdge(touch.clientX))) return;
    if (owns(event.target as Element)) event.preventDefault();
  }
  // Browsers treat touch listeners on the window as passive unless told otherwise
  const options = { capture: true, passive: false };
  window.addEventListener('touchstart', start, options);
  return { dispose: () => window.removeEventListener('touchstart', start, options) };
}
