import { createProcessor } from '@mdx-js/mdx';
import { parseExpressionAt } from 'acorn';
import YAML from 'yaml';

const mdx = createProcessor();
const beforeYouStart = 'before-you-start';
export const walkthroughId = 'interactive-walkthrough';

function layoutError(code, message, line, column, issue) {
  return Object.assign(new Error(message), { code, correctable: true, line, column, issues: issue ? [issue] : undefined });
}

function element(node, name) {
  if (node?.type === 'paragraph' && node.children.length === 1) [node] = node.children;
  return /^mdxJsx(?:Flow|Text)Element$/.test(node?.type) && node.name === name ? node : undefined;
}

function attribute(node, name) {
  return node?.attributes?.find(attr => attr.type === 'mdxJsxAttribute' && attr.name === name)?.value;
}

function visit(node, fn) {
  fn(node);
  for (const child of node.children ?? []) visit(child, fn);
}

export function readGuideSteps(body) {
  const tree = typeof body === 'string' ? mdx.parse(body) : body;
  const steps = [], screenshots = [], accessNotes = [];
  function walk(node, sectionId, inStepList, step, inDetails = false) {
    const jsx = /^mdxJsx(?:Flow|Text)Element$/.test(node.type);
    if (jsx && node.name === 'section' && attribute(node, 'className') === 'guide-content-section') {
      sectionId = attribute(node, 'aria-labelledby');
      inStepList = false;
    }
    if (jsx && node.name === 'div' && attribute(node, 'className') === 'guide-step-list') inStepList = true;
    if (jsx && node.name === 'GuideStep') {
      const variant = attribute(node, 'variant');
      step = {
        id: attribute(node, 'id'),
        title: attribute(node, 'title'),
        actor: attribute(node, 'actor'),
        variant: variant === undefined ? 'primary' : variant,
        sectionId,
        inStepList,
        nested: Boolean(step),
        children: node.children,
        screenshots: [],
      };
      steps.push(step);
    }
    if (jsx && attribute(node, 'slot') === 'details') inDetails = true;
    if (jsx && node.name === 'GuideImage') {
      const image = {
        src: attribute(node, 'src'),
        alt: attribute(node, 'alt'),
        title: attribute(node, 'walkthroughTitle'),
        fit: attribute(node, 'fit'),
        path: attribute(node, 'walkthroughPath'),
        stage: attribute(node, 'walkthroughStage'),
        sourceKind: attribute(node, 'sourceKind') ?? 'capture',
        attribution: attribute(node, 'attribution'),
        actor: step?.actor,
      };
      screenshots.push(image);
      step?.screenshots.push(image);
    }
    if (jsx && node.name === 'Note' && attribute(node, 'label') === 'ACCESS REQUIRED:') {
      accessNotes.push({ text: attribute(node, 'text'), stepId: step?.id, inDetails });
    }
    for (const child of node.children ?? []) walk(child, sectionId, inStepList, step, inDetails);
  }
  walk(tree);
  return { steps, screenshots, accessNotes };
}

export function readLiteral(node) {
  if (node.type === 'Literal') return node.value;
  if (node.type === 'UnaryExpression' && ['-', '+'].includes(node.operator) && typeof node.argument?.value === 'number') {
    return node.operator === '-' ? -node.argument.value : node.argument.value;
  }
  if (node.type === 'ArrayExpression') return node.elements.map(readLiteral);
  if (node.type === 'ObjectExpression') return Object.fromEntries(node.properties.map(property => {
    if (property.type !== 'Property' || property.computed || property.kind !== 'init' || property.method) {
      throw Error('setupPlan must contain only literal data');
    }
    return [property.key.name ?? property.key.value, readLiteral(property.value)];
  }));
  throw Error('setupPlan must contain only literal data');
}

export function readSetupPlan(source) {
  const declaration = source.match(/(?:export\s+)?const\s+setupPlan\s*=/);
  if (!declaration) return null;
  const start = declaration.index + declaration[0].length;
  const value = readLiteral(parseExpressionAt(source, start, { ecmaVersion: 'latest' }));
  if (value === null) throw Error('setupPlan must be an object');
  return value;
}

export function primarySetupPaths(plan) {
  return Array.isArray(plan?.paths) ? plan.paths.filter(route => route?.role !== 'secondary') : [];
}

function collectHeadings(tree, plan) {
  const primarySectionIds = new Set(
    primarySetupPaths(plan).map(route => route?.link?.href),
  );
  const headings = [];
  const walk = (node, parent) => {
    const heading = element(node, 'h2') ?? element(node, 'h3');
    if (heading) {
      const level = heading.name;
      const classes = attribute(parent, 'className');
      const isSectionHeading = Boolean(element(parent, 'section')) &&
        typeof classes === 'string' && classes.split(/\s+/).includes('guide-content-section');
      const inPrimarySection = isSectionHeading && primarySectionIds.has(`#${attribute(parent, 'aria-labelledby')}`);
      headings.push({
        id: attribute(heading, 'id'),
        level,
        isSectionHeading,
        eligible: level === 'h2' || inPrimarySection,
        node: heading,
      });
      return;
    }
    for (const child of node.children ?? []) walk(child, node);
  };
  walk(tree);
  return headings;
}

export function primaryStageIds(body, plan) {
  return new Set(collectHeadings(mdx.parse(body), plan)
    .filter(heading => heading.level === 'h3' && heading.eligible)
    .map(heading => heading.id));
}

/** Check the authored structure that walkthrough generation depends on. */
export function inspectAuthoredGuideLayout(source, { checkPlanRoutes = true } = {}) {
  const header = source.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/);
  if (!header) throw layoutError('MISSING_GUIDE_FRONTMATTER', 'Add YAML frontmatter before the article.', 1, 1);

  let frontmatter;
  try { frontmatter = YAML.parse(header[1], { uniqueKeys: true }); }
  catch (error) {
    const position = error.linePos?.[0];
    throw layoutError('INVALID_GUIDE_FRONTMATTER', `Fix the guide YAML frontmatter. ${error.message.split('\n')[0]}`, position?.line && position.line + 1, position?.col);
  }

  const bodyOffset = header[0].length;
  const body = source.slice(bodyOffset);
  let tree;
  try { tree = mdx.parse(body); }
  catch (error) {
    const precedingLines = header[0].split('\n').length - 1;
    throw layoutError('INVALID_GUIDE_MDX', `Fix the guide MDX. ${error.reason ?? error.message}`, error.line && precedingLines + error.line, error.column);
  }

  const precedingLines = header[0].split('\n').length - 1;
  const failAt = (code, message, node, issue) => {
    const position = node?.position?.start;
    throw layoutError(code, message, position && precedingLines + position.line, position?.column, issue);
  };
  const visible = nodes => nodes.filter(node => node.type !== 'mdxjsEsm' &&
    !(node.type === 'mdxFlowExpression' && node.data?.estree?.body.length === 0));

  const [opening, firstSection] = visible(tree.children);
  const intro = element(opening, 'p');
  if (!intro || intro.attributes.length || !intro.children.length) {
    failAt('INVALID_GUIDE_INTRO', 'Start the article with a single unheaded <p>…</p>. Keep the opening text, remove any Introduction heading, section wrapper, and TOC entry, then place Before you start immediately after the paragraph.', opening);
  }

  const section = element(firstSection, 'section');
  const sectionOpening = visible(section?.children ?? [])[0];
  // MDX groups consecutive one-line JSX elements into a paragraph node.
  const heading = element(sectionOpening?.type === 'paragraph' ? sectionOpening.children[0] : sectionOpening, 'h2');
  if (attribute(section, 'aria-labelledby') !== beforeYouStart || attribute(heading, 'id') !== beforeYouStart) {
    failAt('INVALID_GUIDE_FIRST_SECTION', 'Place the Before you start section immediately after the opening paragraph. Give it aria-labelledby="before-you-start" and start it with <h2 id="before-you-start">Before you start</h2>.', firstSection);
  }

  const guide = readGuideSteps(tree);
  let plan;
  try { plan = checkPlanRoutes ? readSetupPlan(body) : null; }
  catch { throw layoutError('INVALID_SETUP_PLAN', 'Use a literal setupPlan object.', 1, 1); }
  const headings = collectHeadings(tree, plan);
  visit(tree, node => {
    if (element(node, 'InteractiveWalkthrough')) {
      failAt('RESERVED_GUIDE_WALKTHROUGH', 'Remove the authored InteractiveWalkthrough. The backend inserts it after the opening paragraph.', node);
    }
    const authoredH2 = element(node, 'h2');
    const authoredH3 = element(node, 'h3');
    const authoredHeading = authoredH2 ?? authoredH3;
    if (!authoredHeading) return;
    const id = attribute(authoredHeading, 'id');
    if (id === walkthroughId) failAt('RESERVED_GUIDE_WALKTHROUGH', 'Use a different heading ID. The backend reserves interactive-walkthrough.', authoredHeading);
    const isTocTarget = Boolean(authoredH2) || frontmatter?.toc?.some?.(entry => entry?.id === id);
    if (isTocTarget && (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))) {
      failAt('INVALID_GUIDE_HEADING_ID', 'Give every table-of-contents heading a literal, kebab-case id.', authoredHeading);
    }
  });
  const authoredHeadings = headings.filter(heading => heading.level === 'h2');
  if (authoredHeadings[0]?.id !== beforeYouStart) {
    failAt('INVALID_GUIDE_INTRO', 'Keep the opening paragraph unheaded. Before you start must be the first authored heading.', opening);
  }

  const toc = frontmatter?.toc;
  if (!Array.isArray(toc)) throw layoutError('INVALID_AUTHORED_TOC', 'Add a frontmatter toc array starting with before-you-start and listing the authored heading IDs in order.', 1, 1, { rule: 'TOC_REQUIRED', expected: 'List authored heading IDs in document order.', target: 'toc' });
  const ids = toc.map(entry => entry?.id);
  if (ids.includes(walkthroughId)) {
    throw layoutError('RESERVED_GUIDE_WALKTHROUGH', 'Remove interactive-walkthrough from the draft TOC. The backend adds that entry first.', 1, 1);
  }
  const authoredHeadingIds = headings.map(heading => heading.id).filter(Boolean);
  if (new Set(authoredHeadingIds).size !== authoredHeadingIds.length) {
    throw layoutError('DUPLICATE_GUIDE_HEADING_ID', 'Give each authored heading a distinct ID and update its TOC entry.', 1, 1);
  }
  const targetById = new Map(headings.filter(heading => heading.eligible ||
    (!checkPlanRoutes && heading.isSectionHeading)).map(heading => [heading.id, heading]));
  const tocHeadings = ids.map(id => targetById.get(id));
  const invalidIndex = tocHeadings.findIndex(heading => !heading);
  const missingH2 = authoredHeadings.find(heading => !ids.includes(heading.id));
  if (checkPlanRoutes && guide.steps.length) {
    for (const heading of headings.filter(heading => heading.level === 'h3' && heading.isSectionHeading)) {
      if (!heading.eligible) {
        failAt('INVALID_AUTHORED_TOC', 'Use direct h3 stage headings inside primary method sections.', heading.node, { rule: 'TOC_STAGE_INELIGIBLE', target: heading.id, expected: 'Place the stage heading directly inside its primary method section.' });
      }
      if (!ids.includes(heading.id)) {
        failAt('INVALID_AUTHORED_TOC', 'Add this stage heading with its stable ID to the draft TOC.', heading.node, { rule: 'TOC_HEADING_MISSING', target: heading.id, expected: 'Include the stage heading ID in the TOC.' });
      }
    }
  }
  const outOfOrder = invalidIndex === -1 ? tocHeadings.findIndex((heading, index) =>
    index > 0 && tocHeadings[index - 1].node.position.start.offset >= heading.node.position.start.offset) : -1;
  if (invalidIndex !== -1 || missingH2 || outOfOrder !== -1) {
    const entry = invalidIndex === -1 ? ids.length + 1 : invalidIndex + 1;
    const reason = invalidIndex !== -1
      ? `TOC entry ${entry} must target an h2 section or an h3 stage inside a primary method.`
      : missingH2
        ? `Add the authored h2 section "${missingH2.id}" to the TOC.`
        : 'List the selected headings in document order.';
    const issue = invalidIndex !== -1
      ? { rule: 'TOC_TARGET_INELIGIBLE', target: ids[invalidIndex], expected: 'Target a section heading or a stage in a primary method.', entry }
      : missingH2
        ? { rule: 'TOC_HEADING_MISSING', target: missingH2.id, expected: 'Include the section heading ID in the TOC.' }
        : { rule: 'TOC_ORDER', target: ids[outOfOrder], expected: 'List heading IDs in document order.', entry: outOfOrder + 1 };
    const error = layoutError('INVALID_AUTHORED_TOC', `${reason} Start with before-you-start. The backend adds the walkthrough entry.`, 1, 1, issue);
    if (invalidIndex !== -1) {
      error.issues = tocHeadings.flatMap((heading, index) => heading ? [] : [{
        ...issue, target: ids[index], entry: index + 1,
      }]);
    }
    throw error;
  }

  const importEnd = tree.children.flatMap(node => node.data?.estree?.body ?? [])
    .filter(node => node.type === 'ImportDeclaration' && node.end <= opening.position.start.offset)
    .at(-1)?.end;
  return { frontmatter, body, guide, openingEnd: opening.position.end.offset, importEnd };
}
