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
  if (tag === 'code') return `\`${content.trim().replaceAll('`', '\\`')}\``;
  if (tag === 'del' || tag === 's') return `~~${content.trim()}~~`;
  return content;
};

const listMarkdown = (list, depth = 0) => {
  const ordered = list.tagName.toLowerCase() === 'ol';
  const indent = '  '.repeat(depth);
  return [...list.children].filter((child) => child.tagName.toLowerCase() === 'li').map((item, index) => {
    const marker = ordered ? `${index + 1}.` : '-';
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

const blockMarkdown = (node) => {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent.trim();
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const element = node;
  const tag = element.tagName.toLowerCase();
  if (tag === 'button' || tag === 'script' || tag === 'style' || tag === 'template') return '';

  if (element.matches('[data-interactive-walkthrough]')) {
    const steps = [...element.querySelectorAll('[data-walkthrough-step]')].map((step, index) => {
      const title = step.dataset.title?.trim() || `Step ${index + 1}`;
      const alt = (step.dataset.alt || '').replaceAll(']', '\\]');
      const image = new URL(step.dataset.image, window.location.href).href;
      return `### ${title}\n\n![${alt}](<${image}>)`;
    });
    return `## ${element.getAttribute('aria-label') || 'Interactive walkthrough'}\n\n${steps.join('\n\n')}`;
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
  if (tag === 'pre') return `\`\`\`\n${element.innerText.trimEnd()}\n\`\`\``;
  if (tag === 'hr') return '---';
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

    const body = [...article.childNodes].map(blockMarkdown).filter(Boolean).join('\n\n');
    const markdown = `# ${title}\n\n${body}\n`;

    try {
      await navigator.clipboard.writeText(markdown);
      button.textContent = 'Copied .md';
    } catch {
      button.textContent = 'Copy failed';
    }

    window.clearTimeout(resetTimer);
    resetTimer = window.setTimeout(() => { button.innerHTML = originalLabel; }, 1600);
  });
});
