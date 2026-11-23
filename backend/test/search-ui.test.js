import test from 'node:test';
import assert from 'node:assert/strict';

async function runSearch(catalog, inputValue) {
  const listeners = new Map();
  const input = { value: inputValue, dataset: {}, addEventListener(name, fn) { listeners.set(name, fn); }, focus() {} };
  const submit = { disabled: false, addEventListener(name, fn) { if (name === 'click') listeners.set('submit', fn); } };
  const results = { hidden: true, replaceChildren() {}, append() {}, querySelector() { return null; } };
  const message = { hidden: true, textContent: '' };
  const row = {
    hidden: false,
    dataset: {
      guideTitle: 'How to connect Canva to Composio',
      guideProvider: 'Canva',
      guideSlugs: JSON.stringify(['canva']),
      guideTargets: JSON.stringify([{ title: 'How to connect Canva to Composio', href: '/auth/canva' }]),
    },
  };
  const list = { querySelectorAll() { return [row]; }, querySelector() { return message; } };
  const form = { classList: { toggle() {} }, querySelector(selector) { return selector === '[data-toolkit-results]' ? results : selector === '[data-application-name]' ? input : null; }, querySelectorAll(selector) { return selector === '[data-generate-guide]' ? [submit] : []; } };
  globalThis.document = { querySelector(selector) { return selector === '[data-auth-guide-form]' ? form : selector === '[data-guide-list]' ? list : null; }, querySelectorAll() { return []; }, createElement() { return { className: '', textContent: '', append() {}, addEventListener() {}, set type(value) {} }; } };
  globalThis.window = { location: { origin: 'https://example.com', href: 'https://example.com/auth' }, matchMedia() { return { matches: false, addEventListener() {} }; } };
  globalThis.fetch = async () => ({ ok: true, async json() { return catalog; } });
  await import(`../../frontend/src/scripts/auth-input.js?test=${Math.random()}`);
  await listeners.get('submit')();
  return { message, row, location: window.location.href };
}

test('search shows unresolved and unavailable states without navigating to a request', async () => {
  const catalog = { version: 1, updatedAt: '2026-11-14T00:00:00Z', toolkits: [{ id: 'discord', slug: 'discord', name: 'Discord', domains: ['discord.com'] }] };
  const missing = await runSearch(catalog, 'unknown-provider');
  assert.equal(missing.message.hidden, false); assert.match(missing.message.textContent, /No matching provider/); assert.equal(missing.row.hidden, true); assert.equal(missing.location, 'https://example.com/auth');
  const unavailable = await runSearch({version:1, updatedAt:null, toolkits:[]}, 'dis');
  assert.equal(unavailable.message.hidden, false); assert.match(unavailable.message.textContent, /temporarily unavailable/); assert.equal(unavailable.location, 'https://example.com/auth');
  const discord = await runSearch(catalog, 'dis');
  assert.match(discord.location, /\/auth\/request-guide\?provider=Discord&providerId=discord$/);
  const existing = await runSearch(catalog, 'canva');
  assert.equal(existing.location, '/auth/canva');
});
