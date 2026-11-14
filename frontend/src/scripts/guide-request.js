const states = {
  queued: 'Your request is queued. Other requests for this provider share the same guide job.',
  researching: 'The guide is being researched.',
  generating: 'The guide is being prepared.',
  reviewing: 'The guide is undergoing automated checks.',
  publishing: 'The guide passed automated checks and is being prepared for publication.',
  approved: 'The guide is queued for publication.',
  awaiting_merge: 'The guide is being prepared for publication.',
  failed: 'The guide could not be prepared. Please check back later.',
};

export function initializeGuideRequest(section, { fetcher = fetch, location = window.location, history = window.history, timer = setTimeout } = {}) {
  if (!section) return;
  const description = section.querySelector('[data-request-description]');
  const label = section.querySelector('[data-request-provider]');
  const status = section.querySelector('[data-request-status]');
  const jobLabel = section.querySelector('[data-request-job]');
  const details = section.querySelector('[data-request-details]');
  const execution = section.querySelector('[data-request-execution]');
  const button = section.querySelector('[data-request-guide]');
  const guideLink = section.querySelector('[data-published-guide]');
  const params = new URLSearchParams(location.search);
  const id = params.get('providerId');
  const jobId = params.get('job');
  const apiBase = section.dataset.apiBase?.replace(/\/$/, '') || '';
  let selected = null;
  const showStatus = message => { status.textContent = message; status.hidden = !message; };
  const api = async (path, options = {}) => {
    if (!apiBase) throw new Error('not configured');
    const response = await fetcher(`${apiBase}${path}`, { ...options, signal: AbortSignal.timeout(15000) });
    let data; try { data = await response.json(); } catch { throw new Error('invalid response'); }
    if (!response.ok && !(response.status === 409 && data.status === 'failed')) {
      const error = new Error(data.error || 'The request failed.');
      error.data = data;
      error.status = response.status;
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
  const showExecution = job => {
    if (jobLabel) { jobLabel.textContent = `Job ID: ${job.id}`; jobLabel.hidden = false; }
    if (details && execution && job.execution) {
      execution.textContent = JSON.stringify(job.execution, null, 2);
      details.hidden = false;
    }
  };
  const poll = async job => {
    try {
      const data = await api(`/v1/jobs/${encodeURIComponent(job)}`);
      if (data.provider?.id !== id) throw new Error('wrong provider');
      showExecution(data);
      if (data.state === 'published') {
        // The API resolves the actual published URL; slugs need not be guide paths.
        const resolved = await api('/v1/resolve', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({input:id}) });
        if (resolved.status === 'available' && showGuide(resolved.guide.url)) return;
        showStatus('The guide is published. Return to the guide list to open it.'); return;
      }
      button.hidden = true;
      description.textContent = 'A shared guide request is in progress.';
      showStatus([states[data.state] || 'Checking guide status…', data.progress, data.error, ...(data.execution?.warnings || [])].filter(Boolean).join(' '));
      if (data.state === 'failed') {
        description.textContent = 'This attempt failed. You can request another attempt; the previous job and its Codex event log are retained locally.';
        button.textContent = 'Retry guide request'; button.disabled = false; button.hidden = false;
      } else timer(() => poll(job), 10000);
    } catch (error) {
      const reason = error.status ? `the status endpoint returned HTTP ${error.status}`
        : error.name === 'TimeoutError' ? 'the status request timed out'
          : `the guide API at ${apiBase} could not be reached`;
      showStatus(`Request accepted (job ${job}), but ${reason}. Retrying automatically; verify the ngrok tunnel points to port 3001 if this continues.`);
      timer(() => poll(job), 10000);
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
    if (jobId && /^[0-9a-f-]{36}$/i.test(jobId)) { button.hidden = true; await poll(jobId); return; }
    description.textContent = `No published guide was found for ${selected.name}. Request one to join the shared guide job.`;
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
      const next = new URL(location.href); next.searchParams.set('job', result.job.id); history.replaceState(null, '', next);
      showExecution(result.job);
      button.hidden = true; description.textContent = 'Your request was accepted. This page will keep checking its progress.';
      showStatus(states[result.job.state] || 'Checking guide status…');
      await poll(result.job.id);
    } catch (error) {
      showStatus(error.status === 429
        ? `${error.message}${error.retryAfter ? ` Please wait about ${error.retryAfter} seconds.` : ''}`
        : error.status === 409 ? error.message : 'We couldn’t submit your request. Please try again later.');
      button.disabled = false;
    }
  });
  return ready();
}
