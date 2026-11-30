import './playground.css';

for (const frame of document.querySelectorAll('iframe')) {
  let observer: ResizeObserver | undefined;
  function fitClient() {
    observer?.disconnect();
    const body = frame.contentDocument?.body;
    if (!body) return;
    const resize = () => { frame.style.height = Math.ceil(body.getBoundingClientRect().height) + 'px'; };
    observer = new ResizeObserver(resize);
    observer.observe(body);
    resize();
  }
  frame.addEventListener('load', fitClient);
  if (frame.contentDocument?.readyState === 'complete') fitClient();
}
