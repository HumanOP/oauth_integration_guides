const modules = import.meta.glob('../content/guides/*.mdx', { eager: true });

const allGuides = Object.entries(modules)
  .map(([path, module]) => {
    const slug = path.split('/').at(-1).replace(/\.mdx$/, '');
    const metadata = module.frontmatter || {};
    const href = metadata.destination === 'internal'
      ? `/auth/${slug}`
      : metadata.href || `https://composio.dev/auth/${slug}`;

    return { slug, href, metadata, module };
  })
  .filter(({ metadata }) => !metadata.draft)
  .sort((a, b) => a.metadata.order - b.metadata.order);

export const authGuides = allGuides.map(({ slug, href, metadata }) => ({
  slug,
  href,
  title: metadata.title,
  authMethods: metadata.authMethods,
}));

export const internalGuides = allGuides.filter(({ metadata }) => metadata.destination === 'internal');
