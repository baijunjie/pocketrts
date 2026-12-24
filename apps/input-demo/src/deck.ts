import { placeTooltip } from '@pocketrts/input/hud/core';
import type { Point } from '@pocketrts/input';
import { mountActionMenu, mountCards, mountHorizontalScroll, mountTooltips } from '@pocketrts/input/hud/kit';
import { mountPointerLock } from '@pocketrts/input/pointer-lock/kit';

interface DeckActions {
  count: number;
  pads: Point[];
  firstSelected(): number;
  busy(): boolean;
  begin(): void;
  select(index: number, center: boolean): void;
  project(at: Point): Point | null;
  send(index: number, to: Point): void;
  describe(index: number): string;
}

const button = (id: string) => document.querySelector<HTMLButtonElement>('#' + id)!;
const row = document.querySelector<HTMLElement>('#cards')!;
const deck = document.querySelector<HTMLElement>('#deck')!;
const marker = document.querySelector<HTMLElement>('#drop')!;
const cursor = document.querySelector<SVGSVGElement>('#cursor')!;
const state = document.querySelector('#lock-state')!;
const lockButton = button('lock');

export function mountDeck(actions: DeckActions) {
  const abort = new AbortController();
  const { signal } = abort;
  const idle = 'Use the regular pointer or lock the mouse to try a virtual cursor.';
  const lock = mountPointerLock(document.documentElement, {
    hoverClass: 'hover',
    cursor(point) {
      if (point) cursor.style.transform = `translate(${point.x - 2}px, ${point.y - 2}px)`;
    },
    changed(locked) {
      document.body.classList.toggle('locked', locked);
      lockButton.textContent = locked ? 'Release mouse' : 'Lock mouse';
      state.textContent = locked ? 'Mouse locked. Press Esc to release.' : idle;
    },
    failed() {
      lockButton.textContent = 'Lock mouse';
      state.textContent = 'Mouse lock was denied. Keep playing with the regular pointer.';
    },
  });
  function cancelRequest() {
    if (!lock.pending) return;
    lock.exit();
    lockButton.textContent = 'Lock mouse';
    state.textContent = idle;
  }
  window.addEventListener('blur', e => {
    if (e.target === window) cancelRequest();
  }, { capture: true, signal });
  lockButton.disabled = !lock.supported;
  lockButton.textContent = 'Lock mouse';
  state.textContent = lock.supported ? idle : 'Mouse lock is unavailable. Use the regular pointer or touch.';
  document.querySelector<HTMLElement>('#standalone')!.hidden = window === window.top;
  lockButton.addEventListener('click', e => {
    if (lock.locked) return lock.exit();
    if (lock.pending) return cancelRequest();
    lock.request(e.detail ? { x: e.clientX, y: e.clientY } : { x: innerWidth / 2, y: innerHeight / 2 });
    if (lock.pending) {
      lockButton.textContent = 'Cancel request';
      state.textContent = 'Waiting for the browser to lock the mouse.';
    }
  }, { signal });

  deck.hidden = false;
  const cards = Array.from({ length: actions.count }, (_, i) => {
    const card = document.createElement('button');
    card.innerHTML = `<svg aria-hidden="true" viewBox="-22 -18 44 36"><use href="#craft"/></svg>Drone ${i + 1}`;
    card.dataset.tooltip = actions.describe(i);
    card.addEventListener('click', e => {
      if (!e.detail && !actions.busy()) actions.select(i, false);
    }, { signal });
    row.append(card);
    return card;
  });
  const scroll = mountHorizontalScroll(row, {
    edges({ atStart, atEnd }) {
      button('back').disabled = atStart;
      button('next').disabled = atEnd;
    },
  });
  for (const [id, sign] of [['back', -1], ['next', 1]] as const) {
    button(id).addEventListener('click', () => row.scrollBy(sign * cards[0].offsetWidth, 0), { signal });
  }
  const panel = document.querySelector<HTMLElement>('#routes-menu')!;
  const offers = button('offers'), routes = [button('west'), button('east')];
  const fuel = document.querySelector('#fuel')!, wind = document.querySelector('#wind')!;
  const receipt = document.querySelector('#receipt')!;
  const initial = receipt.textContent;
  let reserve = 12, shift = 0, drone = 0;
  const fares = () => [5 + shift, 14 - shift];
  const menu = mountActionMenu<{ index: number; pad: number; cost: number }>(document.querySelector<HTMLElement>('.stage')!, panel, {
    render() {
      return fares().map((cost, pad) => {
        const route = routes[pad];
        route.disabled = reserve < cost;
        route.querySelector('b')!.textContent = route.disabled ? `Need ${cost} fuel` : `${cost} fuel`;
        return { button: route, key: pad, value: { index: drone, pad, cost } };
      });
    },
    activate({ index, pad, cost }) {
      reserve -= cost;
      actions.send(index, actions.pads[pad]);
      receipt.textContent = `Drone ${index + 1} → ${pad ? 'East' : 'West'} pad · ${cost} fuel spent.`;
      display();
    },
    outside: e => offers.contains(e.target as Node) ? 'ignore' : 'dismiss',
    closed: () => offers.setAttribute('aria-expanded', 'false'),
  });
  function display() {
    fuel.textContent = `Fuel ${reserve}/18`;
    wind.textContent = `Live fares · W ${fares()[0]} / E ${fares()[1]}`;
    menu.refresh();
  }
  function refuel() {
    reserve = 12;
    shift = 0;
    receipt.textContent = initial;
    display();
  }
  refuel();
  const timer = window.setInterval(() => {
    reserve = Math.min(18, reserve + 1);
    shift = (shift + 1) % 5;
    display();
  }, 2000);
  function show(i: number, anchor: HTMLButtonElement, focus: boolean) {
    if (actions.busy() || menu.held) return;
    drone = i;
    document.querySelector('#routes-title')!.textContent = `Drone ${i + 1} · Flight offers`;
    if (menu.open(anchor, focus)) offers.setAttribute('aria-expanded', 'true');
  }
  offers.addEventListener('keydown', e => {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
  }, { signal });
  offers.addEventListener('click', e => {
    if (menu.held) return;
    if (menu.visible) return menu.close();
    show(Math.max(0, actions.firstSelected()), offers, !e.detail);
  }, { signal });
  button('cancel-flight').addEventListener('click', () => menu.close(), { signal });

  const gestures = mountCards<number>(row, {
    resolve(event) {
      if (actions.busy() || menu.held) return null;
      const element = (event.target as Element).closest('button');
      if (!element) return null;
      actions.begin();
      return { element, value: cards.indexOf(element), drag: true, doubleTap: true, hold: true, pressedClass: 'pressed' };
    },
    project: actions.project,
    intent(event) {
      const i = event.card.value;
      switch (event.kind) {
        case 'tap': case 'double-tap': actions.select(i, event.kind === 'double-tap'); break;
        case 'hold': document.querySelector('#status')!.textContent = actions.describe(i); break;
        case 'secondary':
          tips.hide();
          show(i, cards[i], false);
          break;
        case 'drag-start': menu.close(); break;
        case 'preview': {
          marker.hidden = false;
          marker.textContent = event.drop ? `Fly drone ${i + 1}` : 'Drop on map or radar';
          marker.classList.toggle('valid', !!event.drop);
          const pos = placeTooltip(event.at, marker.getBoundingClientRect(),
            { width: innerWidth, height: innerHeight }, 12);
          marker.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
          break;
        }
        case 'end': marker.hidden = true; break;
        case 'drop': actions.send(i, event.drop); break;
      }
    },
  });
  const tips = mountTooltips(document.body, { blocked: () => gestures.dragging });
  tips.element.className = 'flight-tip';

  return {
    get active() { return gestures.active; },
    refuel,
    selectionChanged: menu.invalidate,
    update(selected: boolean[]) {
      cards.forEach((card, i) => {
        const pressed = String(selected[i]), label = actions.describe(i);
        if (card.getAttribute('aria-pressed') !== pressed) card.setAttribute('aria-pressed', pressed);
        if (card.dataset.tooltip !== label) card.dataset.tooltip = label;
      });
    },
    cancel() { gestures.cancel(); tips.hide(); menu.close(); },
    dispose() {
      clearInterval(timer);
      receipt.textContent = initial;
      menu.dispose();
      lock.dispose();
      gestures.dispose();
      tips.dispose();
      scroll.dispose();
      abort.abort();
      row.replaceChildren();
      deck.hidden = true;
      document.body.classList.remove('locked');
      lockButton.disabled = true;
      lockButton.textContent = 'Lock mouse';
      state.textContent = 'Cards, tips, camera pad and mouse lock removed. Map and radar still active.';
    },
  };
}
