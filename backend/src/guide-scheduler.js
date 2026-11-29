import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { guideEvent } from './logger.js';

const pollMs = 5000;
const monitorIntervalMs = 60_000;
const alertAgeMs = 10 * 60_000;

export function createGuideScheduler({ store, config, runLegacy, runPath, pollLegacy, pollPublication, cleanup, now = Date.now }) {
  const tasks = new Map();
  const alerted = new Set();
  let lastCleanup = -Infinity;
  let lastMonitor = -Infinity;

  function run(slot, work) {
    if (tasks.has(slot)) return;
    const task = Promise.resolve().then(work).catch(error => {
      guideEvent('error', 'scheduler_task_failed', { slot, code: safeCode(error.code) });
    }).finally(() => tasks.delete(slot));
    tasks.set(slot, task);
  }

  async function runLane(lane) {
    const owner = randomUUID();
    if (lane === 'cold') {
      const legacy = store.claim(owner, config.leaseMs);
      if (legacy) return runLegacy(legacy, { owner });
    }
    const job = store.claimPath(owner, config.leaseMs, lane, config.hotConcurrency);
    if (!job) return;
    const fields = { jobId: job.parent_id ?? job.id, providerId: job.provider_id, lane, attempt: job.attempts };
    const started = now();
    guideEvent('info', 'path_claimed', { ...fields, state: job.state, queueMs: Math.max(0, started - job.created_at) });
    try {
      await runPath(job, { owner });
    } finally {
      const path = store.pathJob?.(fields.jobId, lane);
      guideEvent(path?.state === 'failed' ? 'warn' : 'info', 'path_released', {
        ...fields, state: path?.state, code: path?.error_code, elapsedMs: now() - started,
      });
    }
  }

  function monitor() {
    const health = store.guideHealth?.();
    if (!health) return;
    const alerts = {
      hot_backlog: health.pendingHot.oldestAgeMs >= alertAgeMs,
      cold_cleanup_stalled: health.coldCleanup.oldestAgeMs >= alertAgeMs,
      guide_unavailable: health.failedWithoutGuide?.count > 0,
      deployment_stalled: health.waitingDeploy.oldestAgeMs >= alertAgeMs,
    };
    for (const [event, active] of Object.entries(alerts)) {
      if (!active) alerted.delete(event);
      else if (!alerted.has(event)) {
        alerted.add(event);
        guideEvent('warn', event, health);
      }
    }
  }

  return {
    tick() {
      run('cold', () => runLane('cold'));
      for (let index = 0; index < config.hotConcurrency; index++) run(`hot-${index}`, () => runLane('hot'));
      run('legacy-publication', pollLegacy);
      run('publication', pollPublication);
      const current = now();
      if (current - lastCleanup >= 60 * 60_000) {
        lastCleanup = current;
        run('workspace-cleanup', cleanup);
      }
      if (current - lastMonitor >= monitorIntervalMs) {
        lastMonitor = current;
        run('monitor', monitor);
      }
    },
    idle: () => Promise.all(tasks.values()),
  };
}

function safeCode(code) {
  return typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code) ? code : 'UNEXPECTED_ERROR';
}

export async function runGuideScheduler(deps) {
  const scheduler = createGuideScheduler(deps);
  for (;;) {
    scheduler.tick();
    await delay(pollMs);
  }
}
