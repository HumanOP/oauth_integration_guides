export function publishedGuideSource(source) {
  const published = source.replace(/^(draft:\s*)true\s*$/m, '$1false');
  if (published === source) throw Error('Unable to set draft false safely');
  return published;
}
