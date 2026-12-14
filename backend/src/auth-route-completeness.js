import { createHash } from 'node:crypto';
import YAML from 'yaml';
import { readSetupPlan } from './guide-layout.js';

const schemeMethods = new Map([
  ['oauth1', 'your-oauth'], ['oauth2', 'your-oauth'],
  ['api_key', 'api-key'], ['bearer_token', 'bearer-token'], ['basic', 'basic-auth'],
  ['basic_with_jwt', 'basic-with-jwt'], ['billcom_auth', 'billcom-auth'],
  ['calcom_auth', 'calcom-auth'], ['google_service_account', 'google-service-account'],
  ['service_account', 'service-account'], ['saml', 'saml'],
  ['dcr_oauth', 'dcr-oauth'], ['cimd_oauth', 'cimd-oauth'], ['s2s_oauth2', 's2s-oauth2'],
  ['no_auth', 'no-auth'],
]);
const oauthSchemes = new Set(['oauth1', 'oauth2', 'dcr_oauth', 'cimd_oauth', 's2s_oauth2']);

function failure(message, code, expected) {
  return Object.assign(new Error(message), {
    code,
    stage: 'auth-route-completeness',
    correctable: false,
    issues: [{ rule: code, target: 'toolkit.auth_schemes', expected }],
  });
}

function parseCandidate(source) {
  const match = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/);
  if (!match) throw failure('Cannot check authentication routes without valid frontmatter.', 'AUTH_ROUTE_INPUT_INVALID', 'Keep valid guide frontmatter and a literal setupPlan.');
  let frontmatter;
  try { frontmatter = YAML.parse(match[1], { uniqueKeys: true }); }
  catch { throw failure('Cannot check authentication routes because frontmatter is invalid.', 'AUTH_ROUTE_INPUT_INVALID', 'Fix the guide frontmatter before route validation.'); }
  let plan;
  try { plan = readSetupPlan(source.slice(match[0].length)); }
  catch { throw failure('Cannot check authentication routes because setupPlan is invalid.', 'AUTH_ROUTE_INPUT_INVALID', 'Use a literal setupPlan with one tagged path per authentication method.'); }
  return { frontmatter, plan };
}

export function getHotAuthRouteRequirements(capabilities) {
  if (!capabilities || !Array.isArray(capabilities.authSchemes) || !Array.isArray(capabilities.composioManagedAuthSchemes)) {
    throw failure('Toolkit authentication capabilities are unavailable; the hot candidate is held from publication.', 'AUTH_CAPABILITIES_UNAVAILABLE', 'Refresh the local toolkit catalog or restore Composio API access, then retry.');
  }
  if (typeof capabilities.providerId !== 'string' || !['local-catalog', 'composio-api'].includes(capabilities.capabilitySource) ||
      !Number.isFinite(Date.parse(capabilities.capabilityFetchedAt || ''))) {
    throw failure('Toolkit authentication capabilities have no verifiable provider and freshness metadata.', 'AUTH_CAPABILITIES_UNAVAILABLE', 'Refresh the toolkit catalog or retrieve current capabilities from Composio before publishing.');
  }
  const schemes = [...new Set(capabilities.authSchemes.map(value => String(value).toLowerCase()))];
  if (capabilities.noAuth === true && !schemes.includes('no_auth')) schemes.push('no_auth');
  const managedSchemes = [...new Set(capabilities.composioManagedAuthSchemes.map(value => String(value).toLowerCase()).filter(value => value !== 'no_auth'))];
  const unknownSchemes = [...new Set([...schemes, ...managedSchemes].filter(scheme => !schemeMethods.has(scheme)))];
  if (unknownSchemes.length) throw Object.assign(new Error(`Composio reports authentication scheme(s) this guide contract does not yet map: ${unknownSchemes.join(', ')}.`), {
    code: 'AUTH_SCHEME_UNSUPPORTED', stage: 'auth-route-completeness', correctable: false,
    issues: unknownSchemes.map(scheme => ({ rule: 'AUTH_SCHEME_UNSUPPORTED', target: 'toolkit.auth_schemes', expected: `Add an explicit guide route mapping for "${scheme}" before publishing.` })),
  });
  if (managedSchemes.some(scheme => !schemes.includes(scheme))) {
    throw failure('Toolkit managed-auth metadata does not match its supported authentication schemes.', 'AUTH_CAPABILITIES_INVALID', 'Refresh toolkit metadata before publishing.');
  }
  if (schemes.length === 0) {
    throw failure('This toolkit reports no authentication schemes; it cannot pass authentication-route completeness review.', 'AUTH_CAPABILITIES_NO_AUTH', 'Confirm that the selected toolkit supports an authentication flow before generating an auth guide.');
  }

  const expected = new Set();
  for (const scheme of schemes) expected.add(schemeMethods.get(scheme));
  if (managedSchemes.some(scheme => oauthSchemes.has(scheme))) expected.add('managed-oauth');
  return {
    providerId: capabilities.providerId ?? null,
    schemes,
    managedSchemes,
    methods: [...expected].sort(),
    capabilitySource: capabilities.capabilitySource ?? null,
    capabilityFetchedAt: capabilities.capabilityFetchedAt ?? null,
    catalogUpdatedAt: capabilities.catalogUpdatedAt ?? null,
  };
}

export function checkHotAuthRouteCompleteness(source, capabilities) {
  const requirements = getHotAuthRouteRequirements(capabilities);
  const { schemes, managedSchemes } = requirements;
  const expected = new Set(requirements.methods);

  const { frontmatter, plan } = parseCandidate(source);
  const declared = new Set(Array.isArray(frontmatter.authMethods) ? frontmatter.authMethods : []);
  const paths = Array.isArray(plan?.paths) ? plan.paths : [];
  const issues = [];
  const requiredRoutes = new Map();
  for (const method of expected) {
    if (!declared.has(method)) issues.push({
      rule: 'AUTH_METHOD_MISSING', target: 'authMethods', expected: `Declare "${method}" and include its supported setup route.`,
    });
    const matches = paths.filter(route => route.authMethod === method);
    if (matches.length !== 1) issues.push({
      rule: matches.length ? 'AUTH_ROUTE_DUPLICATED' : 'AUTH_ROUTE_MISSING',
      target: 'setupPlan.paths', expected: `Tag exactly one complete setupPlan path with authMethod "${method}" and link it to the written procedure.`,
    });
    if (matches.length === 1) {
      const route = matches[0];
      requiredRoutes.set(method, route);
      const actionCount = Array.isArray(route.steps) ? route.steps.filter(step => step?.kind !== 'provider').length : 0;
      if (actionCount === 0) issues.push({
        rule: 'AUTH_ROUTE_ACTION_MISSING',
        target: `setupPlan.paths.${route.id}.steps`,
        expected: 'Include at least one written agent or manual action for this authentication method.',
      });
      if (method === 'managed-oauth' && [...expected].some(value => value !== 'managed-oauth') && route.role !== 'secondary') {
        issues.push({ rule: 'AUTH_ROUTE_ROLE_INVALID', target: `setupPlan.paths.${route.id}.role`, expected: 'Mark Composio-managed OAuth secondary when a customer-controlled route is available.' });
      }
      if (method !== 'managed-oauth' && route.role === 'secondary') {
        issues.push({ rule: 'AUTH_ROUTE_ROLE_INVALID', target: `setupPlan.paths.${route.id}.role`, expected: 'Keep customer-controlled authentication routes primary.' });
      }
    }
  }

  const routeIds = new Map();
  for (const [index, route] of paths.entries()) {
    if (typeof route?.id !== 'string') continue;
    const prior = routeIds.get(route.id);
    if (prior !== undefined) {
      issues.push({
        rule: 'AUTH_ROUTE_ID_DUPLICATED',
        target: `setupPlan.paths[${index}].id`,
        expected: `Give every setupPlan path a unique id; "${route.id}" is already used by path ${prior + 1}.`,
      });
    } else routeIds.set(route.id, index);
  }

  const requiredHrefs = new Map();
  for (const [method, route] of requiredRoutes) {
    const href = route.link?.href;
    if (typeof href !== 'string') continue;
    const prior = requiredHrefs.get(href);
    if (prior) {
      issues.push({
        rule: 'AUTH_ROUTE_HREF_DUPLICATED',
        target: `setupPlan.paths.${route.id}.link.href`,
        expected: `Give each required authentication method a distinct written-procedure link; "${href}" is also used by ${prior.method}.`,
      });
    } else requiredHrefs.set(href, { method, route });
  }

  for (const method of declared) if (!expected.has(method)) issues.push({
    rule: 'AUTH_METHOD_UNSUPPORTED', target: 'authMethods', expected: `Remove unsupported method "${method}" or confirm it in the toolkit authentication capabilities.`,
  });
  for (const route of paths) if (!expected.has(route.authMethod)) issues.push({
    rule: 'AUTH_ROUTE_UNSUPPORTED', target: `setupPlan.paths.${route.id}.authMethod`, expected: 'Tag this path with a supported toolkit authentication method.',
  });

  if (issues.length) throw Object.assign(new Error('The hot guide does not cover the toolkit authentication methods consistently.'), {
    code: 'AUTH_ROUTE_COMPLETENESS_FAILED', stage: 'auth-route-completeness', correctable: true, issues,
  });
  const matchedRoutes = [...expected].sort().map(method => {
    const route = paths.find(item => item.authMethod === method);
    return { method, pathId: route.id, href: route.link.href, stepCount: route.steps.filter(step => step.kind !== 'provider').length };
  });
  return {
    overall: 'pass',
    toolkitId: requirements.providerId,
    methods: [...expected].sort(),
    schemes: [...schemes].sort(),
    managedSchemes: [...managedSchemes].sort(),
    capabilitySource: requirements.capabilitySource,
    capabilityFetchedAt: requirements.capabilityFetchedAt,
    catalogUpdatedAt: requirements.catalogUpdatedAt,
    contentAlignment: { verifiedBy: 'authored-layout-validator', routes: matchedRoutes },
    guideSha256: createHash('sha256').update(source).digest('hex'),
  };
}
