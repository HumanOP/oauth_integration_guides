# OAuth Integration Guides

Monorepo for the public guide website and the separate guide-generation service.

## Applications and shared format

- [`frontend/`](frontend/README.md) — Astro static site containing the auth directory, published guide pages, shared UI, and guide assets. Deploy this directory to Cloudflare Pages. Build command: `npm run build`; output directory: `dist`.
- [`backend/`](backend/README.md) — isolated home for the guide-generation API and workers. Deploy this service independently (for example, on AWS EC2 or Render). It should not include or bundle the frontend's published guide library.
- [`packages/guide-contract/`](packages/guide-contract/README.md) — versioned guide output format shared by the authoring agent, backend validation, and frontend publishing checks.

The frontend remains statically available when the backend is unavailable. After a guide is generated and reviewed, the publishing workflow adds its MDX and images to `frontend/`; merging that change triggers the static deployment.

## Local frontend development

```sh
cd frontend
npm install
npm run dev
```

Frontend and backend deployments use separate roots and dependency installations. The backend should query a small published-guide index and fetch or publish only requested guide artifacts; it should not copy the complete frontend guide library into its runtime image.
