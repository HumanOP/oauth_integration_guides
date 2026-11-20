import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile, access, readFile } from 'node:fs/promises';
import os from 'node:os';
import { createProcessor } from '@mdx-js/mdx';
import path from 'node:path';
import { config, repo } from './config.js';
import { publishedGuideSource } from './published-guide.js';

const execFile = promisify(execFileCallback);
const MAX_DIAGNOSTIC = 6000;
const SAFE_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'SYSTEMROOT'];

function safeEnvironment(source) {
  const env = Object.fromEntries(SAFE_ENV_KEYS
    .filter(key => typeof source[key] === 'string')
    .map(key => [key, source[key]]));
  env.ASTRO_TELEMETRY_DISABLED = '1';
  return env;
}

function conciseOutput(error, tempRoot) {
  let output = `${error.stdout || ''}\n${error.stderr || ''}`
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .filter(line => !/^\s*\d+\s*\|/.test(line) && !/^\s*\|\s*\^/.test(line))
    .join('\n')
    .trim();
  if (tempRoot) output = output.replaceAll(tempRoot, '<temporary-frontend>');
  return output.slice(-MAX_DIAGNOSTIC);
}

function infrastructure(message, details = {}) {
  return Object.assign(new Error(message), {
    code: 'ASTRO_RENDER_INFRASTRUCTURE',
    correctable: false,
    stage: 'astro-render',
    ...details,
  });
}

function candidateFailure(message, diagnostic, file) {
  return Object.assign(new Error(message), {
    code: 'ASTRO_RENDER_FAILED',
    correctable: true,
    stage: 'astro-render',
    file,
    diagnostic: diagnostic || null,
  });
}

const mdx = createProcessor();
const sharedComponents = new Set(['CodeBlock', 'GuideImage', 'InteractiveWalkthrough', 'Note', 'SetupPlan']);
const embeddedElements = new Set(['script', 'style', 'iframe', 'object', 'embed']);

function isStaticValue(node) {
  switch (node?.type) {
    case 'Literal':
      return node.value === null || ['boolean', 'number', 'string'].includes(typeof node.value);
    case 'TemplateLiteral':
      return node.expressions.length === 0;
    case 'UnaryExpression':
      return ['+', '-'].includes(node.operator) && node.argument.type === 'Literal' &&
        typeof node.argument.value === 'number';
    case 'ArrayExpression':
      return node.elements.every(isStaticValue);
    case 'ObjectExpression':
      return node.properties.every(property =>
        property.type === 'Property' && property.kind === 'init' && !property.computed &&
        !property.method && !property.shorthand && isStaticValue(property.value));
    default:
      return false;
  }
}

function isSharedImport(node) {
  const [specifier] = node.specifiers;
  const name = specifier?.local?.name;
  return node.specifiers.length === 1 && specifier.type === 'ImportDefaultSpecifier' &&
    sharedComponents.has(name) && node.source.value === `../../components/ArticleBlocks/${name}.astro`;
}

function isSetupPlanExport(node) {
  const declaration = node.type === 'ExportNamedDeclaration' && node.declaration;
  const [binding] = declaration?.declarations ?? [];
  return declaration?.kind === 'const' && declaration.declarations.length === 1 &&
    binding.id.type === 'Identifier' && binding.id.name === 'setupPlan' && isStaticValue(binding.init);
}

// Astro evaluates MDX during prerender. Keep generated guides declarative
// before giving them to the backend's build process.
function inspectCandidateRenderInput(source, file) {
  const header = source.match(/^---\s*\r?\n[\s\S]*?\r?\n---\s*\r?\n/);
  const offset = header ? header[0].split('\n').length - 1 : 0;
  const tree = mdx.parse(source.slice(header?.[0].length ?? 0));
  const reject = (node, message) => {
    const start = node.position?.start;
    throw Object.assign(new Error(message), {
      code: 'INVALID_RENDER_INPUT',
      correctable: true,
      file,
      line: start && start.line + offset,
      column: start?.column,
    });
  };

  const checkExpression = (node, allowPlan = false) => {
    const statements = node.data?.estree?.body;
    if (statements?.length === 0 && node.value.trim().startsWith('/*')) return;
    const expression = statements?.[0]?.expression;
    if (statements?.length === 1 && (isStaticValue(expression) ||
        (allowPlan && expression?.type === 'Identifier' && expression.name === 'setupPlan'))) return;
    reject(node, 'Use literal MDX content and props. Only SetupPlan plan may reference setupPlan.');
  };

  const visit = node => {
    if (node.type === 'mdxjsEsm') {
      for (const statement of node.data?.estree?.body ?? []) {
        if (statement.type === 'ImportDeclaration' && isSharedImport(statement)) continue;
        if (isSetupPlanExport(statement)) continue;
        reject(node, 'Use only shared article component imports and the literal setupPlan export.');
      }
    } else if (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
      checkExpression(node);
    } else if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      if (node.name && !sharedComponents.has(node.name) &&
          (!/^[a-z][a-z0-9]*$/.test(node.name) || embeddedElements.has(node.name))) {
        reject(node, 'Use standard article markup and the shared article components.');
      }
      for (const attribute of node.attributes) {
        if (attribute.type !== 'mdxJsxAttribute' || /:|^on/i.test(attribute.name)) {
          reject(attribute, 'Use named, static article props without spread attributes or directives.');
        }
        if (attribute.value?.type === 'mdxJsxAttributeValueExpression') {
          checkExpression(attribute.value, node.name === 'SetupPlan' && attribute.name === 'plan');
        }
      }
    }
    for (const child of node.children ?? []) visit(child);
  };
  visit(tree);
}

function validSlug(slug) {
  return typeof slug === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

/**
 * Render the candidate against the locally available configured base branch.
 * Only the candidate MDX remains in the guide collection in the isolated clone.
 */
export async function renderCandidate(workspace, slug, checked, {
  branch = config.branch,
  sourceEnv = process.env,
} = {}) {
  if (!validSlug(slug)) throw infrastructure('Candidate slug is not safe for the Astro route.');
  const guideFile = path.join(workspace, 'output', slug, 'guide.mdx');
  inspectCandidateRenderInput(checked.source, guideFile);
  const published = publishedGuideSource(checked.source);

  let baseCommit;
  try {
    const result = await execFile('git', ['rev-parse', '--verify', `refs/remotes/origin/${branch}^{commit}`], {
      cwd: repo,
      env: safeEnvironment(sourceEnv),
      maxBuffer: 64 * 1024,
    });
    baseCommit = result.stdout.trim();
  } catch (error) {
    throw infrastructure(`Configured frontend base branch "${branch}" is not available in the local Git checkout.`, {
      diagnostic: conciseOutput(error, ''),
    });
  }

  let tempRoot;
  try {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'guide-astro-review-'));
    const checkout = path.join(tempRoot, 'checkout');
    const frontend = path.join(checkout, 'frontend');
    try {
      await execFile('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--shared', '--no-checkout', repo, checkout], {
        cwd: tempRoot,
        env: safeEnvironment(sourceEnv),
        maxBuffer: 4 * 1024 * 1024,
      });
      await execFile('git', ['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', baseCommit], {
        cwd: checkout,
        env: safeEnvironment(sourceEnv),
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (error) {
      throw infrastructure('Could not check out the configured frontend base for Astro rendering.', {
        diagnostic: conciseOutput(error, tempRoot),
      });
    }

    const localModules = path.join(repo, 'frontend', 'node_modules');
    try {
      await access(path.join(localModules, '.bin', 'astro'));
      const [baseLock, localLock] = await Promise.all([
        readFile(path.join(frontend, 'package-lock.json')),
        readFile(path.join(repo, 'frontend', 'package-lock.json')),
      ]);
      if (!baseLock.equals(localLock)) {
        throw infrastructure('Installed frontend dependencies do not match the configured base branch.', {
          code: 'ASTRO_RENDER_INFRASTRUCTURE',
        });
      }
      await symlink(localModules, path.join(frontend, 'node_modules'), 'dir');
    } catch (error) {
      if (error.code === 'ASTRO_RENDER_INFRASTRUCTURE') throw error;
      throw infrastructure('Frontend dependencies are not installed for candidate Astro rendering.', {
        diagnostic: error.code === 'ENOENT' ? null : conciseOutput(error, tempRoot),
      });
    }

    const guidesDir = path.join(frontend, 'src', 'content', 'guides');
    let guideEntries;
    try {
      guideEntries = await readdir(guidesDir, { withFileTypes: true });
    } catch (error) {
      throw infrastructure('Configured frontend base has no guide content directory.', {
        diagnostic: conciseOutput(error, tempRoot),
      });
    }
    for (const entry of guideEntries) {
      if (entry.name.endsWith('.mdx') && entry.name !== `${slug}.mdx`) {
        await rm(path.join(guidesDir, entry.name), { force: true, recursive: entry.isDirectory() });
      }
    }
    await writeFile(path.join(guidesDir, `${slug}.mdx`), published);

    const imageDir = path.join(frontend, 'src', 'assets', 'images', 'article', slug);
    await mkdir(imageDir, { recursive: true });
    for (const image of checked.images) {
      await writeFile(path.join(imageDir, image), await readFile(path.join(workspace, 'output', slug, 'images', image)));
    }

    try {
      await execFile('npm', ['run', 'build'], {
        cwd: frontend,
        env: safeEnvironment(sourceEnv),
        maxBuffer: 8 * 1024 * 1024,
        timeout: 5 * 60 * 1000,
      });
    } catch (error) {
      if (error.code === 'ENOENT' || error.killed) {
        throw infrastructure('Astro could not start or finish the frontend build.', {
          diagnostic: conciseOutput(error, tempRoot),
        });
      }
      const diagnostic = conciseOutput(error, tempRoot);
      const candidateReference = diagnostic.includes(`src/content/guides/${slug}.mdx`) ||
        diagnostic.includes(`${slug}.mdx`) || diagnostic.includes(`auth/${slug}`);
      if (!candidateReference) {
        throw infrastructure('Astro build failed outside the candidate guide.', { diagnostic });
      }
      throw candidateFailure('Astro could not render the candidate guide.', diagnostic, guideFile);
    }

    const renderedPage = path.join(frontend, 'dist', 'auth', `${slug}.html`);
    try {
      await access(renderedPage);
    } catch {
      throw candidateFailure(`Astro did not emit the expected /auth/${slug} static page.`, null, guideFile);
    }
    return { path: `/auth/${slug}`, baseCommit };
  } finally {
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true });
  }
}
