# Guide generation backend

A Node 24 API and sequential worker share a local SQLite database and the monorepo on this Mac. The Composio toolkit slug is the provider ID. Every user request gets a separate record and joins the provider's active job when there is one.

The worker generates into the gitignored `backend/.local/guide-jobs/<job-id>/output/<slug>/` and runs the deterministic validator. Codex receives the guide contract in its prompt and runs in that job workspace with `workspace-write`; its process gets an explicit runtime-only environment allowlist, not backend `.env` credentials. A candidate that passes is validated and fingerprinted again, then placed in an isolated local clone on a `new-guide/<slug>-<job-id>` branch based on the configured GitHub base branch. Only the candidate MDX and referenced images are copied into their frontend paths. The worker commits and pushes through the GitHub App, opens a PR, and attempts to merge the unchanged PR automatically; GitHub branch rules and required checks still apply. `draft: false` is set as the publishing transformation after validation. The ignored job workspace is removed after the PR is created and recorded. Failed workspaces remain for investigation. There is no manual review or approval step in the workflow.

## Setup

Run `npm ci`, then run `npm start` and `npm run worker` separately from this directory. The commands load `backend/.local/.env` if it exists; shell variables take precedence. Use one worker host and one shared browser profile. Keep SQLite and workspaces on a persistent local filesystem.

- `COMPOSIO_API_KEY` — Composio project API key with toolkit read access.
- `GITHUB_APP_ID`, `GITHUB_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_OWNER`, `GITHUB_REPO` — installed GitHub App credentials and target repository. Private key is PEM text; literal `\n` is accepted. Grant Contents and Pull requests read/write. The worker needs access to Git, the GitHub remote, Codex, and the configured research/browser tools.
- `GITHUB_BASE_BRANCH` — PR and local branch base, defaults to `main`. It must contain the frontend guide directory. The backend refuses to publish if it does not.
- `GUIDE_PUBLIC_BASE` — guide-site origin, defaults to `https://composio.divyanshu.site`. `GUIDE_JOB_BASE_URL` optionally provides the job link prefix in PR descriptions.
- `GUIDE_CORS_ORIGINS` — comma-separated permitted frontend origins. Defaults to Astro on localhost port 4321 and the guide-site origin.
- `GUIDE_DB`, `GUIDE_WORK_DIR`, `CODEX_BIN`, `HOST`, `PORT` — optional paths and listener overrides. The API defaults to `127.0.0.1:3001`.

The API checks the local monorepo's `frontend/src/content/guides/` files, matching canonical IDs or exact provider names in guide titles, before creating a new job. This assumes the checkout represents published content; unmerged local changes, external merges, aliases, and deployment lag require reconciliation. The database also remembers jobs merged by this worker. There is no separate hosted published-guide index. The local checkout is never switched or modified by the worker's publishing branch. Keep the checkout's published-guide view synchronized with the deployed branch; the worker does not automatically update the user's checkout.

## API and catalog

`POST /v1/resolve` accepts `{ "input": "Canva" }`; `POST /v1/requests` accepts `{ "providerId": "canva" }`; `GET /v1/jobs/<id>` returns public job status. The public API supports standard requests only; callers cannot request retries or revisions. The frontend request page uses the local API in development; for a deployed frontend set `PUBLIC_GUIDE_API_BASE` to the public HTTPS API origin at build time.

The API currently limits each client address to 60 provider resolutions per minute and 5 guide requests per hour. It returns HTTP `429` with a `Retry-After` header when a limit is reached, and the request page displays the wait time. These counters are held in API-process memory and reset when the server restarts; they are suitable for this single-process Mac test server, not a multi-instance deployment.

`npm run catalog:sync` fetches the native toolkit list using `COMPOSIO_API_KEY` and atomically writes `frontend/src/assets/data/toolkits.json`. `npm run catalog:watch` repeats hourly; `GUIDE_CATALOG_INTERVAL_MS` changes the interval (minimum 60000 ms), and `GUIDE_CATALOG_PATH` changes the destination. A failed refresh leaves the previous catalog intact. A deployed static site does not receive changes until the site's build/deployment pipeline runs.

## Recovery and limitations

An expired worker lease marks the job failed and pauses the queue because a browser process may still be alive. Stop the old worker and browser and investigate before manually requeueing a failed job. Validation records a fingerprint; changed files cannot use an earlier validation result. If a local branch already exists from an interrupted publication, inspect it before retrying. Do not delete a workspace before its PR exists and is recorded. A changed PR head is never merged by the worker.

The deterministic validator does not certify screenshot privacy, layout, research accuracy, or every link and structural requirement. These limitations remain unresolved before production use. The GitHub App, branch rules, Codex/browser environment, local checkout, and Cloudflare build/deployment must be configured and verified in an end-to-end test. The current worker considers a merged PR published without verifying Cloudflare deployment. Protect the public API with TLS, rate limits, and suitable access controls. Codex's process environment is allowlisted, but the configured CLI home and MCP tools remain part of its runtime and should be reviewed; research pages are untrusted, so restrict the worker's network access appropriately.
