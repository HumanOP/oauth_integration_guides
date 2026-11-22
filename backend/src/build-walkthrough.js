import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { inspectAuthoredGuideLayout, readSetupPlan, walkthroughId } from './guide-layout.js';

const walkthroughStages = new Set([
  'provider-setup', 'composio-configuration', 'connection', 'verification', 'navigation',
]);

export function isWalkthroughStage(value) {
  return walkthroughStages.has(value);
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

function renderWalkthrough(images, plan, title, fallbackHref) {
  const paths = plan?.paths ?? [];
  const shared = images.filter((image) => image.path === 'shared');
  const complete = paths.length <= 1
    ? hasCompleteCoverage(images, paths[0])
    : paths.every(route => hasCompleteCoverage(
      [...shared, ...images.filter(image => image.path === route.id)], route,
    ));
  const mode = complete ? 'walkthrough' : 'preview';
  const label = complete ? 'Interactive walkthrough' : 'Setup preview';
  const attrs = [
    `id="${walkthroughId}"`,
    `title="${attributeText(title)}"`,
    `mode="${mode}"`,
  ];
  if (!complete && paths.length <= 1) {
    const writtenPaths = paths.length
      ? paths.map(route => ({ href: route.link?.href, label: route.link?.label || route.label }))
      : [{ href: fallbackHref, label: 'Continue with written setup' }];
    if (!writtenPaths.every(link => typeof link.href === 'string' && /^#[a-z0-9]+(?:-[a-z0-9]+)*$/.test(link.href))) {
      throw Error('A setup preview needs a link to each written setup route');
    }
    attrs.push(`writtenPaths={${JSON.stringify(writtenPaths)}}`);
  }
  if (paths.length <= 1) {
    const onlyPath = paths[0];
    const steps = images.filter((image) => image.path !== 'shared');
    if (!steps.length) throw new Error('The primary method has no GuideImage screenshots for its walkthrough');
    if (onlyPath && steps.some((image) => image.path && image.path !== onlyPath.id)) {
      throw new Error(`GuideImage walkthroughPath must match the only setup path (${onlyPath.id})`);
    }
    const allSteps = [...shared, ...steps];
    attrs.push(`steps={[${allSteps.map(stepObject).join(',\n    ')}]}`);
    return { label, markup: `<InteractiveWalkthrough\n  ${attrs.join('\n  ')}\n/>` };
  }

  const validIds = new Set(paths.map((path) => path.id));
  const unassigned = images.find((image) => !image.path);
  if (unassigned) throw new Error('A multi-route walkthrough needs walkthroughPath on each GuideImage; use a primary setup path id or "shared"');
  const unknown = images.find((image) => image.path !== 'shared' && !validIds.has(image.path));
  if (unknown) throw new Error(`GuideImage has unknown walkthroughPath "${unknown.path || ''}"; use a setupPlan path id or "shared"`);
  const pathEntries = paths.map((path) => {
    if (!path.link?.href) throw new Error(`Primary setup path ${path.id} needs link.href for its walkthrough choice`);
    const steps = images.filter((image) => image.path === path.id);
    if (!steps.length) throw new Error(`Primary setup path ${path.id} has no GuideImage screenshots`);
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
  if (importEnd === undefined) throw new Error('Cannot build walkthrough: guide has no component imports');

  const plan = readSetupPlan(source) ?? {};

  const { steps, screenshots: images } = guide;
  for (const image of images) {
    if (![image.src, image.alt, image.title].every(value => typeof value === 'string' && value.trim())) {
      throw new Error('Every GuideImage needs literal src, alt, and walkthroughTitle attributes before walkthrough generation');
    }
    if (image.stage !== undefined && !isWalkthroughStage(image.stage)) {
      throw Error('GuideImage walkthroughStage must name a supported stage');
    }
  }
  if (!images.length) throw new Error('Cannot build walkthrough: the guide has no GuideImage screenshots');

  const { label, markup } = renderWalkthrough(images.filter(image => !image.secondary && image.stage !== 'navigation'),
    plan, frontmatter.title || 'Guide', '#before-you-start');
  frontmatter.toc.unshift({ id: walkthroughId, label });
  const header = `---\n${YAML.stringify(frontmatter).trimEnd()}\n---\n`;
  const playerImport = '\nimport InteractiveWalkthrough from "../../components/ArticleBlocks/InteractiveWalkthrough.astro"\n';
  const outline = steps.length
    ? 'import GuideStepRole from "../../components/ArticleBlocks/GuideStepRole.astro"\n\nexport const sectionOutline = true;\n'
    : '';
  const legend = steps.length ? `\n<div className="guide-step-legend" role="group" aria-label="Step icon legend">
  <GuideStepRole actor="manual" legend />
  <GuideStepRole actor="agent" legend />
  <GuideStepRole actor="review" legend />
</div>\n` : '';
  await writeFile(guidePath, [
    header,
    body.slice(0, importEnd),
    playerImport,
    outline,
    body.slice(importEnd, openingEnd),
    `\n\n${markup}\n`,
    legend,
    body.slice(openingEnd),
  ].join(''));
  return { screenshotCount: images.length, primaryPathCount: plan.paths?.length ?? 0 };
}
