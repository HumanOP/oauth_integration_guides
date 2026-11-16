const states = {
  queued: 'Your request is in the queue.',
  researching: 'We’re researching this guide.',
  generating: 'We’re creating this guide.',
  reviewing: 'We’re checking the guide before publication.',
  publishing: 'The guide is ready and being prepared for publication.',
  approved: 'The guide is being prepared for publication.',
  awaiting_merge: 'The guide is being prepared for publication.',
  failed: 'We couldn’t generate this guide right now. Please try again later.',
};

export function initializeGuideRequest(section, { fetcher = fetch, location = window.location, history = window.history, storage = globalThis.sessionStorage, logger = console, timer = setTimeout } = {}) {
  if (!section) return;
  const description = section.querySelector('[data-request-description]');
  const label = section.querySelector('[data-request-provider]');
  const status = section.querySelector('[data-request-status]');
  const button = section.querySelector('[data-request-guide]');
  const guideLink = section.querySelector('[data-published-guide]');
  const params = new URLSearchParams(location.search);
  const id = params.get('providerId');
  let jobId = params.get('job') || storage?.getItem(`guide-request-job:${id}`);
  let pollWarningLogged = false;
  const apiBase = section.dataset.apiBase?.replace(/\/$/, '') || '';
  let selected = null;
  const showStatus = message => { status.textContent = message; status.hidden = !message; };
  const api = async (path, options = {}) => {
    if (!apiBase) throw new Error('not configured');
    let response;
    try { response = await fetcher(`${apiBase}${path}`, { ...options, signal: AbortSignal.timeout(15000) }); }
    catch (cause) { const error=new Error('The guide service could not be reached.'); error.code=cause?.name==='TimeoutError'?'REQUEST_TIMEOUT':'NETWORK_OR_CORS'; throw error; }
    let data; try { data = await response.json(); } catch { const error=new Error('The guide service returned an unreadable response.'); error.code='INVALID_RESPONSE'; error.status=response.status; error.contentType=response.headers?.get?.('content-type')||null; throw error; }
    if (!response.ok && !(response.status === 409 && data.status === 'failed')) {
      const error = new Error(data.error || 'The request failed.');
      error.data = data;
      error.status = response.status;
      error.code = `HTTP_${response.status}`;
      error.retryAfter = Number(response.headers?.get?.('retry-after')) || Number(data.retryAfter) || 0;
      throw error;
    }
    return data;
  };
  const showGuide = url => {
    let parsed;
    try { parsed = new URL(url, location.origin); } catch { return false; }
    if (!['https:', 'http:'].includes(parsed.protocol)) return false;
    guideLink.href = parsed.href; guideLink.hidden = false;
    button.hidden = true; description.textContent = 'A guide is available.';
    showStatus(''); return true;
  };
  const poll = async job => {
    try {
      const data = await api(`/v1/jobs/${encodeURIComponent(job)}`);
      if (data.provider?.id !== id) { const error=new Error('The status belongs to a different provider.'); error.code='PROVIDER_MISMATCH'; throw error; }
      pollWarningLogged = false;
      if (data.state === 'published') {
        // The API resolves the actual published URL; slugs need not be guide paths.
        const resolved = await api('/v1/resolve', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input:id}) });
        if (resolved.status === 'available' && showGuide(resolved.guide.url)) return;
        showStatus('The guide is published. Return to the guide list to open it.'); return;
      }
      button.hidden = true;
      description.textContent = 'We’re working on your guide request.';
      showStatus(data.progressMessage || states[data.state] || 'We’re checking your request.');
      if (data.state === 'failed') {
        description.textContent = `We couldn’t generate the ${selected?.name || 'requested'} guide right now. Please try again later.`;
        button.textContent = 'Request again'; button.disabled = false; button.hidden = false;
      } else timer(() => poll(job), 10000);
    } catch (error) {
      if (!pollWarningLogged) {
        logger.warn?.('[guide-request] Status polling is temporarily unavailable', {code:error?.code||error?.name||'UNKNOWN',status:error?.status,job});
        pollWarningLogged = true;
      }
      const missing = error.status === 404;
      if (missing) {
        storage?.removeItem(`guide-request-job:${id}`);
        jobId = null;
      }
      description.textContent = missing
        ? `We couldn’t find the earlier ${selected?.name || 'guide'} request. You can request this guide again.`
        : `We can’t check the status of your ${selected?.name || 'guide'} request right now. You can request it again; if work is already underway, we’ll reconnect you to it.`;
      button.textContent = 'Request this guide again';
      button.disabled = false;
      button.hidden = false;
      showStatus(missing
        ? 'Request the guide again to start a new attempt.'
        : 'Your request may still be processing. Requesting again will not start duplicate work.');
      if (!missing) timer(() => poll(job), 10000);
    }
  };
  const ready = async () => {
    if (!id || !/^_?[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(id)) {
      description.textContent = 'Choose a provider from the guide search before requesting a guide.'; button.hidden = true; return;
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
      button.hidden = true; return;
    }
    if (!apiBase) {
      description.textContent = 'This provider is in the Composio catalog. Guide requests are temporarily unavailable.';
      button.hidden = true; return;
    }
    if (jobId && /^[0-9a-f-]{36}$/i.test(jobId)) {
      storage?.setItem(`guide-request-job:${id}`,jobId);
      if(params.has('job')) {const cleanUrl=new URL(location.href);cleanUrl.searchParams.delete('job');history.replaceState(null,'',cleanUrl);}
      button.hidden = true; await poll(jobId); return;
    }
    description.textContent = `No published guide was found for ${selected.name}. Request one and we’ll start working on it.`;
    button.disabled = false;
  };
  button.addEventListener('click', async () => {
    if (!selected || button.disabled) return;
    button.disabled = true; showStatus('Submitting your request…');
    try {
      const result = await api('/v1/requests', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({providerId:id}) });
      if (result.status === 'available' && showGuide(result.guide.url)) return;
      if (result.status === 'failed') { button.hidden = true; description.textContent = 'The guide request needs attention.'; showStatus(states.failed); return; }
      if (result.status !== 'requested' || !/^[0-9a-f-]{36}$/i.test(result.job?.id)) throw new Error('invalid job');
      jobId=result.job.id; storage?.setItem(`guide-request-job:${id}`,jobId);
      button.hidden = true; description.textContent = 'Your request was accepted. This page will keep checking its progress.';
      showStatus(result.job.progressMessage || states[result.job.state] || 'Checking guide status…');
      await poll(result.job.id);
    } catch (error) {
      showStatus(error.status === 429
        ? `You’ve sent several requests recently. Please wait${error.retryAfter ? ` about ${error.retryAfter} seconds` : ''} before trying again.`
        : error.status === 409 ? 'We can’t start another attempt right now. Please try again later.'
          : 'We couldn’t submit your request. Please try again later.');
      button.disabled = false;
    }
  });
  return ready();
}
