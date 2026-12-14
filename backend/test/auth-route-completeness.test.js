import test from 'node:test';
import assert from 'node:assert/strict';
import { checkHotAuthRouteCompleteness, getHotAuthRouteRequirements } from '../src/auth-route-completeness.js';

const capabilities = (authSchemes, composioManagedAuthSchemes = []) => ({
  providerId: 'example',
  authSchemes,
  composioManagedAuthSchemes,
  capabilitySource: 'composio-api',
  capabilityFetchedAt: new Date().toISOString(),
});

function route(id, authMethod, role) {
  return {
    id,
    label: id,
    authMethod,
    ...(role ? { role } : {}),
    link: { href: `#${id}` },
    steps: [{ number: '1', title: `Create ${id}` }],
  };
}

function guide(authMethods, paths) {
  const methods = authMethods.map(method => `  - ${method}`).join('\n');
  return `---\nauthMethods:\n${methods}\n---\n\nexport const setupPlan = ${JSON.stringify({ paths })};\n`;
}

test('hot route requirements include every customer scheme and available managed OAuth route', () => {
  const provider = capabilities(['oauth2', 'api_key'], ['oauth2']);
  const requirements = getHotAuthRouteRequirements(provider);
  const source = guide(['your-oauth', 'api-key', 'managed-oauth'], [
    route('customer-oauth', 'your-oauth'),
    route('api-key', 'api-key'),
    route('managed-oauth', 'managed-oauth', 'secondary'),
  ]);

  const result = checkHotAuthRouteCompleteness(source, provider);
  assert.deepEqual(requirements.methods, ['api-key', 'managed-oauth', 'your-oauth']);
  assert.deepEqual(result.methods, requirements.methods);
  assert.equal(result.overall, 'pass');
  assert.equal(result.contentAlignment.routes.length, 3);
  assert.equal(result.contentAlignment.verifiedBy, 'authored-layout-validator');
});

test('API-key-only toolkit requires only its customer-controlled route', () => {
  const result = checkHotAuthRouteCompleteness(
    guide(['api-key'], [route('api-key-setup', 'api-key')]),
    capabilities(['api_key']),
  );
  assert.deepEqual(result.methods, ['api-key']);
});

test('missing method and route are repairable candidate findings', () => {
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['your-oauth'], [route('customer-oauth', 'your-oauth')]),
    capabilities(['oauth2', 'api_key']),
  ), error => {
    assert.equal(error.code, 'AUTH_ROUTE_COMPLETENESS_FAILED');
    assert.equal(error.correctable, true);
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_METHOD_MISSING'));
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_MISSING'));
    return true;
  });
});

test('duplicate and unsupported routes cannot satisfy capability requirements', () => {
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['api-key', 'your-oauth', 'made-up'], [
      route('api-key-a', 'api-key'),
      route('api-key-b', 'api-key'),
      route('oauth', 'your-oauth'),
      route('made-up', 'made-up'),
    ]),
    capabilities(['oauth2', 'api_key']),
  ), error => {
    assert.equal(error.code, 'AUTH_ROUTE_COMPLETENESS_FAILED');
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_DUPLICATED'));
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_METHOD_UNSUPPORTED'));
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_UNSUPPORTED'));
    return true;
  });
});

test('duplicate authMethod tags are rejected even when their path IDs differ', () => {
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['api-key'], [
      route('api-key-a', 'api-key'),
      route('api-key-b', 'api-key'),
    ]),
    capabilities(['api_key']),
  ), error => {
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_DUPLICATED'));
    return true;
  });
});

test('different required methods cannot reuse a setup path ID', () => {
  const oauth = { ...route('shared-setup', 'your-oauth'), link: { href: '#customer-oauth' } };
  const apiKey = { ...route('shared-setup', 'api-key'), link: { href: '#api-key' } };
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['your-oauth', 'api-key'], [oauth, apiKey]),
    capabilities(['oauth2', 'api_key']),
  ), error => {
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_ID_DUPLICATED'));
    return true;
  });
});

test('different required methods cannot reuse a written-procedure link', () => {
  const oauth = { ...route('customer-oauth', 'your-oauth'), link: { href: '#shared-setup' } };
  const apiKey = { ...route('api-key', 'api-key'), link: { href: '#shared-setup' } };
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['your-oauth', 'api-key'], [oauth, apiKey]),
    capabilities(['oauth2', 'api_key']),
  ), error => {
    assert.ok(error.issues.some(issue => issue.rule === 'AUTH_ROUTE_HREF_DUPLICATED'));
    return true;
  });
});

test('managed OAuth must be secondary when a customer-owned route is available', () => {
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['your-oauth', 'managed-oauth'], [
      route('customer-oauth', 'your-oauth'),
      route('managed-oauth', 'managed-oauth'),
    ]),
    capabilities(['oauth2'], ['oauth2']),
  ), error => error.issues.some(issue => issue.rule === 'AUTH_ROUTE_ROLE_INVALID'));
});

test('a timeline containing only a provider wait is not a complete authentication route', () => {
  const providerWait = {
    number: 'P',
    title: 'Provider review',
    kind: 'provider',
  };
  assert.throws(() => checkHotAuthRouteCompleteness(
    guide(['api-key'], [{ ...route('api-key-setup', 'api-key'), steps: [providerWait] }]),
    capabilities(['api_key']),
  ), error => error.issues.some(issue => issue.rule === 'AUTH_ROUTE_ACTION_MISSING'));
});

test('unknown toolkit schemes fail closed until the route mapping is explicit', () => {
  assert.throws(() => getHotAuthRouteRequirements(capabilities(['future_auth_scheme'])), error => {
    assert.equal(error.code, 'AUTH_SCHEME_UNSUPPORTED');
    assert.equal(error.correctable, false);
    return true;
  });
});
