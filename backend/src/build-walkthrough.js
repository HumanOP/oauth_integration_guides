import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { parseExpressionAt } from 'acorn';
import { inspectAuthoredGuideLayout, walkthroughId } from './guide-layout.js';

function literal(node) {
  if (node.type === 'Literal') return node.value;
  if (node.type === 'ArrayExpression') return node.elements.map(literal);
  if (node.type === 'ObjectExpression') {
    return Object.fromEntries(node.properties.map((property) => {
      if (property.type !== 'Property' || property.computed || property.kind !== 'init' || property.method) {
        throw new Error('setupPlan must contain only literal data');
      }
      return [property.key.name ?? property.key.value, literal(property.value)];
    }));
  }
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument.type === 'Literal') {
    return -node.argument.value;
  }
  throw new Error('setupPlan must contain only literal data');
}

function attribute(attrs, name) {
  const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(["'])([\\s\\S]*?)\\1`));
  return match?.[2];
}

function stepObject(image) {
  const fields = [
    `image: ${JSON.stringify(image.src)}`,
    `alt: ${JSON.stringify(image.alt)}`,
    `title: ${JSON.stringify(image.title)}`,
  ];
  if (image.fit) fields.push(`fit: ${JSON.stringify(image.fit)}`);
  return `{ ${fields.join(', ')} }`;
}

function attributeText(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function renderWalkthrough(images, plan, title) {
  const paths = plan?.paths ?? [];
  const shared = images.filter((image) => image.path === 'shared');
  if (paths.length <= 1) {
    const onlyPath = paths[0];
    const steps = images.filter((image) => image.path !== 'shared');
    if (!steps.length) throw new Error('The primary method has no GuideImage screenshots for its walkthrough');
    if (onlyPath && steps.some((image) => image.path && image.path !== onlyPath.id)) {
      throw new Error(`GuideImage walkthroughPath must match the only setup path (${onlyPath.id})`);
    }
    const allSteps = [...shared, ...steps];
    return `<InteractiveWalkthrough\n  id="${walkthroughId}"\n  title="${attributeText(title)}"\n  steps={[${allSteps.map(stepObject).join(',\n    ')}]}\n/>`;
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
  return `<InteractiveWalkthrough\n  id="${walkthroughId}"\n  title="${attributeText(title)}"\n  steps={[${shared.map(stepObject).join(', ')}]}\n  paths={[${pathEntries.join(',\n    ')}]}\n/>`;
}

/** Build the shared walkthrough from inline guide screenshots after annotation. */
export async function buildWalkthrough(packageDir) {
  const guidePath = path.join(packageDir, 'guide.mdx');
  const source = await readFile(guidePath, 'utf8');
  const { frontmatter, body, openingEnd, importEnd } = inspectAuthoredGuideLayout(source);
  if (importEnd === undefined) throw new Error('Cannot build walkthrough: guide has no component imports');

  const planDeclaration = source.match(/(?:export\s+)?const\s+[A-Za-z_$][\w$]*setupPlan\s*=/i);
  let plan = {};
  if (planDeclaration) {
    const expressionStart = planDeclaration.index + planDeclaration[0].length;
    plan = literal(parseExpressionAt(source, expressionStart, { ecmaVersion: 'latest' }));
  }

  const images = [...source.matchAll(/<GuideImage\b([\s\S]*?)\/>/g)].map((match) => {
    const attrs = match[1];
    const image = {
      src: attribute(attrs, 'src'),
      alt: attribute(attrs, 'alt'),
      title: attribute(attrs, 'walkthroughTitle'),
      fit: attribute(attrs, 'fit'),
      path: attribute(attrs, 'walkthroughPath'),
    };
    if (!image.src || !image.alt?.trim() || !image.title?.trim()) {
      throw new Error('Every GuideImage needs literal src, alt, and walkthroughTitle attributes before walkthrough generation');
    }
    return image;
  });
  if (!images.length) throw new Error('Cannot build walkthrough: the guide has no GuideImage screenshots');

  frontmatter.toc.unshift({ id: walkthroughId, label: 'Interactive walkthrough' });
  const header = `---\n${YAML.stringify(frontmatter).trimEnd()}\n---\n`;
  const playerImport = '\nimport InteractiveWalkthrough from "../../components/ArticleBlocks/InteractiveWalkthrough.astro"\n';
  const rendered = renderWalkthrough(images, plan, `${frontmatter.title || 'Guide'} walkthrough`);
  await writeFile(guidePath, [
    header,
    body.slice(0, importEnd),
    playerImport,
    body.slice(importEnd, openingEnd),
    `\n\n${rendered}\n`,
    body.slice(openingEnd),
  ].join(''));
  return { screenshotCount: images.length, primaryPathCount: plan.paths?.length ?? 0 };
}
