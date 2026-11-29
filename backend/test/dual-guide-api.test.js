import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const fixture = await mkdtemp(path.join(tmpdir(), 'dual-guide-catalog-'));
test.after(() => rm(fixture, { recursive: true, force: true }));
const catalogPath = path.join(fixture, 'toolkits.json');
await writeFile(catalogPath, JSON.stringify({ toolkits: [
  { id: 'dual_test_only', slug: 'dual_test_only', name: 'Pipeline Test Provider' },
  { id: 'canva', slug: 'canva', name: 'Canva' },
] }));
process.env.GUIDE_CATALOG_PATH = catalogPath;
process.env.GUIDE_DB = ':memory:';
process.env.GUIDE_DUAL_GENERATION = '1';
process.env.GUIDE_OPERATOR_TOKEN = 'test-operator-token';
process.env.GUIDE_PUBLIC_BASE = 'https://guides.test';
const { handleGuideRequest } = await import('../src/server.js');

async function call(method, url, { data, authorized } = {}) {
  const request = Object.assign(Readable.from(data ? [JSON.stringify(data)] : []), {
    method, url, headers: authorized ? { authorization: `Bearer ${process.env.GUIDE_OPERATOR_TOKEN}` } : {},
    socket: { remoteAddress: '127.0.0.1' },
  });
  const result = {};
  await handleGuideRequest(request, {
    writeHead(status) { result.status = status; },
    end(body) { result.data = JSON.parse(body); },
  });
  return result;
}

test('concurrent submissions join one public job with both paths visible to the operator', async () => {
  const data = { providerId: 'dual_test_only' };
  const [first, second] = await Promise.all(Array.from({ length: 2 }, () => call('POST', '/v1/requests', { data })));
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.notEqual(first.data.requestId, second.data.requestId);
  const { id } = first.data.job;
  assert.equal(second.data.job.id, id);
  const result = await call('GET', '/v1/providers/dual_test_only/guide');
  assert.equal(result.data.status, 'in_progress');
  assert.equal(result.data.job.id, id);
  const operatorUrl = `/v1/operator/guide-jobs/${id}`;
  assert.equal((await call('GET', operatorUrl)).status, 401);
  const detail = await call('GET', operatorUrl, { authorized: true });
  assert.equal(detail.data.paths.hot.state, 'queued');
  assert.equal(detail.data.paths.cold.state, 'queued');
});

test('explicit regeneration is protected and the existing guide stays readable', async () => {
  const data = { providerId: 'canva' };
  const first = await call('GET', '/v1/providers/canva/guide');
  assert.equal(first.data.guide.url, 'https://guides.test/auth/canva');
  const url = '/v1/operator/guide-regenerations';
  assert.equal((await call('POST', url, { data })).status, 401);
  const regeneration = await call('POST', url, { data, authorized: true });
  assert.equal(regeneration.status, 200);
  assert.equal(regeneration.data.job.kind, 'revision');
  const again = await call('POST', url, { data, authorized: true });
  assert.equal(again.data.job.id, regeneration.data.job.id);
  const after = await call('GET', '/v1/providers/canva/guide');
  assert.deepEqual(after.data.guide, first.data.guide);
});
