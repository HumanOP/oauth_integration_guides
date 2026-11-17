const messages = [
  '404 - Page not found.', 'The page you requested does not exist.',
  'The requested URL was not found on this server.', 'Error 404: Resource cannot be located.',
  'Page not found. That’s an error.', 'The specified path does not exist.',
  'This page may have been moved or deleted.', '404: Nothing to see here.',
  'The page has gone missing.', 'No document found at this address.',
  'We looked everywhere. Page not found.', 'This URL does not point to a valid page.',
];

export function initializeErrorWindows(desktop) {
  if (!desktop) return;
  const template = desktop.querySelector('[data-error-window]').cloneNode(true);
  let top = 7;
  let drag = null;
  const windows = () => [...desktop.querySelectorAll('[data-error-window]')];
  const random = (min, max) => Math.round(min + Math.random() * (max - min));
  const activate = window => {
    windows().forEach(item => item.classList.toggle('c-window--active', item === window));
    window.style.zIndex = String(++top);
  };
  const position = (window, x, y) => {
    window.dataset.x = String(x);
    window.dataset.y = String(y);
    window.style.transform = `translate(${x}px, ${y}px)`;
  };
  const replace = window => {
    window.remove();
    const remaining = windows().length;
    const count = Math.min(random(remaining ? 0 : 1, 5), 50 - remaining);
    for (let index = 0; index < count; index++) {
      const next = template.cloneNode(true);
      next.querySelector('.c-window__body-text').textContent = messages[random(0, messages.length - 1)];
      const rangeX = Math.max(0, desktop.clientWidth / 2 - 148);
      const rangeY = Math.max(0, desktop.clientHeight / 2 - 150);
      position(next, !remaining && !index ? 0 : random(-rangeX, rangeX), !remaining && !index ? 0 : random(-rangeY, rangeY));
      desktop.append(next);
      activate(next);
    }
    const active = windows().sort((a,b) => Number(a.style.zIndex) - Number(b.style.zIndex)).at(-1);
    if (active) { activate(active); active.querySelector('[data-error-ok]').focus({ preventScroll: true }); }
  };
  desktop.addEventListener('click', event => {
    const window = event.target.closest('[data-error-window]');
    if (!window) return;
    if (event.target.closest('[data-error-ok]')) { event.preventDefault(); replace(window); }
    else activate(window);
  });
  desktop.addEventListener('pointerdown', event => {
    const window = event.target.closest('[data-error-window]');
    if (!window) return;
    activate(window);
    if (!event.target.closest('[data-error-header]') || event.target.closest('button')) return;
    drag = { window, x: event.clientX, y: event.clientY };
    desktop.setPointerCapture(event.pointerId);
  });
  desktop.addEventListener('pointermove', event => {
    if (!drag) return;
    position(drag.window, Number(drag.window.dataset.x) + event.clientX - drag.x, Number(drag.window.dataset.y) + event.clientY - drag.y);
    drag.x = event.clientX; drag.y = event.clientY;
  });
  const stopDrag = () => { drag = null; };
  desktop.addEventListener('pointerup', stopDrag);
  desktop.addEventListener('pointercancel', stopDrag);
  desktop.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.target.closest('a,button') || window.innerWidth <= 480) return;
    const active = desktop.querySelector('.c-window--active');
    if (active) { event.preventDefault(); replace(active); }
  });
}
