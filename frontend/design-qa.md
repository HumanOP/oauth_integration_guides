# Home page visual QA

Compared the local page with `https://composio.dev/` at mobile (390×844), tablet (768×1024), and desktop (1418×828).

- The existing site header is retained. The homepage CTA band is removed from the existing footer component.
- The hero now introduces the OAuth app setup guides and has one CTA to `/auth/`.
- Customer marks use continuous horizontal marquee rows on desktop and mobile, with alternating directions and seamless duplicated tracks.
- The mobile hero uses the original `hero-tunnel-mobile.webp` artwork with separate top and bottom crops.

## Background behavior

The repository contains the original mobile tunnel image and extracted CSS, but not the wide source page canvas/shader implementation. Wide screens now use a static landscape presentation of that same source image; portrait screens retain the original top-and-bottom image treatment. The wide image does not animate like the live Three.js canvas.

The Astro production build completes successfully.

## Auth app directory

Implemented the selected category-tab and compact app-matrix direction in the `/auth` directory only. The existing auth page header, page title, provider search, and suggestion logos remain in place. Each app entry uses a Composio app-logo asset, hairline box borders, and short connection-method tags; full guide titles remain available as search data.

- Desktop viewport (1418×828): 3 columns.
- Tablet viewport (768×1024): 2 columns.
- Mobile viewport (390×844): 1 column; category tabs scroll horizontally.
- Search check: a generic Slack search shows both OAuth methods; the exact customer-owned OAuth guide title maps to its matching guide route.
- Category check: Productivity shows 18 providers and includes Notion.
- Logo check: 0 failed logo images across 63 app entries.
- Console check after reload: no browser errors; toolkit catalog request returns 200.
