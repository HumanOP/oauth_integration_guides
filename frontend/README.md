# Frontend

Astro static site for the OAuth guide directory and published provider guide pages. Provider content lives in `src/content/guides/`; shared shell, article components, styles, and assets live under `src/`.

The authoring format is defined in [`../packages/guide-contract/v1/`](../packages/guide-contract/v1/). The contract currently describes expected frontmatter, supported article components, and the location of screenshots when a reviewed guide is added here.

## Generated and temporary files

Published guides are durable source files: each guide is an MDX file in `src/content/guides/` plus only the screenshots it references under `src/assets/images/article/`. They are committed through the backend's GitHub pull request and are not removed by backend job cleanup. Draft MDX, unused screenshots, Codex logs, and the per-job Git clone stay in the backend's ignored job workspace and are cleaned there; see [`../backend/README.md`](../backend/README.md#workspace-and-generated-artifact-cleanup).

`src/assets/data/toolkits.json` is a generated but tracked catalog snapshot. Catalog sync replaces it atomically and removes only its temporary sibling file; a failed refresh preserves the previous catalog. `node_modules/`, `.astro/`, and `dist/` are local/build outputs covered by `.gitignore`, not guide artifacts.

## Run locally

From the repository root:

```sh
cd frontend
npm install
npm run dev
```

Open <http://localhost:4321/> for the Canva reference page or <http://localhost:4321/auth/canva> for its provider route.

## Build and preview

From the repository root:

```sh
cd frontend
npm run build
npm run preview
```

For Cloudflare Pages, set the project root directory to `frontend`, the build command to `npm run build`, and the build output directory to `dist`.
