import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { parseExpressionAt } from 'acorn';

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
    return `<InteractiveWalkthrough\n  id="interactive-walkthrough"\n  title="${attributeText(title)}"\n  steps={[${allSteps.map(stepObject).join(',\n    ')}]}\n/>`;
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
  return `<InteractiveWalkthrough\n  id="interactive-walkthrough"\n  title="${attributeText(title)}"\n  steps={[${shared.map(stepObject).join(', ')}]}\n  paths={[${pathEntries.join(',\n    ')}]}\n/>`;
}

/** Build the shared walkthrough from inline guide screenshots after annotation. */
export async function buildWalkthrough(packageDir) {
  const guidePath = path.join(packageDir, 'guide.mdx');
  let source = await readFile(guidePath, 'utf8');
  if (/<InteractiveWalkthrough\b/.test(source)) {
    throw new Error('Codex must leave InteractiveWalkthrough generation to the post-capture backend step');
  }

  const frontmatterMatch = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/);
  if (!frontmatterMatch) throw new Error('Cannot build walkthrough: guide frontmatter is missing');
  const frontmatter = YAML.parse(frontmatterMatch[1], { uniqueKeys: true });
  if (!Array.isArray(frontmatter?.toc)) throw new Error('Cannot build walkthrough: frontmatter toc must be an array');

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

  const existingImport = /^\s*import\s+InteractiveWalkthrough\s+from\s+["'][^"']+["']\s*;?\s*\r?\n/gm;
  source = source.replace(existingImport, '');
  frontmatter.toc = [
    { id: 'interactive-walkthrough', label: 'Interactive walkthrough' },
    ...frontmatter.toc.filter((entry) => entry?.id !== 'interactive-walkthrough'),
  ];
  const updatedFrontmatter = `---\n${YAML.stringify(frontmatter).trimEnd()}\n---\n`;
  source = updatedFrontmatter + source.slice(frontmatterMatch[0].length);

  const importMatches = [...source.matchAll(/^import\s+[^\n]+\r?\n/gm)];
  if (!importMatches.length) throw new Error('Cannot build walkthrough: guide has no component imports');
  const lastImport = importMatches.at(-1);
  const importEnd = lastImport.index + lastImport[0].length;
  source = `${source.slice(0, importEnd)}import InteractiveWalkthrough from "../../components/ArticleBlocks/InteractiveWalkthrough.astro"\n${source.slice(importEnd)}`;

  const introStart = source.indexOf('<p>', importEnd);
  const introEnd = introStart >= 0 ? source.indexOf('</p>', introStart) : -1;
  const beforeStart = source.search(/<section\b(?=[^>]*\baria-labelledby=["']before-you-start["'])/);
  if (introStart < 0 || introEnd < 0 || beforeStart < introEnd) {
    throw new Error('Cannot place walkthrough: add a short opening paragraph before the Before you start section');
  }
  const rendered = renderWalkthrough(images, plan, `${frontmatter.title || 'Guide'} walkthrough`);
  const insertion = introEnd + '</p>'.length;
  source = `${source.slice(0, insertion)}\n\n${rendered}\n${source.slice(insertion)}`;
  await writeFile(guidePath, source);
  return { screenshotCount: images.length, primaryPathCount: plan.paths?.length ?? 0 };
}
