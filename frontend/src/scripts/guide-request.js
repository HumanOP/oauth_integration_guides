const states = {
  queued: 'Your request is in the queue.',
  researching: 'We’re checking the provider’s requirements and setup options.',
  generating: 'We’re researching the setup and writing the guide.',
  reviewing: 'We’re preparing and checking the guide.',
  cleanup_pending: 'We’re closing the browser session safely before another guide job can start.',
  publishing: 'The guide passed its checks. We’re finishing publication.',
  awaiting_merge: 'The guide passed its checks. We’re finishing publication.',
  published: 'The guide is published.',
  failed: 'We couldn’t finish this guide right now. Please try again later.',
};

const jobIdPattern = /^[0-9a-f-]{36}$/i;

export function initializeGuideRequest(section, { fetcher = fetch, location = window.location, history = window.history, storage = globalThis.sessionStorage, logger = console, timer = setTimeout } = {}) {
  if (!section) return;
  const description = section.querySelector('[data-request-description]');
  const label = section.querySelector('[data-request-provider]');
  const status = section.querySelector('[data-request-status]');
  const progress = section.querySelector('[data-request-progress]');
  const progressItems = progress ? [...progress.querySelectorAll('[data-request-phase]')] : [];
  const button = section.querySelector('[data-request-guide]');
  const guideLink = section.querySelector('[data-published-guide]');
  const params = new URLSearchParams(location.search);
  const id = params.get('providerId');
  const freshSearch = params.get('fresh') === '1';
  let jobId = params.get('job') || (!freshSearch ? storage?.getItem(`guide-request-job:${id}`) : null);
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
    if (job.state === 'cleanup_pending') {
      progress.hidden = true;
      return;
    }
    const message = String(job.progressMessage || '').toLowerCase();
    let current = 0;
    if (job.state === 'researching' || job.state === 'generating') current = 1;
    if (job.state === 'reviewing') current = /check|validat/.test(message) ? 3 : 2;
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
    guideLink.hidden = false;
    button.hidden = true;
    if (progress) progress.hidden = true;
    description.textContent = 'A guide is available.';
    showStatus('');
    return true;
  };

  const showMissingRequest = () => {
    jobId = null;
    storage?.removeItem(`guide-request-job:${id}`);
    updateQueryParam('job', null);
    if (progress) progress.hidden = true;
    description.textContent = `We couldn’t find the earlier ${selected?.name || 'guide'} request. You can submit a new request below.`;
    button.textContent = 'Request this guide';
    button.disabled = false;
    button.hidden = false;
    showStatus('If work is already underway, the service will reconnect you to it.');
  };

  const poll = async job => {
    try {
      const data = await api(`/v1/jobs/${encodeURIComponent(job)}`);
      if (data.provider?.id !== id) {
        const error = new Error('The status belongs to a different provider.');
        error.code = 'PROVIDER_MISMATCH';
        throw error;
      }
      pollWarningLogged = false;
      updateProgress(data);
      if (data.state === 'published') {
        const resolved = await api('/v1/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: id }),
        });
        if (resolved.status === 'available' && showGuide(resolved.guide.url)) return;
        description.textContent = 'Your guide is published. Return to guide search to open it.';
        showStatus(data.progressMessage || states.published);
        return;
      }
      if (data.state === 'failed') {
        description.textContent = `We couldn’t finish the ${selected?.name || 'requested'} guide right now.`;
        button.textContent = 'Request this guide again';
        button.disabled = false;
        button.hidden = false;
        showStatus(data.progressMessage || states.failed);
        return;
      }
      button.hidden = true;
      description.textContent = `Your ${selected?.name || 'guide'} request is in progress.`;
      showStatus(data.progressMessage || states[data.state] || 'We’re checking your request.');
      timer(() => poll(job), 5000);
    } catch (error) {
      if (!pollWarningLogged) {
        logger.warn?.('[guide-request] Status polling is temporarily unavailable', {
          code: error?.code || error?.name || 'UNKNOWN',
          status: error?.status,
          apiOrigin: error?.apiOrigin || new URL(apiBase, location.origin).origin,
          fetchInvoked: error?.fetchInvoked ?? false,
          job,
        });
        pollWarningLogged = true;
      }
      if (error.status === 404 || error.code === 'PROVIDER_MISMATCH') {
        showMissingRequest();
        return;
      }
      if (progress) progress.hidden = true;
      button.hidden = true;
      description.textContent = `Your ${selected?.name || 'guide'} request was received, but we can’t refresh its progress right now.`;
      showStatus('We’ll keep checking automatically. You don’t need to submit the request again.');
      timer(() => poll(job), 10000);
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
      label.textContent = selected.name;
    } catch {
      description.textContent = 'We could not confirm this provider. Please return to guide search and try again.';
      button.hidden = true;
      return;
    }
    if (freshSearch) {
      storage?.removeItem(`guide-request-job:${id}`);
      updateQueryParam('fresh', null);
      jobId = params.get('job');
    }
    if (!apiBase) {
      description.textContent = `${selected.name} is available in Composio, but guide requests are temporarily unavailable.`;
      button.hidden = true;
      return;
    }
    if (jobId && jobIdPattern.test(jobId)) {
      storage?.setItem(`guide-request-job:${id}`, jobId);
      updateQueryParam('job', null);
      button.hidden = true;
      await poll(jobId);
      return;
    }
    if (jobId) updateQueryParam('job', null);
    jobId = null;
    description.textContent = `${selected.name} is available in Composio, but its guide hasn’t been published yet. You can request it below.`;
    button.textContent = 'Request this guide';
    button.disabled = false;
    button.hidden = false;
    if (progress) progress.hidden = true;
    showStatus('');
  };

  button.addEventListener('click', async () => {
    if (!selected || button.disabled) return;
    button.disabled = true;
    showStatus('Sending your request…');
    try {
      const result = await api('/v1/requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ providerId: id }),
      });
      if (result.status === 'available' && showGuide(result.guide.url)) return;
      if (result.status === 'failed') {
        button.hidden = true;
        description.textContent = 'We couldn’t start this guide request right now.';
        showStatus(states.failed);
        return;
      }
      if (result.status !== 'requested' || !jobIdPattern.test(result.job?.id)) throw new Error('invalid job');
      jobId = result.job.id;
      storage?.setItem(`guide-request-job:${id}`, jobId);
      updateProgress(result.job);
      button.hidden = true;
      description.textContent = `Your ${selected.name} guide request was received.`;
      showStatus(result.job.progressMessage || states[result.job.state] || 'We’re checking your request.');
      await poll(result.job.id);
    } catch (error) {
      showStatus(error.status === 429
        ? `You’ve requested this guide several times. Please wait${error.retryAfter ? ` about ${error.retryAfter} seconds` : ''} before trying again.`
        : error.status === 409
          ? 'We couldn’t start another attempt right now. Please try again later.'
          : 'We couldn’t submit your request. Please try again later.');
      button.disabled = false;
    }
  });
  return ready();
}
