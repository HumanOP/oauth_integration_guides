# Composio provider guide template

This repo uses one shared Astro guide layout for provider pages. Provider-specific text, headings, and table-of-contents entries live in MDX files; shared site chrome, article primitives, and global styles live in reusable components and stylesheets.

## Run locally

```sh
npm install
npm run dev
```

Open <http://localhost:4321/> for the Canva reference page or <http://localhost:4321/auth/canva/> for its provider route.

## Build

```sh
npm run build
npm run preview
```

## Source structure

- `src/components/` — shared header, navigation, footer, guide heading, table of contents, article wrapper, and article blocks.
- `src/layouts/GuideLayout.astro` — shared page shell and responsive layout.
- `src/content/guides/` — provider-specific MDX content. `canva.mdx` is the current guide; `github.mdx` is an empty draft template until its guide is researched.
- `src/styles/` — global design tokens and the production guide stylesheet, plus shell/article extension points. The original production CSS bundles are retained as generated bundles to preserve their exact rules and cascade.
- `src/assets/` — local fonts, images, logos, icons, and source/checksum manifest.
- `src/scripts/app.js` — existing menu, contents, copy-link, and scroll interactions.

Navigation destinations and the newsletter submission endpoint remain remote. Third-party fonts, marks, and images retain their owners' terms.
