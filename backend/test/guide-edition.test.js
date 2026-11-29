import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeGuideEditionNudge } from '../../frontend/src/scripts/guide-edition.js';

const jobId = '12345678-1234-1234-1234-123456789012';
const currentVersion = 'guide-v1-text';

function harness(initial, { edition = 'text', apiBase = 'https://guide-api.ngrok-free.dev' } = {}) {
  let snapshot = initial;
  let fail = null;
  const timers = [];
  const calls = [];
  const message = { textContent: '' };
  const link = {
    hidden: true,
    href: '',
    textContent: 'View updated guide',
    removeAttribute(name) { if (name === 'href') this.href = ''; },
  };
  const nudge = {
    hidden: true,
    dataset: {
      apiBase,
      providerId: 'google_sheets',
      guideJobId: jobId,
      guideVersion: currentVersion,
      guideEdition: edition,
    },
    querySelector(selector) {
      if (selector === '[data-guide-edition-message]') return message;
      if (selector === '[data-guide-edition-link]') return link;
      return null;
    },
  };
  const options = {
    location: { origin: 'https://guides.example' },
    timer: (fn, delay) => timers.push({ fn, delay }),
    fetcher: async (url, requestOptions) => {
      calls.push({ url, requestOptions });
      if (fail === true) throw new Error('network failure');
      if (fail) return { ok: false, status: fail };
      return { ok: true, json: async () => snapshot };
    },
  };
  return {
    nudge, message, link, timers, calls, options,
    setSnapshot(value) { snapshot = value; },
    setFail(value) { fail = value; },
  };
}

const publicStatus = ({
  job_id = jobId,
  version = currentVersion,
  edition = 'text',
  screenshotStatus = 'pending',
  url = 'https://guides.example/auth/google-sheets',
  status = 'available',
} = {}) => ({
  status,
  provider: { id: 'google_sheets' },
  guide: { job_id, version, edition, url },
  screenshotStatus,
});

test('a text edition shows the approved waiting nudge from live provider status', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);

  assert.equal(h.nudge.hidden, false);
  assert.equal(h.message.textContent, 'We’re working on a version with screenshots. This guide will update here when it’s ready. :)');
  assert.equal(h.link.hidden, true);
  assert.equal(h.calls[0].url, 'https://guide-api.ngrok-free.dev/v1/providers/google_sheets/guide');
  assert.equal(h.calls[0].requestOptions.cache, 'no-store');
  assert.equal(h.calls[0].requestOptions.headers['ngrok-skip-browser-warning'], '1');
  assert.equal(h.timers[0].delay, 5000);
});

test('a live screenshot edition for the same job gets a View updated guide link', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);
  h.setSnapshot(publicStatus({ edition: 'screenshots', version: 'guide-v1-screenshots', screenshotStatus: 'complete' }));
  await h.timers.shift().fn();

  assert.equal(h.nudge.hidden, false);
  assert.equal(h.link.hidden, false);
  assert.equal(h.link.textContent, 'View updated guide');
  assert.equal(h.link.href, 'https://guides.example/auth/google-sheets');
  assert.equal(h.timers.length, 0);
});

test('terminal no-screenshot status hides the nudge and stops polling', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);
  h.setSnapshot(publicStatus({ screenshotStatus: 'unavailable' }));
  await h.timers.shift().fn();
  assert.equal(h.nudge.hidden, true);
  assert.equal(h.timers.length, 0);
});

test('a different published job clears a stale edition nudge', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);
  assert.equal(h.nudge.hidden, false);
  h.setSnapshot(publicStatus({ job_id: '87654321-4321-4321-4321-210987654321', version: 'guide-v2-text', edition: 'text' }));
  await h.timers.shift().fn();
  assert.equal(h.nudge.hidden, true);
  assert.equal(h.timers.length, 0);
});

test('a transient status failure keeps the last known waiting UI visible', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);
  h.setFail(true);
  await h.timers.shift().fn();
  assert.equal(h.nudge.hidden, false);
  assert.equal(h.message.textContent, 'We’re working on a version with screenshots. This guide will update here when it’s ready. :)');
  assert.equal(h.timers.at(-1).delay, 10000);
});

test('an unknown provider response keeps the last known waiting UI visible', async () => {
  const h = harness(publicStatus());
  await initializeGuideEditionNudge(h.nudge, h.options);
  h.setFail(404);
  await h.timers.shift().fn();
  assert.equal(h.nudge.hidden, false);
  assert.equal(h.timers.at(-1).delay, 10000);
});

test('screenshot editions do not poll for another screenshot edition', async () => {
  const h = harness(publicStatus(), { edition: 'screenshots' });
  await initializeGuideEditionNudge(h.nudge, h.options);
  assert.equal(h.calls.length, 0);
  assert.equal(h.nudge.hidden, true);
});
