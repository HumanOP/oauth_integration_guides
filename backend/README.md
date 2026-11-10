# Guide Generation Backend

This directory is the independent service boundary for guide requests, browser automation, draft artifacts, verification, and review/publishing workflows.

Backend runtime and deployment configuration belong here. Keep this service's dependencies and deployment root separate from `frontend/` so deploying or running the backend does not require installing, bundling, or downloading the published MDX guides and screenshots.

## Guide generation and publishing

Use [`packages/guide-contract/v1/`](../packages/guide-contract/v1/) as the authoritative format when prompting the authoring agent and validating its output. The authoring instructions describe the returned MDX and screenshot package; the JSON Schema defines required guide frontmatter.

The backend should use a small published-guide index (provider slug, title, and public URL) to decide whether a guide already exists. It should fetch that index rather than cloning the frontend repository or copying its full asset library into the server image.

New guides should remain drafts until verified and reviewed. Once approved, the publishing workflow adds the guide MDX and screenshots to `frontend/src/content/guides/` and `frontend/src/assets/images/article/<slug>/`, then opens a pull request. Merging the approved change triggers the static frontend deployment. Published guides are served by the frontend CDN independently of backend availability.

No backend runtime has been selected or implemented yet. Keep its eventual API, worker, storage, and deployment configuration within this directory.
