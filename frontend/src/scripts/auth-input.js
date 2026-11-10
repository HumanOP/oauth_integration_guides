const form = document.querySelector('[data-auth-guide-form]');
const providerInput = form?.querySelector('[data-application-name]');
const getGuideButtons = form ? [...form.querySelectorAll('[data-generate-guide]')] : [];
const suggestions = form ? [...form.querySelectorAll('[data-suggestion]')] : [];
const logoList = form?.querySelector('.auth-guide-input__suggestion-logo-list');
const logoChoices = logoList ? [...logoList.querySelectorAll('[data-suggestion]')] : [];
const guideList = document.querySelector('[data-guide-list]');
const guideRows = guideList ? [...guideList.querySelectorAll('[data-guide-row]')] : [];
const noResults = guideList?.querySelector('[data-no-guide-results]');
const resultCounts = [...document.querySelectorAll('[data-guide-count]')];
const resetButtons = [...document.querySelectorAll('[data-reset-guide-filter]')];
const compactViewport = window.matchMedia('(max-width: 40rem)');
const ignoredHostParts = new Set([
  'www', 'docs', 'doc', 'developer', 'developers', 'api', 'help', 'support',
  'app', 'com', 'org', 'net', 'io', 'co', 'dev', 'ai', 'us',
]);

function fitLogoChoices() {
  if (!logoList || logoChoices.length === 0) return;

  // Start with the complete row, then hide trailing choices until it fits.
  logoChoices.forEach(button => { button.hidden = false; });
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
    .map(term => guideRows.filter(row => titleMatches(row.textContent || '', term)))
    .filter(rows => rows.length > 0)
    .sort((a, b) => a.length - b.length);
  return resultSets[0] || [];
}

function showAllGuides() {
  guideRows.forEach(row => { row.hidden = false; });
  if (noResults) noResults.hidden = true;
  resultCounts.forEach(count => { count.textContent = String(guideRows.length); });
}

function updateResponsivePlaceholder() {
  if (!providerInput) return;
  providerInput.placeholder = compactViewport.matches
    ? providerInput.dataset.placeholderCompact
    : providerInput.dataset.placeholderWide;
}

function updateInputState() {
  const value = providerInput?.value.trim() || '';
  form?.classList.toggle('has-provider-value', Boolean(value));
  getGuideButtons.forEach(button => { button.disabled = !value; });

  suggestions.forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.suggestion.toLowerCase() === value.toLowerCase()));
  });

  showAllGuides();
}

function handleGuideSearch() {
  const value = providerInput?.value.trim();
  if (!value) return;

  const matches = matchingRows(value);
  if (matches.length === 1) {
    window.location.href = matches[0].getAttribute('href');
    return;
  }

  const matchedRows = new Set(matches);
  guideRows.forEach(row => { row.hidden = !matchedRows.has(row); });
  if (noResults) noResults.hidden = matches.length > 0;
  resultCounts.forEach(count => { count.textContent = String(matches.length); });
  guideList?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

providerInput?.addEventListener('input', updateInputState);
updateResponsivePlaceholder();
compactViewport.addEventListener('change', updateResponsivePlaceholder);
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
