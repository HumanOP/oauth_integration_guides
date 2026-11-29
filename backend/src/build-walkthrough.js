import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { inspectAuthoredGuideLayout, primarySetupPaths, readSetupPlan, walkthroughId } from './guide-layout.js';

const walkthroughStages = new Set([
  'provider-setup', 'composio-configuration', 'connection', 'verification', 'navigation',
]);

export function isWalkthroughStage(value) {
  return walkthroughStages.has(value);
}

export function isWalkthroughImage(image) {
  return ['capture', 'external'].includes(image.sourceKind) && image.stage !== 'navigation';
}

function hasCompleteCoverage(images, route) {
  const stages = new Set(images.map(image => image.stage));
  return (route?.requiresProviderSetup === false || stages.has('provider-setup')) &&
    stages.has('composio-configuration') &&
    (stages.has('connection') || stages.has('verification'));
}

function stepObject(image) {
  const fields = [
    `image: ${JSON.stringify(image.src)}`,
    `alt: ${JSON.stringify(image.alt)}`,
    `title: ${JSON.stringify(image.title)}`,
  ];
  if (image.fit) fields.push(`fit: ${JSON.stringify(image.fit)}`);
  if (image.actor) fields.push(`actor: ${JSON.stringify(image.actor)}`);
  return `{ ${fields.join(', ')} }`;
}

function attributeText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function walkthroughError(message, rule, expected, target) {
  return Object.assign(new Error(message), { code: rule, correctable: true, issues: [{rule, expected, target}] });
}

function renderWalkthrough(images, paths, title) {
  const shared = images.filter((image) => image.path === 'shared');
  const visualPaths = paths.filter((route) => route.walkthrough !== 'written-only');
  if (paths.length && !visualPaths.length) {
    throw new Error('At least one setup path must have visual walkthrough steps.');
  }
  const complete = paths.length <= 1
    ? hasCompleteCoverage(images, paths[0])
    : visualPaths.every(route => hasCompleteCoverage(
      [...shared, ...images.filter(image => image.path === route.id)], route,
    ));
  const mode = complete ? 'walkthrough' : 'preview';
  const label = complete ? 'Interactive walkthrough' : 'Setup preview';
  const attrs = [
    `id="${walkthroughId}"`,
    `title="${attributeText(title)}"`,
    `mode="${mode}"`,
  ];
  if (paths.length <= 1) {
    const onlyPath = paths[0];
    const steps = images.filter((image) => image.path !== 'shared');
    if (!steps.length) throw walkthroughError('The setup route has no GuideImage screenshots for its walkthrough',
      'WALKTHROUGH_ROUTE_CAPTURE_MISSING', 'Use a screenshot inside a setup route step.', onlyPath?.id);
    if (onlyPath && steps.some((image) => image.path && image.path !== onlyPath.id)) {
      throw new Error(`GuideImage walkthroughPath must match the only setup path (${onlyPath.id})`);
    }
    const allSteps = [...shared, ...steps];
    attrs.push(`steps={[${allSteps.map(stepObject).join(',\n    ')}]}`);
    return { label, markup: `<InteractiveWalkthrough\n  ${attrs.join('\n  ')}\n/>` };
  }

  const validIds = new Set(paths.map((path) => path.id));
  const unassigned = images.find((image) => !image.path);
  if (unassigned) throw new Error('A multi-route walkthrough needs walkthroughPath on each GuideImage; use a setup path id or "shared"');
  const unknown = images.find((image) => image.path !== 'shared' && !validIds.has(image.path));
  if (unknown) throw new Error(`GuideImage has unknown walkthroughPath "${unknown.path || ''}"; use a setupPlan path id or "shared"`);
  const pathEntries = paths.map((path) => {
    if (!path.link?.href) throw new Error(`Setup path ${path.id} needs link.href for its walkthrough choice`);
    const steps = images.filter((image) => image.path === path.id);
    if (path.walkthrough === 'written-only') {
      if (steps.length) throw new Error(`Written-only setup path ${path.id} has walkthrough screenshots`);
      return `{ id: ${JSON.stringify(path.id)}, label: ${JSON.stringify(path.link.label || path.label)}, href: ${JSON.stringify(path.link.href)}, steps: [] }`;
    }
    if (!steps.length) throw walkthroughError(`Setup path ${path.id} has no GuideImage screenshots`,
      'WALKTHROUGH_ROUTE_CAPTURE_MISSING', 'Use an image inside a matching route step or mark the route written-only.', path.id);
    return `{ id: ${JSON.stringify(path.id)}, label: ${JSON.stringify(path.link.label || path.label)}, href: ${JSON.stringify(path.link.href)}, steps: [${steps.map(stepObject).join(', ')}] }`;
  });
  attrs.push(`steps={[${shared.map(stepObject).join(', ')}]}`, `paths={[${pathEntries.join(',\n    ')}]}`);
  return { label, markup: `<InteractiveWalkthrough\n  ${attrs.join('\n  ')}\n/>` };
}

/** Build the shared walkthrough from inline guide screenshots after annotation. */
export async function buildWalkthrough(packageDir) {
  const guidePath = path.join(packageDir, 'guide.mdx');
  const source = await readFile(guidePath, 'utf8');
  const { frontmatter, body, guide, openingEnd, importEnd } = inspectAuthoredGuideLayout(source);

  const plan = readSetupPlan(source) ?? {};

  const { steps, screenshots: images } = guide;
  for (const image of images) {
    if (![image.src, image.alt, image.title].every(value => typeof value === 'string' && value.trim())) {
      throw new Error('Every GuideImage needs literal src, alt, and walkthroughTitle attributes before walkthrough generation');
    }
    if (!['capture', 'external'].includes(image.sourceKind)) throw Error('GuideImage sourceKind must be "capture" or "external"');
    if (image.sourceKind === 'external' && (!image.stage || image.stage === 'navigation' || !image.path || image.path === 'shared')) {
      throw walkthroughError('External GuideImage references need a route and visual stage for the walkthrough',
        'EXTERNAL_IMAGE_WALKTHROUGH', 'Set walkthroughPath to the setup route ID and walkthroughStage to the matched visual stage.', image.src);
    }
    if (image.stage !== undefined && !isWalkthroughStage(image.stage)) {
      throw Error('GuideImage walkthroughStage must name a supported stage');
    }
  }
  const visualImages = images.filter(isWalkthroughImage);
  const primaryPaths = primarySetupPaths(plan);
  const timelinePaths = plan.paths ?? [];
  const player = visualImages.some(image => image.path !== 'shared')
    ? renderWalkthrough(visualImages, timelinePaths, frontmatter.title || 'Guide')
    : null;
  if (player && importEnd === undefined) throw new Error('Cannot build walkthrough: guide has no component imports');
  if (player) frontmatter.toc.unshift({ id: walkthroughId, label: player.label });
  const header = player
    ? `---\n${YAML.stringify(frontmatter).trimEnd()}\n---\n`
    : source.slice(0, source.length - body.length);
  const playerImport = player
    ? '\nimport InteractiveWalkthrough from "../../components/ArticleBlocks/InteractiveWalkthrough.astro"\n'
    : '';
  const outline = steps.length ? '\nexport const sectionOutline = true;\n' : '';
  const metadataEnd = importEnd ?? 0;
  if (player || outline) {
    await writeFile(guidePath, [
      header,
      body.slice(0, metadataEnd),
      playerImport,
      outline,
      body.slice(metadataEnd, openingEnd),
      player ? `\n\n${player.markup}\n` : '',
      body.slice(openingEnd),
    ].join(''));
  }
  return { screenshotCount: images.length, primaryPathCount: primaryPaths.length };
}
