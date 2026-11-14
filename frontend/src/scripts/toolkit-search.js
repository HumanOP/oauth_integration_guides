const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export function searchToolkits(toolkits, value, limit = 20) {
  const input = value.trim().toLowerCase();
  if (!input) return [];
  let host = '';
  if (/^(?:https?:\/\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/:?#]|$)/i.test(input)) {
    try { host = new URL(/^[a-z]+:\/\//i.test(input) ? input : `https://${input}`).hostname.replace(/^www\./, ''); } catch { return []; }
  }
  const query = normalize(input);
  return toolkits.map(toolkit => {
    const name = normalize(toolkit.name), id = normalize(toolkit.id), slug = normalize(toolkit.slug);
    const domains = Array.isArray(toolkit.domains) ? toolkit.domains : [];
    const domainMatch = host && domains.some(domain => host === domain || host.endsWith(`.${domain}`));
    // Catalog domains may be missing or refer to a related toolkit; retain exact
    // host-label/name matches so the user can choose rather than guessing.
    const hostLabel = host.split('.').at(-2) || '';
    const hostNameMatch = hostLabel.length > 2 && [name, id, slug].includes(normalize(hostLabel));
    let score = 0;
    if (domainMatch || hostNameMatch || query === name || query === id || query === slug) score = 3;
    else if (query && [name, id, slug, ...domains.map(normalize)].some(field => field.startsWith(query))) score = 2;
    else if (query && [name, id, slug, ...domains.map(normalize)].some(field => field.includes(query))) score = 1;
    return { toolkit, score };
  }).filter(result => result.score > 0)
    .sort((a,b) => b.score - a.score || a.toolkit.name.localeCompare(b.toolkit.name))
    .slice(0, limit).map(result => result.toolkit);
}
