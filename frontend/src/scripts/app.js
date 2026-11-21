const header = document.querySelector('header');
const navList = header?.querySelector('nav ul');
const desktopRoot = navList?.querySelector(':scope > li.relative');
const desktopButtons = desktopRoot ? [...desktopRoot.firstElementChild.querySelectorAll('button')] : [];
const desktopMenus = desktopRoot ? [...desktopRoot.querySelectorAll(':scope > .absolute.top-full.left-0')] : [];
let activeDesktopMenu = -1;
let desktopMenuCloseTimer;
let desktopMenuContentTimer;
const menuEase = 'cubic-bezier(0.25, 0.1, 0.25, 1)';

desktopMenus.forEach(menu => {
  const panel = menu.children[1];
  const frame = panel?.firstElementChild;
  menu.style.transition = `transform 220ms ${menuEase}`;
  if (panel) panel.style.transition = `opacity 200ms ${menuEase}, transform 200ms ${menuEase}`;
  if (frame) frame.style.transition = `width 220ms ${menuEase}, height 220ms ${menuEase}`;
});

function closeDesktopMenus() {
  clearTimeout(desktopMenuCloseTimer);
  clearTimeout(desktopMenuContentTimer);
  desktopMenus.forEach(menu => {
    menu.classList.remove('pointer-events-auto');
    menu.classList.add('pointer-events-none');
    menu.style.transition = 'transform 0ms';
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
    }
  });
  desktopButtons.forEach(button => button.querySelector('svg')?.classList.remove('rotate-180'));
  activeDesktopMenu = -1;
}

function scheduleDesktopMenuClose() {
  clearTimeout(desktopMenuCloseTimer);
  desktopMenuCloseTimer = setTimeout(closeDesktopMenus, 120);
}

function openDesktopMenu(index) {
  clearTimeout(desktopMenuCloseTimer);
  clearTimeout(desktopMenuContentTimer);
  // The production header uses one shared mega-menu panel for all three
  // desktop navigation triggers. Its position follows the trigger being used.
  const menu = desktopMenus[0];
  const button = desktopButtons[index];
  if (!menu || !button) return;
  if (activeDesktopMenu === index) return;
  // The hidden production markup contains one direct template per trigger:
  // Products, Solutions, then Resources. Avoid the nested .w-max used inside
  // the Solutions layout when selecting the top-level template.
  const template = menu.firstElementChild?.children[index];
  const panel = menu.children[1];
  const frame = panel?.firstElementChild;
  const inner = frame?.firstElementChild;
  if (!template || !panel || !frame || !inner) return;
  const switching = activeDesktopMenu >= 0 && activeDesktopMenu !== index;
  const direction = switching ? index - activeDesktopMenu : 0;

  desktopButtons.forEach((item, itemIndex) => {
    if (itemIndex !== index) item.querySelector('svg')?.classList.remove('rotate-180');
  });
  const measured = template.getBoundingClientRect();
  const listRect = desktopRoot.getBoundingClientRect();
  const buttonRect = button.getBoundingClientRect();
  const x = buttonRect.left + buttonRect.width / 2 - listRect.left;
  menu.style.transition = switching ? `transform 220ms ${menuEase}` : 'transform 0ms';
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

  if (switching) {
    const previous = inner.querySelector('[data-menu-current="true"]') || inner.firstElementChild;
    const outgoing = document.createElement('div');
    outgoing.dataset.menuOutgoing = 'true';
    Object.assign(outgoing.style, {
      position: 'absolute', top: '0', left: '0', width: `${frame.getBoundingClientRect().width}px`,
      opacity: '1', transform: 'translateX(0px)', pointerEvents: 'none',
      transition: `opacity 180ms ${menuEase}, transform 180ms ${menuEase}`,
    });
    if (previous) outgoing.append(previous.cloneNode(true));

    const incoming = document.createElement('div');
    incoming.dataset.menuCurrent = 'true';
    Object.assign(incoming.style, {
      position: 'absolute', top: '0', left: `${direction > 0 ? 10 : -10}px`,
      width: `${measured.width}px`, opacity: '0', pointerEvents: 'auto',
      transition: `opacity 180ms ${menuEase}, transform 180ms ${menuEase}`,
    });
    incoming.append(template.cloneNode(true));
    inner.replaceChildren(outgoing, incoming);
    requestAnimationFrame(() => {
      incoming.style.opacity = '1';
      incoming.style.transform = 'translateX(0px)';
      outgoing.style.opacity = '0';
      outgoing.style.transform = `translateX(${direction > 0 ? -10 : 10}px)`;
    });
    desktopMenuContentTimer = setTimeout(() => {
      if (activeDesktopMenu !== index) return;
      incoming.style.position = 'relative';
      incoming.style.left = '0px';
      inner.replaceChildren(incoming);
    }, 190);
  } else {
    const content = template.cloneNode(true);
    content.dataset.menuCurrent = 'true';
    inner.replaceChildren(content);
  }
  button.querySelector('svg')?.classList.add('rotate-180');
  activeDesktopMenu = index;
}

desktopRoot?.addEventListener('pointerenter', () => clearTimeout(desktopMenuCloseTimer));
desktopButtons.forEach((button, index) => {
  button.addEventListener('pointerenter', () => openDesktopMenu(index));
  button.addEventListener('focus', () => openDesktopMenu(index));
  button.addEventListener('click', event => {
    event.stopPropagation();
    openDesktopMenu(index);
  });
});

desktopRoot?.addEventListener('pointerleave', scheduleDesktopMenuClose);

document.addEventListener('click', event => {
  if (desktopRoot && !desktopRoot.contains(event.target)) scheduleDesktopMenuClose();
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
let headerHidden = false;
const isCenteredHeader = () => window.matchMedia('(min-width: 768px)').matches;
function setHeaderHidden(hidden) {
  if (!header) return;
  headerHidden = hidden;
  const x = isCenteredHeader() ? '-50%' : '0px';
  header.style.translate = hidden ? `${x} calc(-100% - 32px)` : (isCenteredHeader() ? '-50% 0px' : 'none');
}

window.addEventListener('resize', () => {
  if (!header) return;
  const x = isCenteredHeader() ? '-50%' : '0px';
  header.style.translate = headerHidden ? `${x} calc(-100% - 32px)` : (isCenteredHeader() ? '-50% 0px' : 'none');
});

window.addEventListener('scroll', () => {
  const currentScrollY = window.scrollY;
  const atPageBottom = window.innerHeight + currentScrollY >= document.documentElement.scrollHeight - 1;
  if (atPageBottom) {
    setHeaderHidden(false);
  } else if (isCenteredHeader()) {
    if (currentScrollY < 80 || currentScrollY < previousScrollY) setHeaderHidden(false);
    else if (currentScrollY > previousScrollY) setHeaderHidden(true);
  } else if (headerHidden && currentScrollY < previousScrollY) {
    setHeaderHidden(false);
  }
  previousScrollY = currentScrollY;
}, { passive: true });

const outline = document.querySelector('[data-section-outline]');
const guideProse = document.querySelector('article .cms-prose');
if (outline && guideProse) {
  const entries = guideProse.querySelectorAll(
    ':scope > .guide-content-section > :is(h2, h3)[id], :scope > [data-toc-label][id]'
  );
  const list = document.createDocumentFragment();
  let section;
  let sectionItem;
  let stages;

  for (const entry of entries) {
    const isStage = entry.matches('h3');
    if (isStage && entry.parentElement !== section) continue;

    const item = document.createElement('li');
    const link = document.createElement('a');
    link.className = outline.dataset.sectionOutline;
    link.href = `#${entry.id}`;
    link.textContent = entry.dataset.tocLabel ?? entry.textContent.trim();
    item.append(link);

    if (isStage) {
      if (!stages) {
        stages = document.createElement('ul');
        stages.className = 'guide-template__toc-stages';
        sectionItem.append(stages);
      }
      stages.append(item);
      continue;
    }

    list.append(item);
    if (entry.matches('h2')) {
      section = entry.parentElement;
      sectionItem = item;
      stages = undefined;
    }
  }

  if (list.childElementCount) outline.replaceChildren(list);
}

const tocLinks = [...document.querySelectorAll('.guide-template__toc-list a[href^="#"]')];
const tocTargets = [...new Set(tocLinks.map(link => document.getElementById(link.hash.slice(1)))
  .filter(target => target?.closest('article')))];
if ('IntersectionObserver' in window && tocTargets.length) {
  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      tocLinks.forEach(link => {
        const active = link.hash === `#${entry.target.id}`;
        link.classList.toggle('border-foreground/50', active);
        link.classList.toggle('text-foreground', active);
        link.classList.toggle('dark:border-foreground/40', active);
        link.classList.toggle('dark:text-foreground/70', active);
        link.classList.toggle('border-transparent', !active);
        link.classList.toggle('text-foreground/65', !active);
        link.classList.toggle('dark:text-foreground/30', !active);
      });
    });
  }, { rootMargin: '-15% 0px -75% 0px' });
  tocTargets.forEach(target => observer.observe(target));
}

const article = document.querySelector('article');
let imagePreview = null;
let priorBodyOverflow = '';
function closeImagePreview() {
  if (!imagePreview) return;
  imagePreview.remove();
  imagePreview = null;
  document.body.style.overflow = priorBodyOverflow;
}
function openImagePreview(sourceImage) {
  if (!article) return;
  closeImagePreview();
  priorBodyOverflow = document.body.style.overflow;
  const dialog = document.createElement('div');
  dialog.setAttribute('aria-label', 'Image preview');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('role', 'dialog');
  dialog.className = 'fixed inset-0 z-50 flex items-center justify-center transition-all duration-200 ease-out';
  dialog.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
  dialog.style.backdropFilter = 'blur(4px)';

  const image = document.createElement('img');
  image.alt = sourceImage.alt;
  image.src = sourceImage.currentSrc || sourceImage.src;
  image.className = 'max-h-[90vh] max-w-[90vw] object-contain transition-all duration-200 ease-out';
  image.style.opacity = '1';
  image.style.transform = 'scale(1)';

  const closeButton = document.createElement('button');
  closeButton.type = 'button';
  closeButton.className = 'absolute top-4 right-4 font-mono text-sm transition-opacity duration-200';
  closeButton.style.opacity = '0.6';
  closeButton.textContent = 'ESC';
  closeButton.addEventListener('click', closeImagePreview);
  dialog.addEventListener('click', event => {
    if (event.target === dialog) closeImagePreview();
  });

  dialog.append(image, closeButton);
  article.append(dialog);
  imagePreview = dialog;
  document.body.style.overflow = 'hidden';
}
article?.querySelectorAll('img:not([data-walkthrough-image])').forEach(image => image.addEventListener('click', () => openImagePreview(image)));

document.querySelectorAll('[data-copy-link-label]').forEach(label => {
  const button = label.closest('button');
  const icon = button?.querySelector('svg');
  let resetCopyLabel;
  button?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      label.textContent = 'Copied link';
      icon?.remove();
    } catch {
      label.textContent = 'Copy failed';
    }

    window.clearTimeout(resetCopyLabel);
    resetCopyLabel = window.setTimeout(() => {
      label.textContent = 'Copy link';
      if (icon && !icon.isConnected) button.insertBefore(icon, label);
    }, 1600);
  });
});

document.querySelectorAll('button').forEach(button => {
  if (button.textContent.trim() !== 'Post') return;
  button.addEventListener('click', () => {
    const title = document.querySelector('h1')?.textContent.trim() ?? '';
    const params = new URLSearchParams({ url: window.location.href, text: title });
    window.open(`https://x.com/intent/tweet?${params}`, '_blank', 'noopener,noreferrer');
  });
});

document.querySelectorAll('button[data-copy-btn]').forEach(button => {
  let resetCopyState;
  const originalIcon = button.innerHTML;
  const status = button.parentElement?.querySelector('[data-copy-status]');
  const resetIcon = () => {
    button.classList.remove('text-green-400');
    button.innerHTML = originalIcon;
  };

  button.addEventListener('click', async () => {
    window.clearTimeout(resetCopyState);
    resetIcon();
    if (status) status.textContent = '';
    button.disabled = true;
    try {
      const code = JSON.parse(button.dataset.copyCode);
      await navigator.clipboard.writeText(code);
      button.classList.add('text-green-400');
      button.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"></path></svg>';
      if (status) status.textContent = 'Code copied.';
      resetCopyState = window.setTimeout(resetIcon, 1500);
    } catch {
      if (status) status.textContent = 'Could not copy code. Select and copy it manually.';
    } finally {
      button.disabled = false;
    }
  });
});
