const header = document.querySelector('header');
const navList = header?.querySelector('nav ul');
const desktopRoot = navList?.querySelector(':scope > li.relative');
const desktopButtons = desktopRoot ? [...desktopRoot.firstElementChild.querySelectorAll('button')] : [];
const desktopMenus = desktopRoot ? [...desktopRoot.querySelectorAll(':scope > .absolute.top-full.left-0')] : [];

function closeDesktopMenus() {
  desktopMenus.forEach(menu => {
    menu.classList.remove('pointer-events-auto');
    menu.classList.add('pointer-events-none');
    menu.style.removeProperty('transform');
    const panel = menu.children[1];
    if (!panel) return;
    panel.classList.remove('pointer-events-auto');
    panel.classList.add('pointer-events-none');
    panel.style.opacity = '0';
    panel.style.transform = 'translateY(-4px)';
    const frame = panel.firstElementChild;
    if (frame) {
      frame.style.width = '0px';
      frame.style.height = '0px';
      frame.firstElementChild?.replaceChildren();
    }
  });
  desktopButtons.forEach(button => button.querySelector('svg')?.classList.remove('rotate-180'));
}

function openDesktopMenu(index) {
  closeDesktopMenus();
  const menu = desktopMenus[index];
  const button = desktopButtons[index];
  if (!menu || !button) return;
  const template = menu.firstElementChild?.querySelector('.w-max');
  const panel = menu.children[1];
  const frame = panel?.firstElementChild;
  const inner = frame?.firstElementChild;
  if (!template || !panel || !frame || !inner) return;

  const measured = template.getBoundingClientRect();
  const listRect = desktopRoot.getBoundingClientRect();
  const buttonRect = button.getBoundingClientRect();
  const x = buttonRect.left + buttonRect.width / 2 - listRect.left;
  menu.style.transform = `translateX(${x}px)`;
  frame.style.width = `${measured.width}px`;
  frame.style.height = `${Math.ceil(measured.height)}px`;
  inner.replaceChildren(template.cloneNode(true));
  menu.classList.remove('pointer-events-none');
  menu.classList.add('pointer-events-auto');
  panel.classList.remove('pointer-events-none');
  panel.classList.add('pointer-events-auto');
  panel.style.opacity = '1';
  panel.style.transform = 'translateY(0px)';
  button.querySelector('svg')?.classList.add('rotate-180');
}

desktopButtons.forEach((button, index) => button.addEventListener('click', event => {
  event.stopPropagation();
  const isOpen = desktopMenus[index]?.classList.contains('pointer-events-auto');
  if (isOpen) closeDesktopMenus();
  else openDesktopMenu(index);
}));

document.addEventListener('click', event => {
  if (desktopRoot && !desktopRoot.contains(event.target)) closeDesktopMenus();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeDesktopMenus();
    closeMobileMenu();
  }
});

const mobileToggle = header?.querySelector('button[aria-label="Toggle menu"]');
const mobileMenu = header?.querySelector('nav + div.w-full');
let mobileOpen = false;
function closeMobileMenu() {
  if (!mobileMenu || !mobileToggle) return;
  mobileOpen = false;
  mobileMenu.classList.remove('max-h-[calc(100dvh-var(--announcement-topbar-height,0px)-4rem)]', 'overflow-y-auto', 'overscroll-contain', 'py-4');
  mobileMenu.classList.add('max-h-0', 'overflow-hidden');
  mobileToggle.querySelectorAll('span').forEach((line, index) => {
    line.classList.remove('translate-y-[7px]', 'rotate-45', 'opacity-0', '-translate-y-[7px]', '-rotate-45');
    if (index === 0 || index === 2) line.classList.add('bg-white');
  });
}
mobileToggle?.addEventListener('click', () => {
  if (!mobileMenu) return;
  mobileOpen = !mobileOpen;
  if (mobileOpen) {
    closeDesktopMenus();
    mobileMenu.classList.remove('max-h-0', 'overflow-hidden');
    mobileMenu.classList.add('max-h-[calc(100dvh-var(--announcement-topbar-height,0px)-4rem)]', 'overflow-y-auto', 'overscroll-contain', 'py-4');
    const lines = mobileToggle.querySelectorAll('span');
    lines[0]?.classList.add('translate-y-[7px]', 'rotate-45');
    lines[1]?.classList.add('opacity-0');
    lines[2]?.classList.add('-translate-y-[7px]', '-rotate-45');
    header.style.translate = 'none';
  } else closeMobileMenu();
});

header?.querySelectorAll('button[aria-controls]').forEach(button => {
  button.addEventListener('click', () => {
    const panel = document.getElementById(button.getAttribute('aria-controls'));
    if (!panel) return;
    const expanded = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(expanded));
    panel.classList.toggle('grid-rows-[1fr]', expanded);
    panel.classList.toggle('grid-rows-[0fr]', !expanded);
    if (expanded) panel.removeAttribute('inert');
    else panel.setAttribute('inert', '');
    button.querySelector('svg')?.classList.toggle('rotate-180', expanded);
  });
});

let previousScrollY = window.scrollY;
window.addEventListener('scroll', () => {
  const currentScrollY = window.scrollY;
  if (!mobileOpen && header) {
    if (currentScrollY < 80 || currentScrollY < previousScrollY) header.style.translate = 'none';
    else if (currentScrollY > previousScrollY) header.style.translate = '0 -120%';
  }
  previousScrollY = currentScrollY;
}, { passive: true });

const headings = [...document.querySelectorAll('article h2[id]')];
const tocLinks = [...document.querySelectorAll('aside a[href^="#"]')];
if ('IntersectionObserver' in window && headings.length && tocLinks.length) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      tocLinks.forEach(link => link.classList.toggle('border-foreground/30', link.hash === `#${entry.target.id}`));
    });
  }, { rootMargin: '-15% 0px -75% 0px' });
  headings.forEach(heading => observer.observe(heading));
}

document.querySelectorAll('button').forEach(button => {
  if (button.textContent.trim() !== 'Copy link') return;
  button.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(window.location.href); } catch {}
    const label = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    if (label) {
      const previous = label.textContent;
      label.textContent = ' Copied';
      window.setTimeout(() => { label.textContent = previous; }, 1500);
    }
  });
});

document.querySelectorAll('form').forEach(form => form.addEventListener('submit', event => event.preventDefault()));

document.querySelectorAll('button[data-copy-btn]').forEach(button => {
  button.addEventListener('click', async () => {
    const code = button.parentElement?.querySelector('pre')?.innerText ?? '';
    try { await navigator.clipboard.writeText(code); } catch {}
  });
});
