const states = {
  queued: 'Your request is in the queue.',
  researching: 'We’re checking the provider’s requirements and setup options.',
  generating: 'We’re researching the setup and writing the guide.',
  reviewing: 'We’re preparing and checking the guide.',
  cleanup_pending: 'Your guide request is in progress. This page will update automatically.',
  publishing: 'The guide passed its checks. We’re finishing publication.',
  awaiting_merge: 'The guide passed its checks. We’re finishing publication.',
  published: 'The guide is published.',
  failed: 'We couldn’t finish this guide right now. Please try again later.',
};

const jobIdPattern = /^[0-9a-f-]{36}$/i;

export function initializeGuideRequest(section, { fetcher = fetch, location = window.location, history = window.history, storage = globalThis.sessionStorage, logger = console, timer = setTimeout } = {}) {
  if (!section) return;
  const description = section.querySelector('[data-request-description]');
  const pageTitle = section.ownerDocument.querySelector('[data-request-page-title]');
  const label = pageTitle?.querySelector('[data-request-provider]');
  const status = section.querySelector('[data-request-status]');
  const progress = section.querySelector('[data-request-progress]');
  const progressItems = progress ? [...progress.querySelectorAll('[data-request-phase]')] : [];
  const button = section.querySelector('[data-request-guide]');
  const guideLink = section.querySelector('[data-published-guide]');
  const params = new URLSearchParams(location.search);
  const id = params.get('providerId');
  let checking = false;
  let submitting = false;
  let lookupGeneration = 0;
  let checkOnly = false;
  let selected = null;
  let pollWarningLogged = false;
  const apiBase = section.dataset.apiBase?.replace(/\/$/, '') || '';
  const showStatus = message => { status.textContent = message; status.hidden = !message; };

  const updateQueryParam = (key, value) => {
    const url = new URL(location.href);
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
    history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  };

  const updateProgress = job => {
    if (!progress || !job || job.state === 'failed') {
      if (progress) progress.hidden = true;
      return;
    }
    progress.hidden = false;
    const screenshotPhase = progressItems.find(item => item.dataset.requestPhase === 'screenshots');
    if (screenshotPhase) screenshotPhase.hidden = job.lane === 'hot';
    const message = String(job.progressMessage || '').toLowerCase();
    let current = 0;
    if (job.state === 'researching' || job.state === 'generating' || job.state === 'cleanup_pending') current = 1;
    if (job.state === 'reviewing') current = /check|validat/.test(message) ? 3 : 2;
    if (job.lane === 'hot' && current === 2) current = 3;
    if (job.state === 'publishing' || job.state === 'awaiting_merge') current = 4;
    if (job.state === 'published') current = progressItems.length - 1;
    progressItems.forEach((item, index) => {
      const phaseState = job.state === 'published' || index < current
        ? 'complete'
        : index === current ? 'current' : 'upcoming';
      item.dataset.state = phaseState;
      if (phaseState === 'current') item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
    if (job.state === 'published') progressItems.forEach(item => { item.dataset.state = 'complete'; });
  };

  const api = async (path, options = {}) => {
    if (!apiBase) throw new Error('not configured');
    let response;
    const requestUrl = `${apiBase}${path}`;
    const apiUrl = new URL(requestUrl, location.origin);
    const apiOrigin = apiUrl.origin;
    let fetchInvoked = false;
    try {
      const headers = { ...options.headers };
      if (/(^|\.)ngrok-free\.(dev|app)$/i.test(apiUrl.hostname)) {
        headers['ngrok-skip-browser-warning'] = '1';
      }
      const requestOptions = {
        ...options,
        headers,
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      };
      fetchInvoked = true;
      response = await fetcher(requestUrl, requestOptions);
    }
    catch (cause) {
      const error = new Error('The guide service could not be reached.');
      error.code = cause?.name === 'TimeoutError' ? 'REQUEST_TIMEOUT' : 'NETWORK_OR_CORS';
      error.apiOrigin = apiOrigin;
      error.fetchInvoked = fetchInvoked;
      throw error;
    }
    let data;
    try { data = await response.json(); }
    catch {
      const error = new Error('The guide service returned an unreadable response.');
      error.code = 'INVALID_RESPONSE';
      error.status = response.status;
      error.apiOrigin = apiOrigin;
      error.fetchInvoked = true;
      throw error;
    }
    if (!response.ok && !(response.status === 409 && data.status === 'failed')) {
      const error = new Error(data.error || 'The request failed.');
      error.data = data;
      error.status = response.status;
      error.code = `HTTP_${response.status}`;
      error.retryAfter = Number(response.headers?.get?.('retry-after')) || Number(data.retryAfter) || 0;
      error.apiOrigin = apiOrigin;
      error.fetchInvoked = true;
      throw error;
    }
    return data;
  };

  const showGuide = url => {
    let parsed;
    try { parsed = new URL(url, location.origin); } catch { return false; }
    if (!['https:', 'http:'].includes(parsed.protocol)) return false;
    guideLink.href = parsed.href;
    location.href = parsed.href;
    guideLink.hidden = false;
    button.hidden = true;
    if (progress) progress.hidden = true;
    description.textContent = 'A guide is available.';
    showStatus('');
    return true;
  };

  const checkStatus = async () => {
    if (checking || submitting) return;
    checking = true;
    const generation = ++lookupGeneration;
    button.disabled = true;
    button.hidden = true;
    try {
      const data = await api(`/v1/providers/${encodeURIComponent(id)}/guide`);
      if (data.provider?.id !== id) throw new Error('Provider mismatch');
      pollWarningLogged = false;
      checkOnly = false;
      guideLink.hidden = true;
      if (data.status === 'available') {
        if (!showGuide(data.guide?.url)) throw new Error('Invalid guide URL');
        return;
      }
      if (data.status === 'not_requested') {
        storage?.removeItem(`guide-request-job:${id}`);
        if (progress) progress.hidden = true;
        description.textContent = `${selected.name} is available in Composio, but its guide hasn’t been published yet. You can request it below.`;
        button.textContent = 'Request this guide';
        button.hidden = false;
        button.disabled = false;
        showStatus('');
        return;
      }
      if (!data.job || !jobIdPattern.test(data.job.id)) throw new Error('Invalid guide status');
      updateProgress(data.job);
      if (data.status === 'failed') {
        storage?.removeItem(`guide-request-job:${id}`);
        description.textContent = 'We couldn’t finish this guide. You can request another attempt.';
        if (data.retryAllowed === false) {
          description.textContent = 'We couldn’t finish this guide right now.';
          showStatus('Another attempt is temporarily unavailable. Please check again later.');
          button.textContent = 'Check again';
          checkOnly = true;
        } else {
          showStatus('');
          button.textContent = 'Request this guide again';
        }
        button.hidden = false;
        button.disabled = false;
        return;
      }
      if (data.status !== 'in_progress') throw new Error('Invalid guide status');
      storage?.setItem(`guide-request-job:${id}`, data.job.id);
      description.textContent = data.job.state === 'queued'
        ? `The ${selected.name} guide has been requested.`
        : `We’re preparing the ${selected.name} guide.`;
      showStatus(data.job.progressMessage || states[data.job.state] || 'Your guide request is in progress.');
      timer(() => { if (generation === lookupGeneration) void checkStatus(); }, 5000);
    } catch (error) {
      if (!pollWarningLogged) {
        logger.warn?.('[guide-request] Status polling is temporarily unavailable', {
          code: error?.code || 'INVALID_RESPONSE', status: error?.status,
          apiOrigin: error?.apiOrigin, fetchInvoked: error?.fetchInvoked,
        });
        pollWarningLogged = true;
      }
      if (progress) progress.hidden = true;
      description.textContent = 'We can’t check this guide’s status right now.';
      showStatus('');
      checkOnly = true;
      button.textContent = 'Check again';
      button.hidden = false;
      button.disabled = false;
      timer(() => { if (generation === lookupGeneration) void checkStatus(); }, 10000);
    } finally {
      checking = false;
    }
  };

  const ready = async () => {
    if (!id || !/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(id)) {
      description.textContent = 'Choose a provider from guide search before requesting a guide.';
      button.hidden = true;
      return;
    }
    try {
      const response = await fetcher('/data/toolkits.json');
      if (!response.ok) throw new Error('catalog unavailable');
      const catalog = await response.json();
      selected = catalog.toolkits?.find(item => item.id === id);
      if (!selected || typeof selected.name !== 'string') throw new Error('provider missing');
      if (label) label.textContent = selected.name;
      if (pageTitle) {
        const title = `Guide for ${selected.name}`;
        pageTitle.dataset.pageTitle = title;
        section.ownerDocument.title = `${title} | Composio`;
      }
    } catch {
      description.textContent = 'We could not confirm this provider. Please return to guide search and try again.';
      button.hidden = true;
      return;
    }
    updateQueryParam('fresh', null);
    updateQueryParam('job', null);
    if (!apiBase) {
      description.textContent = 'We can’t check this guide’s status right now.';
      button.hidden = true;
      return;
    }
    await checkStatus();
  };

  button.addEventListener('click', async () => {
    if (!selected || button.disabled || submitting || checking) return;
    if (checkOnly) { await checkStatus(); return; }
    // Invalidate scheduled lookups before creating or joining a request.
    lookupGeneration++;
    submitting = true;
    button.disabled = true;
    showStatus('Sending your request…');
    try {
      const result = await api('/v1/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: id }),
      });
      if (result.status === 'available' && showGuide(result.guide.url)) return;
      if (result.status !== 'requested' || !jobIdPattern.test(result.job?.id)) throw new Error('Invalid request response');
      submitting = false;
      await checkStatus();
    } catch (error) {
      showStatus(error.status === 429
        ? `You’ve requested this guide several times. Please wait${error.retryAfter ? ` about ${error.retryAfter} seconds` : ''} before trying again.`
        : 'We couldn’t submit your request. Please try again later.');
      button.disabled = false;
    } finally {
      submitting = false;
    }
  });
  return ready();
}
