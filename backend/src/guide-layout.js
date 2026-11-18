import { createProcessor } from '@mdx-js/mdx';
import YAML from 'yaml';

const mdx = createProcessor();
const beforeYouStart = 'before-you-start';
export const walkthroughId = 'interactive-walkthrough';

function layoutError(code, message, line, column) {
  return Object.assign(new Error(message), { code, correctable: true, line, column });
}

function element(node, name) {
  if (node?.type === 'paragraph' && node.children.length === 1) [node] = node.children;
  return /^mdxJsx(?:Flow|Text)Element$/.test(node?.type) && node.name === name ? node : undefined;
}

function attribute(node, name) {
  return node?.attributes.find(attr => attr.type === 'mdxJsxAttribute' && attr.name === name)?.value;
}

function visit(node, fn) {
  fn(node);
  for (const child of node.children ?? []) visit(child, fn);
}

/** Check the authored structure that walkthrough generation depends on. */
export function inspectAuthoredGuideLayout(source) {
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
  const failAt = (code, message, node) => {
    const position = node?.position?.start;
    throw layoutError(code, message, position && precedingLines + position.line, position?.column);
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

  const headings = [];
  visit(tree, node => {
    if (element(node, 'InteractiveWalkthrough')) {
      failAt('RESERVED_GUIDE_WALKTHROUGH', 'Remove the authored InteractiveWalkthrough. The backend inserts it after the opening paragraph.', node);
    }
    if (node.name !== 'h2' || !element(node, 'h2')) return;
    const id = attribute(node, 'id');
    if (id === walkthroughId) failAt('RESERVED_GUIDE_WALKTHROUGH', 'Use a different heading ID. The backend reserves interactive-walkthrough.', node);
    if (typeof id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
      failAt('INVALID_GUIDE_HEADING_ID', 'Give every authored <h2> a literal, kebab-case id for the table of contents.', node);
    }
    headings.push(id);
  });
  if (headings[0] !== beforeYouStart) {
    failAt('INVALID_GUIDE_INTRO', 'Keep the opening paragraph unheaded. Before you start must be the first authored heading.', opening);
  }

  const toc = frontmatter?.toc;
  if (!Array.isArray(toc)) throw layoutError('INVALID_AUTHORED_TOC', 'Add a frontmatter toc array starting with before-you-start and listing the authored heading IDs in order.', 1, 1);
  const ids = toc.map(entry => entry?.id);
  if (ids.includes(walkthroughId)) {
    throw layoutError('RESERVED_GUIDE_WALKTHROUGH', 'Remove interactive-walkthrough from the draft TOC. The backend adds that entry first.', 1, 1);
  }
  if (new Set(headings).size !== headings.length) {
    throw layoutError('DUPLICATE_GUIDE_HEADING_ID', 'Give each authored heading a distinct ID and update its TOC entry.', 1, 1);
  }
  const mismatch = headings.findIndex((id, index) => ids[index] !== id);
  if (mismatch !== -1 || ids.length !== headings.length) {
    const index = mismatch === -1 ? headings.length : mismatch;
    const actual = typeof ids[index] === 'string' && /^[a-z0-9-]+$/.test(ids[index]) ? ids[index] : 'missing or invalid';
    throw layoutError('INVALID_AUTHORED_TOC', `Match the draft TOC to the authored headings in order. Entry ${index + 1}: expected ${headings[index] ?? 'no entry'}, found ${actual}. Start with before-you-start and omit the introduction and generated walkthrough entries.`, 1, 1);
  }

  const importEnd = tree.children.flatMap(node => node.data?.estree?.body ?? [])
    .filter(node => node.type === 'ImportDeclaration' && node.end <= opening.position.start.offset)
    .at(-1)?.end;
  return { frontmatter, body, openingEnd: opening.position.end.offset, importEnd };
}
