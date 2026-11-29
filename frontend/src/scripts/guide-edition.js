const pollInterval = 5000;
const retryInterval = 10000;

/** Show edition updates only when the public provider status confirms them. */
export function initializeGuideEditionNudge(nudge, {
  fetcher = fetch,
  location = window.location,
  timer = setTimeout,
} = {}) {
  if (!nudge || nudge.dataset.guideEdition !== 'text') return;

  const providerId = nudge.dataset.providerId;
  const jobId = nudge.dataset.guideJobId;
  const version = nudge.dataset.guideVersion;
  const apiBase = nudge.dataset.apiBase?.replace(/\/$/, '');
  const message = nudge.querySelector('[data-guide-edition-message]');
  const link = nudge.querySelector('[data-guide-edition-link]');
  if (!providerId || !jobId || !version || !apiBase || !message || !link) return;

  let checking = false;
  let stopped = false;

  const hide = () => {
    nudge.hidden = true;
    link.hidden = true;
    link.removeAttribute?.('href');
  };
  const showWaiting = () => {
    link.hidden = true;
    link.removeAttribute?.('href');
    message.textContent = 'We’re working on a version with screenshots. This guide will update here when it’s ready. :)';
    nudge.hidden = false;
  };
  const showUpdatedGuide = url => {
    let parsed;
    try { parsed = new URL(url, location.origin); } catch { return false; }
    if (!['https:', 'http:'].includes(parsed.protocol)) return false;
    message.textContent = 'The screenshot edition is ready.';
    link.href = parsed.href;
    link.hidden = false;
    nudge.hidden = false;
    return true;
  };
  const schedule = delay => {
    if (!stopped) timer(() => checkStatus(), delay);
  };

  const checkStatus = async () => {
    if (checking || stopped) return;
    checking = true;
    try {
      const requestUrl = `${apiBase}/v1/providers/${encodeURIComponent(providerId)}/guide`;
      const parsedRequestUrl = new URL(requestUrl, location.origin);
      const headers = {};
      if (/(^|\.)ngrok-free\.(dev|app)$/i.test(parsedRequestUrl.hostname)) {
        headers['ngrok-skip-browser-warning'] = '1';
      }
      const signal = globalThis.AbortSignal?.timeout
        ? globalThis.AbortSignal.timeout(15000)
        : undefined;
      const response = await fetcher(requestUrl, {
        cache: 'no-store',
        headers,
        ...(signal ? { signal } : {}),
      });
      if (!response.ok) throw new Error('Guide status unavailable');
      const data = await response.json();

      // Non-available responses and malformed snapshots can be transient while a
      // new edition is being published. Keep any existing waiting UI in place.
      if (data?.provider?.id !== providerId) {
        schedule(retryInterval);
        return;
      }
      if (data.screenshotStatus === 'unavailable') {
        hide();
        stopped = true;
        return;
      }
      if (data.status !== 'available' || !data.guide) {
        schedule(retryInterval);
        return;
      }

      const guide = data.guide;
      if (!['pending', 'complete'].includes(data.screenshotStatus) ||
          typeof guide.version !== 'string' || !guide.version ||
          typeof guide.job_id !== 'string' ||
          !['text', 'screenshots'].includes(guide.edition)) {
        schedule(retryInterval);
        return;
      }

      // A later job is unrelated to the edition shown on this page. Do not link
      // across jobs or keep an old edition's pending message visible.
      if (guide.job_id !== jobId) {
        hide();
        stopped = true;
        return;
      }

      if (guide.edition === 'text' && guide.version !== version) {
        hide();
        stopped = true;
        return;
      }

      if (guide.edition === 'screenshots' && guide.version !== version &&
          data.screenshotStatus === 'complete') {
        if (showUpdatedGuide(guide.url)) {
          stopped = true;
          return;
        }
        schedule(retryInterval);
        return;
      }

      if (data.screenshotStatus === 'pending') showWaiting();
      else if (guide.edition === 'text' && guide.version === version) showWaiting();
      else hide();
      schedule(data.screenshotStatus === 'pending' ? pollInterval : retryInterval);
    } catch {
      // Keep the last known UI during network errors, CORS failures, and 404s.
      schedule(retryInterval);
    } finally {
      checking = false;
    }
  };

  return checkStatus();
}
