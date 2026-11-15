# OAuth Integration Guides

Monorepo for the public guide website and the separate guide-generation service.

## Applications and shared format

- [`frontend/`](frontend/README.md) — Astro static site containing the auth directory, published guide pages, shared UI, and guide assets. Deploy this directory to Cloudflare Pages. Build command: `npm run build`; output directory: `dist`.
- [`backend/`](backend/README.md) — guide-generation API and sequential worker. It reads the local monorepo's published guide files and writes candidates into gitignored `backend/.local/` workspaces. Deploy the service independently while keeping the monorepo checkout available.
- [`packages/guide-contract/`](packages/guide-contract/README.md) — versioned guide output format shared by the authoring agent, backend validation, and frontend publishing checks.
- [`packages/screenshot-capture-system/`](packages/screenshot-capture-system/README.md) — deterministic SVG annotation builder used between Playwright captures and guide validation.

The frontend remains statically available when the backend is unavailable. The backend uses the frontend files in this monorepo checkout to resolve published guides. After a guide passes automated checks, its MDX and referenced SVGs are added to a GitHub branch and pull request; merging that change triggers the static deployment. Temporary candidates, Codex logs, and per-job publishing clones live under the backend's ignored `.local/guide-jobs/` directory. The worker removes successful job folders after recording the PR and age-cleans failed/orphaned folders; see [`backend/README.md`](backend/README.md#workspace-and-generated-artifact-cleanup) for retention windows and what is kept.

## Local frontend development

```sh
cd frontend
npm install
npm run dev
```

Frontend and backend deployments use separate roots and dependency installations. The backend should query a small published-guide index and fetch or publish only requested guide artifacts; it should not copy the complete frontend guide library into its runtime image.
