/**
 * The page around the clients: the simulated network by default, two real WebRTC clients on `#webrtc`. The real ones
 * contact a signaling service, so their frames load only when a visitor asks for them.
 */
import './playground.css';
import './simulated.js';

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
  const real = location.hash === '#webrtc';
  document.getElementById('simulated')!.hidden = real;
  document.getElementById('webrtc')!.hidden = !real;
  for (const link of document.querySelectorAll('.modes a')) {
    if ((link.getAttribute('href') === '#webrtc') === real) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (real) loadClients();
}
window.addEventListener('hashchange', show);
show();
