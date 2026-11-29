# OAuth Integration Guides

Monorepo for the public guide website and the separate guide-generation service.

## Applications and shared format

- [`frontend/`](frontend/README.md) — Astro static site containing the auth directory, published guide pages, shared UI, and guide assets. Deploy this directory to Cloudflare Pages. Build command: `npm run build`; output directory: `dist`.
- [`backend/`](backend/README.md) — guide-generation API and worker. The worker can run browser-backed and text-only jobs in parallel. Deploy the service independently while keeping the monorepo checkout available.
- [`packages/guide-contract/`](packages/guide-contract/README.md) — versioned guide output format shared by the authoring agent, backend validation, and frontend publishing checks.
- [`packages/screenshot-capture-system/`](packages/screenshot-capture-system/README.md) — deterministic SVG annotation builder used between Playwright captures and guide validation.

The frontend remains statically available when the backend is unavailable. Validated guides are published through GitHub PRs and Cloudflare Pages. In parallel mode, the backend confirms the edition at its live URL before returning it to the waiting page. Temporary candidates, Codex logs, and publishing clones live under the backend's ignored `.local/guide-jobs/` directory. See [Parallel guide generation](backend/README.md#parallel-guide-generation) for rollout and operator controls.

## Local frontend development

```sh
cd frontend
npm install
npm run dev
```

Frontend and backend deployments use separate roots and dependency installations. The backend should query a small published-guide index and fetch or publish only requested guide artifacts; it should not copy the complete frontend guide library into its runtime image.
