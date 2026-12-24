/**
 * The page around the clients: the simulated network by default, the room finder on `#finder` (simulated too), two real
 * WebRTC clients on `#webrtc`. The real ones
 * contact a signaling service, so their frames load only when a visitor asks for them.
 */
import './playground.css';
import './simulated.js';
import { startFinder } from './finder.js';

function loadClients(): void {
  for (const frame of document.querySelectorAll<HTMLIFrameElement>('iframe[data-src]')) {
    let observer: ResizeObserver | undefined;
    frame.addEventListener('load', () => {
      observer?.disconnect();
      const body = frame.contentDocument?.body;
      if (!body) return;
      const resize = () => { frame.style.height = Math.ceil(body.getBoundingClientRect().height) + 'px'; };
      observer = new ResizeObserver(resize);
      observer.observe(body);
      resize();
    });
    frame.src = frame.dataset.src!;
    frame.removeAttribute('data-src');
  }
}

function show(): void {
  const view = ['finder', 'webrtc'].find(id => location.hash === `#${id}`) ?? 'simulated';
  for (const id of ['simulated', 'finder', 'webrtc']) document.getElementById(id)!.hidden = id !== view;
  for (const link of document.querySelectorAll('.modes a')) {
    if (link.getAttribute('href') === `#${view}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (view === 'webrtc') loadClients();
  if (view === 'finder') startFinder();
}
window.addEventListener('hashchange', show);
show();
