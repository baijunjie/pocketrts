/** "One HUD, any screen": a frame stands in for the device and the HUD inside it is scaled to fit. */
import { elementFrame, mountHudScaling } from '@pocketrts/input/hud/kit';

const element = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const frame = element('#device'), hud = element('#fit-hud'), field = element('#fit-map'), mark = element('#fit-mark');
const width = element<HTMLInputElement>('#device-width'), height = element<HTMLInputElement>('#device-height');
const fit = element<HTMLInputElement>('#fit'), size = element('#device-size'), result = element('#fit-result'), order = element('#fit-order');

/** Logical sizes the two layouts were designed for. A low screen gets the one without a radar panel. */
const LAYOUTS = { full: { width: 640, height: 360 }, low: { width: 540, height: 220 } };
const LOW_SCREEN = 230;

export function mountFitting() {
  const events = new AbortController(), { signal } = events;
  const scaling = mountHudScaling(hud, {
    minimum(viewport) {
      const tier = viewport.height <= LOW_SCREEN ? 'low' : 'full';
      hud.dataset.tier = tier;
      return fit.checked ? LAYOUTS[tier] : null;
    },
    changed(layout) {
      result.textContent = !layout ? 'Scaling is off. A small screen cuts the HUD.'
        : layout.scale === 1 ? 'The layout fits. No scaling needed.'
          : `Laid out at ${Math.round(layout.width)} × ${Math.round(layout.height)} and drawn at ${Math.round(layout.scale * 100)}%.`;
    },
  });
  function resize(): void {
    frame.style.width = `${width.value}px`;
    frame.style.height = `${height.value}px`;
    size.textContent = `${width.value} × ${height.value}`;
    width.setAttribute('aria-valuetext', `${width.value} pixels`);
    height.setAttribute('aria-valuetext', `${height.value} pixels`);
  }
  for (const slider of [width, height]) slider.addEventListener('input', resize, { signal });
  fit.addEventListener('change', scaling.refresh, { signal });
  let at = { x: 0, y: 0 };
  /** In the map's own pixels, whatever the scale. */
  function place(x: number, y: number): void {
    at = { x: Math.max(0, Math.min(field.offsetWidth, x)), y: Math.max(0, Math.min(field.offsetHeight, y)) };
    mark.hidden = false;
    mark.style.transform = `translate(${at.x}px, ${at.y}px)`;
    order.textContent = `Marker at ${Math.round(at.x)}, ${Math.round(at.y)} in HUD pixels`;
  }
  field.addEventListener('pointerdown', e => {
    const { x, y } = elementFrame(field).toLocal({ x: e.clientX, y: e.clientY });
    place(x, y);
  }, { signal });
  field.addEventListener('keydown', e => {
    const step = { ArrowLeft: [-20, 0], ArrowRight: [20, 0], ArrowUp: [0, -20], ArrowDown: [0, 20] }[e.key];
    if (!step || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (mark.hidden) place(field.offsetWidth / 2, field.offsetHeight / 2);
    else place(at.x + step[0], at.y + step[1]);
  }, { signal });
  // Start with a frame that fits the page. Visitors may widen it and scroll.
  const border = frame.offsetWidth - frame.clientWidth, { paddingLeft, paddingRight } = getComputedStyle(frame.parentElement!);
  const room = frame.parentElement!.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - border;
  if (Number(width.value) > room) width.value = String(Math.floor(room / 10) * 10);
  resize();
  // A browser restoring the form (after Back, or on reload) changes the controls without an event
  addEventListener('pageshow', () => {
    resize();
    scaling.refresh();
  }, { signal });
  return () => {
    events.abort();
    scaling.dispose();
  };
}
