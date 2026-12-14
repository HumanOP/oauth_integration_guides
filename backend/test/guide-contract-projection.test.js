import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import YAML from 'yaml';
import { repo } from '../src/config.js';
import { hotGuideSpec, sharedAuthoringContract } from '../src/guide-contract.js';
import { validatePackage } from '../src/validate.js';

const contract = path.join(repo, 'packages/guide-contract/v1');

test('hot receives the shared authored format and rules without cold visual instructions', async () => {
  const instructions = await readFile(path.join(contract, 'AGENT_INSTRUCTIONS.md'), 'utf8');
  const projected = sharedAuthoringContract(instructions);

  assert.match(projected, /## Shared guide artifact and evidence contract/);
  assert.match(projected, /## Shared MDX and publishing contract/);
  assert.match(projected, /<section className="guide-content-section" aria-labelledby="section-id">/);
  assert.match(projected, /<div className="guide-step-list">/);
  assert.match(projected, /primary route uses the default `GuideStep` layout/);
  assert.match(projected, /secondary route uses `variant="secondary"`/);
  assert.match(projected, /Follow the backend diagnostic for any remaining deterministic issue/);
  assert.doesNotMatch(projected, /Browser observations and retries|Screenshot capture workflow|external_image_fallback|walkthroughPath|Cold-lane visual and renderer contract/);
});

test('hot GuideSpec keeps documentation research and omits browser and walkthrough work', async () => {
  const source = await readFile(path.join(contract, 'guide-spec.yaml'), 'utf8');
  const projected = YAML.parse(hotGuideSpec(source));

  assert.deepEqual(projected.research.steps.map(step => step.id), [
    'investigate_documentation',
    'compare_permissions_and_branches',
  ]);
  assert.deepEqual(projected.content.article_order.map(section => section.id), [
    'introduction',
    'before_you_start',
    'setup_paths',
    'troubleshooting',
    'production-readiness',
  ]);
  assert.ok(!JSON.stringify(projected).includes('inspect_provider_flow'));
  assert.ok(!JSON.stringify(projected).includes('walkthroughStage'));
});

test('text-only example compiles and passes authored structural validation', async t => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'text-only-layout-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const packageDir = path.join(workspace, 'example');
  await mkdir(path.join(packageDir, 'images'), { recursive: true });
  await copyFile(path.join(contract, 'example/text-only-layout.mdx'), path.join(packageDir, 'guide.mdx'));

  const result = await validatePackage(packageDir, 'example', {
    authoredOnly: true,
    textOnly: true,
    documentedSteps: [{ routeId: 'customer-oauth', stepId: 'create-provider-app' }],
  });
  assert.deepEqual(result.errors, []);
});
