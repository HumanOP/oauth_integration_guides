import { searchToolkits } from './toolkit-search.js';

const form = document.querySelector('[data-auth-guide-form]');
const toolkitResults = form?.querySelector('[data-toolkit-results]');
let toolkitCatalog = [];
let catalogStatus = 'loading';
const catalogReady = fetch('/data/toolkits.json')
  .then(response => { if (!response.ok) throw new Error('Catalog unavailable'); return response.json(); })
  .then(data => {
    if (data.version !== 1 || !data.updatedAt || !Array.isArray(data.toolkits) || data.toolkits.length === 0) throw new Error('Catalog not populated');
    toolkitCatalog = data.toolkits;
    catalogStatus = 'ready';
    renderToolkitResults();
  })
  .catch(() => { catalogStatus = 'unavailable'; });
const providerInput = form?.querySelector('[data-application-name]');
const getGuideButtons = form ? [...form.querySelectorAll('[data-generate-guide]')] : [];
const suggestions = form ? [...form.querySelectorAll('[data-suggestion]')] : [];
const logoList = form?.querySelector('.auth-guide-input__suggestion-logo-list');
const logoChoices = logoList ? [...logoList.querySelectorAll('[data-suggestion]')] : [];
const guideList = document.querySelector('[data-guide-list]');
const guideRows = guideList ? [...guideList.querySelectorAll('[data-guide-row]')] : [];
const noResults = guideList?.querySelector('[data-no-guide-results]');
const categoryButtons = [...document.querySelectorAll('[data-guide-category]')];
const resultCounts = [...document.querySelectorAll('[data-guide-count]')];
const resetButtons = [...document.querySelectorAll('[data-reset-guide-filter]')];
const mobileResetContainer = document.querySelector('[data-mobile-reset-container]');
const compactViewport = window.matchMedia('(width < 48rem)');
let activeCategory = 'Popular';
let activeSearchRows = null;
const ignoredHostParts = new Set([
  'www', 'docs', 'doc', 'developer', 'developers', 'api', 'help', 'support',
  'app', 'com', 'org', 'net', 'io', 'co', 'dev', 'ai', 'us',
]);

document.querySelectorAll('[data-app-logo]').forEach(image => {
  const showFallback = () => {
    image.hidden = true;
    const fallback = image.parentElement?.querySelector('[data-app-logo-fallback]');
    if (fallback) fallback.hidden = false;
  };
  image.addEventListener('error', showFallback, { once: true });
  if (image.complete && image.naturalWidth === 0) showFallback();
});

function fitLogoChoices() {
  if (!logoList || logoChoices.length === 0) return;

  // Start with the complete row, then hide trailing choices until it fits.
  logoChoices.forEach(button => { button.hidden = false; });
  logoList.classList.add('is-overflowing');
  if (logoList.scrollWidth <= logoList.clientWidth) {
    logoList.classList.remove('is-overflowing');
    return;
  }
  let lastVisible = logoChoices.length - 1;
  while (lastVisible >= 0 && logoList.scrollWidth > logoList.clientWidth) {
    logoChoices[lastVisible].hidden = true;
    lastVisible -= 1;
  }
}

if (logoList) {
  if ('ResizeObserver' in window) {
    new ResizeObserver(fitLogoChoices).observe(logoList);
  } else {
    window.addEventListener('resize', fitLogoChoices);
  }
  requestAnimationFrame(fitLogoChoices);
}

function searchTerms(value) {
  const input = value.trim();
  const isUrl = /^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#].*)?$/i.test(input);
  if (!isUrl) return [input];

  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(input) ? input : 'https://' + input);
    const parts = url.hostname.toLowerCase().split('.').filter(part => part && !ignoredHostParts.has(part));
    return parts.length ? parts : [input];
  } catch {
    return [input];
  }
}

function titleMatches(title, term) {
  const escaped = term.replace(/[.*+?^$()|[\]\\{}]/g, '\\$&');
  // Treat the query as a word prefix so partial input like "micro" finds "Microsoft".
  return new RegExp('(^|[^\\p{L}\\p{N}])' + escaped, 'iu').test(title);
}

function matchingRows(value) {
  const aliases = new Map([
    ['meta', 'facebook'],
    ['x', 'twitter'],
  ]);
  const terms = searchTerms(value).map(term => aliases.get(term.toLowerCase()) || term);
  const resultSets = terms
    .map(term => guideRows.filter(row => titleMatches(`${row.dataset.guideTitle || ''} ${row.dataset.guideProvider || ''}`, term)))
    .filter(rows => rows.length > 0)
    .sort((a, b) => a.length - b.length);
  return resultSets[0] || [];
}

function renderGuideDirectory() {
  const visibleRows = guideRows.filter(row => {
    if (activeSearchRows) return activeSearchRows.has(row);
    if (activeCategory === 'All apps') return true;
    try {
      return JSON.parse(row.dataset.guideCategories || '[]').includes(activeCategory);
    } catch {
      return false;
    }
  });
  const visible = new Set(visibleRows);
  guideRows.forEach(row => { row.hidden = !visible.has(row); });
  if (noResults) noResults.hidden = visibleRows.length > 0;
  resultCounts.forEach(count => { count.textContent = String(visibleRows.length); });
  updateGuideResetVisibility();
}

function updateGuideResetVisibility() {
  const isFiltered = guideRows.some(row => row.hidden);
  resetButtons.forEach(button => { button.hidden = !isFiltered; });
  if (mobileResetContainer) mobileResetContainer.hidden = !isFiltered;
}

function updateResponsivePlaceholder() {
  if (!providerInput) return;
  providerInput.placeholder = compactViewport.matches
    ? providerInput.dataset.placeholderCompact
    : providerInput.dataset.placeholderWide;
}

function openToolkit(toolkit) {
  const normalized = value => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  let guide = guideRows.find(row => {
    try { return JSON.parse(row.dataset.guideSlugs || '[]').some(slug => normalized(slug) === normalized(toolkit.id)); }
    catch { return false; }
  });
  if (!guide) {
    const exactNames = guideRows.filter(row => normalized(row.dataset.guideProvider || '') === normalized(toolkit.name));
    if (exactNames.length === 1) guide = exactNames[0];
  }
  if (guide) {
    const targets = JSON.parse(guide.dataset.guideTargets || '[]');
    const matchingTarget = targets.find(target => normalized(target.href.split('/').filter(Boolean).pop() || '') === normalized(toolkit.id));
    if (matchingTarget) { window.location.href = matchingTarget.href; return; }
    activeCategory = 'All apps';
    activeSearchRows = new Set([guide]);
    categoryButtons.forEach(button => {
      const selected = button.dataset.guideCategory === activeCategory;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    renderGuideDirectory();
    guide.querySelector('.auth-app-card__link')?.focus();
    return;
  }
  const requestUrl = new URL('/auth/request-guide', window.location.origin);
  requestUrl.searchParams.set('provider', toolkit.name);
  requestUrl.searchParams.set('providerId', toolkit.id);
  window.location.href = requestUrl.toString();
}

function renderToolkitResults() {
  if (!toolkitResults) return;
  const matches = searchToolkits(toolkitCatalog, providerInput?.value || '');
  toolkitResults.replaceChildren();
  toolkitResults.hidden = matches.length === 0;
  for (const toolkit of matches) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'auth-guide-input__catalog-result';
    const name = document.createElement('span');
    name.textContent = toolkit.name;
    const id = document.createElement('span');
    id.className = 'auth-guide-input__catalog-id';
    id.textContent = toolkit.id;
    button.append(name, id);
    button.addEventListener('click', () => openToolkit(toolkit));
    toolkitResults.append(button);
  }
}

function updateInputState() {
  const value = providerInput?.value.trim() || '';
  form?.classList.toggle('has-provider-value', Boolean(value));
  getGuideButtons.forEach(button => { button.disabled = !value; });

  suggestions.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.suggestion.toLowerCase() === value.toLowerCase()));
  });

  activeSearchRows = null;
  renderGuideDirectory();
  renderToolkitResults();
}

async function handleGuideSearch() {
  const value = providerInput?.value.trim();
  if (!value) return;

  const matches = matchingRows(value);
  if (matches.length === 1) {
    const row = matches[0];
    let targets = [];
    try { targets = JSON.parse(row.dataset.guideTargets || '[]'); } catch { targets = []; }
    const normalizedQuery = value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const exactTarget = targets.find(target => {
      const normalizedTitle = target.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      return normalizedTitle === normalizedQuery;
    });
    if (exactTarget) { window.location.href = exactTarget.href; return; }
    if (targets.length === 1) { window.location.href = targets[0].href; return; }
    activeCategory = 'All apps';
    activeSearchRows = new Set([row]);
    categoryButtons.forEach(button => {
      const selected = button.dataset.guideCategory === activeCategory;
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    renderGuideDirectory();
    row.querySelector('.auth-app-card__link')?.focus();
    return;
  }

  if (matches.length === 0) {
    await catalogReady;
    if (providerInput?.value.trim() !== value) return;
    const toolkitMatches = searchToolkits(toolkitCatalog, value);
    if (toolkitMatches.length === 1) { openToolkit(toolkitMatches[0]); return; }
    if (toolkitMatches.length > 1) { renderToolkitResults(); toolkitResults?.querySelector('button')?.focus(); return; }
    activeSearchRows = new Set();
    renderGuideDirectory();
    if (noResults) {
      noResults.textContent = catalogStatus === 'ready'
        ? 'No matching provider app is available in Composio.'
        : 'Provider search is temporarily unavailable. Please try again later.';
      noResults.hidden = false;
    }
    return;
  }

  activeCategory = 'All apps';
  activeSearchRows = new Set(matches);
  categoryButtons.forEach(button => {
    const selected = button.dataset.guideCategory === activeCategory;
    button.classList.toggle('is-active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  renderGuideDirectory();
}

categoryButtons.forEach(button => {
  button.addEventListener('click', () => {
    activeCategory = button.dataset.guideCategory || 'All apps';
    activeSearchRows = null;
    if (providerInput) providerInput.value = '';
    form?.classList.remove('has-provider-value');
    getGuideButtons.forEach(action => { action.disabled = true; });
    suggestions.forEach(suggestion => suggestion.setAttribute('aria-pressed', 'false'));
    categoryButtons.forEach(categoryButton => {
      const selected = categoryButton === button;
      categoryButton.classList.toggle('is-active', selected);
      categoryButton.setAttribute('aria-pressed', String(selected));
    });
    renderGuideDirectory();
    renderToolkitResults();
  });
});

providerInput?.addEventListener('input', updateInputState);
updateResponsivePlaceholder();
compactViewport.addEventListener('change', () => {
  updateResponsivePlaceholder();
  fitLogoChoices();
});
providerInput?.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    handleGuideSearch();
  }
});
getGuideButtons.forEach(button => button.addEventListener('click', handleGuideSearch));

resetButtons.forEach(button => {
  button.addEventListener('click', () => {
    if (providerInput) providerInput.value = '';
    updateInputState();
    providerInput?.focus();
  });
});

suggestions.forEach(button => {
  button.addEventListener('click', () => {
    if (!providerInput) return;
    providerInput.value = button.dataset.suggestion;
    updateInputState();
    providerInput.focus();
  });
});
