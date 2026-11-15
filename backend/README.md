# Guide generation backend

A Node 24 API and sequential worker share a local SQLite database and the monorepo on this Mac. The Composio toolkit slug is the provider ID. Every user request gets a separate record and joins the provider's active job when there is one.

The worker generates into the gitignored `backend/.local/guide-jobs/<job-id>/output/<slug>/` and runs the deterministic validator. Codex receives the guide contract in its prompt and runs in that job workspace with `workspace-write`; its process gets an explicit runtime-only environment allowlist, not backend `.env` credentials. Every public job status includes its current progress, a safe failure reason, and a Codex invocation/input manifest. Codex JSONL output and stderr are captured in a bounded log in the job workspace. A candidate that passes is validated and fingerprinted again, then placed in an isolated local clone on a `new-guide/<slug>-<job-id>` branch based on the configured GitHub base branch. Only the candidate MDX and referenced images are copied into their frontend paths. The worker commits and pushes through the GitHub App, opens a PR, and attempts to merge the unchanged PR automatically; GitHub branch rules and required checks still apply. `draft: false` is set as the publishing transformation after validation. There is no manual review or approval step in the workflow.

### Runtime status and logs

The API logs accepted requests and logs a job the first time it observes each state through `GET /v1/jobs/<id>`. The worker logs generation, validation, publication, and terminal failure phases. API and worker terminal lines are prefixed with an ISO 8601 UTC timestamp so events can be correlated across processes. A browser status-poll failure is logged in the browser developer console with its error type/status while the page keeps customer-facing text generic. If ngrok shows the request `POST` but no `/v1/jobs/<id>` `GET`, the browser did not deliver the poll to the API; if the `GET` appears, compare its HTTP response with the API state. API and worker processes must be restarted after code changes.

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

`POST /v1/resolve` accepts `{ "input": "Canva" }`; `POST /v1/requests` accepts `{ "providerId": "canva" }`; `GET /v1/jobs/<id>` returns public job status, progress, execution manifest, and safe failure information. Canonical IDs already present in `frontend/src/assets/data/toolkits.json` are resolved locally for requests and status-to-guide lookups; only free-form or uncatalogued inputs need a live Composio lookup. This keeps normal guide submissions independent of Composio network availability. The earlier Discord 503 occurred before job creation because the request handler made a live Composio catalog call and that outbound connection timed out; the later 200 created a job, which then failed separately because Playwright's shared browser profile was in use. Requests join an active provider job. After a normal generation or validation failure, another request creates a fresh job ID and workspace; there is no per-provider retry cap. The API still limits each client address to five requests per hour. A worker lease expiration or a failed job with an existing PR returns `409` pending investigation; for an expired lease, stop the old worker/browser first because a process may still be alive. The frontend keeps retrying temporary status-poll failures and offers another request after a failed attempt. The frontend request page uses the local API in development; for a deployed frontend set `PUBLIC_GUIDE_API_BASE` to the public HTTPS API origin at build time.

The API currently limits each client address to 60 provider resolutions per minute and 5 guide requests per hour. It returns HTTP `429` with a `Retry-After` header when a limit is reached, and the request page displays the wait time. These counters are held in API-process memory and reset when the server restarts; they are suitable for this single-process Mac test server, not a multi-instance deployment.

`npm run catalog:sync` fetches the native toolkit list using `COMPOSIO_API_KEY` and atomically writes `frontend/src/assets/data/toolkits.json`. `npm run catalog:watch` repeats hourly; `GUIDE_CATALOG_INTERVAL_MS` changes the interval (minimum 60000 ms), and `GUIDE_CATALOG_PATH` changes the destination. A failed refresh leaves the previous catalog intact. A deployed static site does not receive changes until the site's build/deployment pipeline runs.

## Workspace and generated-artifact cleanup

The worker owns cleanup of `backend/.local/guide-jobs/`. It runs cleanup when the worker starts and then hourly while the worker is running:

- A successful job workspace is removed immediately after its branch and PR are safely recorded in SQLite. This removes the draft, Codex log, per-job local frontend clone, and any leftover job files; the remote branch/PR and the merged frontend guide are retained.
- A failed job workspace is kept for 7 days for debugging. If the job has a PR number, it is kept for 30 days so the changed or closed PR can be investigated.
- A job folder with no corresponding SQLite job row is removed after it is at least 24 hours old.
- Active job folders are never age-cleaned. The worker lease and single-worker queue control their lifetime.
- The Codex JSONL log is capped at 1 MiB. The temporary Git askpass helper is removed in a `finally` block after the local publishing attempt, including failed attempts. The local Git clone is inside the job folder so the same success/retention cleanup applies to it.

If the worker is stopped, scheduled workspace cleanup pauses too. Restart it to resume cleanup. This cleanup only removes job workspace folders. It does not delete SQLite job/request history, `backend/.local/.env`, the SQLite database, the tracked frontend toolkit catalog, or files in an open/merged GitHub PR. Job and request rows currently have no retention policy, so the database can grow over time. Successful guide MDX and referenced images are durable frontend source and are not cleanup targets. The catalog sync script separately removes its temporary sibling file after atomic replacement; it retains the previous catalog if refresh fails.

## Recovery and limitations

An expired worker lease marks the job failed and pauses queue processing because an old browser process may still be alive. Stop the old worker and browser and investigate before retrying. A normal failed generation/validation job does not block a fresh request. A failed job with an existing PR is also protected from automatic retry until the PR is investigated. Validation records a fingerprint; changed files cannot use an earlier validation result. A changed PR head is never merged by the worker.

The deterministic validator does not certify screenshot privacy, layout, research accuracy, or every link and structural requirement. These limitations remain unresolved before production use. The GitHub App, branch rules, Codex/browser environment, local checkout, and Cloudflare build/deployment must be configured and verified in an end-to-end test. The current worker considers a merged PR published without verifying Cloudflare deployment. Protect the public API with TLS, rate limits, and suitable access controls. Codex's process environment is allowlisted, but the configured CLI home and MCP tools remain part of its runtime and should be reviewed; research pages are untrusted, so restrict the worker's network access appropriately.
