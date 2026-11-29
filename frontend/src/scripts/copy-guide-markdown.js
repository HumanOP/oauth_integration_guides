function backtickFence(text, minimum) {
  const longest = [...text.matchAll(/\x60+/g)].reduce((length, [run]) => Math.max(length, run.length), 0);
  return String.fromCharCode(96).repeat(Math.max(minimum, longest + 1));
}

const inlineMarkdown = (node) => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.replace(/\s+/g, ' ');
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const element = node;
  const tag = element.tagName.toLowerCase();
  if (tag === 'button' || tag === 'script' || tag === 'style') return '';
  if (tag === 'br') return '\n';
  if (tag === 'img') {
    const alt = element.alt.replaceAll(']', '\\]');
    const src = new URL(element.getAttribute('src'), window.location.href).href;
    return `![${alt}](<${src}>)`;
  }

  const content = [...element.childNodes].map(inlineMarkdown).join('');
  if (tag === 'a') {
    const href = element.href;
    return href ? `[${content.trim()}](<${href}>)` : content;
  }
  if (tag === 'strong' || tag === 'b') return `**${content.trim()}**`;
  if (tag === 'em' || tag === 'i') return `*${content.trim()}*`;
  if (tag === 'code') {
    const text = content.trim();
    const fence = backtickFence(text, 1);
    return text.includes(String.fromCharCode(96)) ? fence + ' ' + text + ' ' + fence : fence + text + fence;
  }
  if (tag === 'del' || tag === 's') return `~~${content.trim()}~~`;
  return content;
};

const listMarkdown = (list, depth = 0) => {
  const ordered = list.tagName.toLowerCase() === 'ol';
  const indent = '    '.repeat(depth);
  return [...list.children].filter((child) => child.tagName.toLowerCase() === 'li').map((item, index) => {
    const marker = ordered ? `${list.start + index}.` : '-';
    const mainContent = [...item.childNodes]
      .filter((child) => !['ul', 'ol'].includes(child.tagName?.toLowerCase()))
      .map(inlineMarkdown)
      .join('')
      .trim();
    const nestedLists = [...item.children]
      .filter((child) => ['ul', 'ol'].includes(child.tagName.toLowerCase()))
      .map((child) => listMarkdown(child, depth + 1));
    return `${indent}${marker} ${mainContent}${nestedLists.length ? `\n${nestedLists.join('\n')}` : ''}`;
  }).join('\n');
};

function tableMarkdown(table) {
  const rows = [...table.rows];
  if (!rows.length) return '';
  const width = Math.max(...rows.map(row => row.cells.length));
  const formatRow = cells => `| ${Array.from({ length: width }, (_, index) =>
    (cells[index] ? inlineMarkdown(cells[index]).trim().replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|') : '')
  ).join(' | ')} |`;
  const header = rows[0].querySelector('th') ? rows.shift().cells : [];
  const divider = `| ${Array(width).fill('---').join(' | ')} |`;
  return [formatRow(header), divider, ...rows.map(row => formatRow(row.cells))].join('\n');
}

function timelineMarkdown(timeline) {
  const actors = { agent: 'Agent', manual: 'Manual', mixed: 'Agent and manual', provider: 'Provider wait' };
  return [...timeline.querySelectorAll('.setup-timeline__path-group')].map(path => {
    const label = path.querySelector('.setup-timeline__path-label').textContent.trim();
    const href = path.dataset.pathHref;
    const route = href ? `[${label}](<${new URL(href, window.location.href).href}>)` : label;
    const active = path.querySelector('.setup-timeline__active-time')?.textContent.trim();
    const steps = [...path.querySelectorAll('[data-step-details]')].flatMap(group =>
      JSON.parse(group.dataset.stepDetails)).map(step => [
      `- **${step.n}. ${step.title}** — ${actors[step.kind]}, ${step.duration}${step.qualifier ? ` (${step.qualifier})` : ''}`,
      step.condition && `  - Applies when ${step.condition}`,
      step.dependency && `  - Dependency: ${step.dependency}`,
      step.parallelizableWith?.length && `  - Can run alongside ${step.parallelizableWith.join(', ')}`,
    ].filter(Boolean).join('\n'));
    return [`**${route}**${active ? ` — ${active}` : ''}`, steps.join('\n')].filter(Boolean).join('\n\n');
  }).join('\n\n');
}

const blockMarkdown = (node) => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim();
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const element = node;
  const tag = element.tagName.toLowerCase();
  if (element.hasAttribute('data-guide-edition-nudge')) return '';
  if (tag === 'button' || tag === 'script' || tag === 'style' || tag === 'template') return '';

  if (element.matches('.setup-timeline')) return timelineMarkdown(element);
  if (element.matches('.guide-step-disclosure, .guide-step-secondary')) {
    const header = element.querySelector(':scope > .guide-step-header');
    const title = header.querySelector('.guide-step-disclosure__title, .guide-step-secondary__title').textContent.trim();
    const role = header.querySelector('.guide-step-role')?.getAttribute('title');
    const content = [...element.children].filter(child => child !== header).map(blockMarkdown).filter(Boolean);
    return [`#### ${title}`, role && `**Action owner:** ${role}`, ...content].filter(Boolean).join('\n\n');
  }

  if (element.matches('[data-interactive-walkthrough]')) {
    const groups = new Map();
    const paths = [...element.querySelectorAll('[data-walkthrough-path]')];
    for (const step of element.querySelectorAll('[data-walkthrough-step]')) {
      const route = step.dataset.path;
      if (!groups.has(route)) groups.set(route, []);
      groups.get(route).push(step);
    }
    const sections = [...groups].map(([route, steps]) => {
      const path = paths.find(choice => choice.dataset.walkthroughPath === route)?.textContent.trim();
      const slides = steps.map((step, index) => {
        const title = step.dataset.title?.trim() || `Screen ${index + 1}`;
        const alt = (step.dataset.alt || '').replaceAll(']', '\\]');
        const image = new URL(step.dataset.image, window.location.href).href;
        const role = step.content.querySelector('.guide-step-role')?.getAttribute('title');
        return [`- **${title}**${role ? ` — ${role}` : ''}`, `  ![${alt}](<${image}>)`].join('\n');
      });
      return [path && `### ${path}`, slides.join('\n')].filter(Boolean).join('\n\n');
    });
    return [`## ${element.getAttribute('aria-label') || 'Interactive walkthrough'}`, ...sections].join('\n\n');
  }

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag.slice(1));
    return `${'#'.repeat(level)} ${inlineMarkdown(element).trim()}`;
  }
  if (tag === 'p') return inlineMarkdown(element).trim();
  if (tag === 'ul' || tag === 'ol') return listMarkdown(element);
  if (tag === 'blockquote') {
    const quote = [...element.childNodes].map(blockMarkdown).filter(Boolean).join('\n\n');
    return quote.split('\n').map((line) => `> ${line}`).join('\n');
  }
  if (tag === 'pre') {
    const code = element.querySelector(':scope > code');
    const text = (code ?? element).textContent.replace(/\n$/, '');
    const language = code?.className.match(/\blanguage-([\w+-]+)/)?.[1] ?? '';
    const fence = backtickFence(text, 3);
    return [fence + language, text, fence].join('\n');
  }
  if (tag === 'hr') return '---';
  if (tag === 'table') return tableMarkdown(element);
  if (tag === 'summary') return `**${inlineMarkdown(element).trim()}**`;
  if (tag === 'img') return inlineMarkdown(element);
  if (tag === 'figure' || tag === 'div' || tag === 'section') {
    return [...element.childNodes].map(blockMarkdown).filter(Boolean).join('\n\n');
  }
  if (tag === 'figcaption') return `*${inlineMarkdown(element).trim()}*`;
  return [...element.childNodes].map(blockMarkdown).filter(Boolean).join('\n\n');
};

document.querySelectorAll('[data-copy-markdown]').forEach((button) => {
  const originalLabel = button.innerHTML;
  let resetTimer;

  button.addEventListener('click', async () => {
    const article = document.querySelector('.cms-prose');
    const title = document.querySelector('h1')?.innerText.trim();
    if (!article || !title) return;

    try {
      const body = [...article.childNodes].map(blockMarkdown).filter(Boolean).join('\n\n');
      const markdown = `# ${title}\n\n${body}\n`;
      await navigator.clipboard.writeText(markdown);
      button.textContent = 'Copied .md';
    } catch {
      button.textContent = 'Copy failed';
    }

    window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => { button.innerHTML = originalLabel; }, 1600);
  });
});
