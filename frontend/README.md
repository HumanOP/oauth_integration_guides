# Frontend

Astro static site for the OAuth guide directory and published provider guide pages. Provider content lives in `src/content/guides/`; shared shell, article components, styles, and assets live under `src/`.

The authoring format is defined in [`../packages/guide-contract/v1/`](../packages/guide-contract/v1/). The contract currently describes expected frontmatter, supported article components, and the location of screenshots when a reviewed guide is added here.

## Run locally

From the repository root:

```sh
cd frontend
npm install
npm run dev
```

Open <http://localhost:4321/> for the Canva reference page or <http://localhost:4321/auth/canva/> for its provider route.

## Build and preview

From the repository root:

```sh
cd frontend
npm run build
npm run preview
```

For Cloudflare Pages, set the project root directory to `frontend`, the build command to `npm run build`, and the build output directory to `dist`.
