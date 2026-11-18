# Guide authoring agent — contract v1

Create a provider-specific authentication guide for the provider and slug in the job brief. Follow the ordered research and content instructions in `guide-spec.yaml`. Do not depend on `EDITORIAL_DECISIONS.md`.

## Context map

The job brief supplies the provider, output paths, and browser lifecycle. This contract describes how to author the draft. The guide specification defines the research, evidence, and reader-facing requirements.

- `guide-spec.yaml`: authoritative research workflow and reader-facing guide requirements; read both parts for every job.
- `guide-frontmatter.schema.json`: validate the generated MDX frontmatter.
- `setup-plan.schema.json`: validate `setupPlan` when a timeline or permission comparison is used.
- `example/guide.mdx`: illustrative article structure and component usage; its provider facts and URLs are placeholders, not research evidence.
- `example/setup-plan.mdx`: illustrative setup-plan data and component projections; its timing figures are placeholders, not estimates to reuse.
- `frontend/src/components/ArticleBlocks/`, `frontend/src/layouts/GuideLayout.astro`, `frontend/src/components/Article.astro`, and `frontend/src/styles/guide.css`: renderer and shared component contracts. Reuse them; do not recreate the site shell or style individual guides.

## Job sequence

1. Follow the research steps in `guide-spec.yaml` for the provider and Composio. Keep research notes and original captures in the job workspace.
2. Turn supported findings into the guide and setup plan. Capture the guide steps as described below and apply the guide specification's blocker rule where needed.
3. Write the draft and manifest at the job paths. Use the existing components and shared styles. Leave site shell files, stylesheets, TypeScript files, and duplicate drafts out of the candidate.

## Browser observations and retries

- Reuse the latest tool result when it shows the current page state and the next target. Take a fresh snapshot or inspect the relevant part of the page when the target or outcome is unclear, or the page has changed since the last observation.
- If an action fails or times out, first check whether it took effect. Before repeating a click, submit, save, or create action, verify that it did not already succeed. If it did, continue from the resulting state.
- Retry the action once when the current evidence points to a specific fix, such as a fresh element reference, a unique selector, the correct frame, or a specific loading condition to wait for. If the corrected attempt fails, stop that approach and continue the unaffected work. Revisit it only when new evidence supports a different approach.
- If `capture_step` reports a missing or ambiguous target, inspect the current page and correct the selector before retrying. The tool already waits for the target and scrolls it into view.
- At a confirmed access gate that prevents progress, stop attempting that browser path. Record the blocker and follow the guide specification for safe screenshot alternatives and documenting the remaining steps from sources.

## Screenshot capture workflow

Use the configured Playwright MCP for navigation and exploration. Use ordinary snapshots and evaluations to inspect pages. An account chooser or other prompt used solely to navigate does not need a guide capture.

1. Once the current page shows a safe image for a named guide step, call Playwright `capture_step` with a unique `step` ID, a verified unique CSS `selector`, and an optional `label`. The tool brings the target into view, then saves the measurement and a 1600×900 CSS-scale PNG together. Omit the selector for a guide image with no annotation target.
2. Add the receipt's relative `record` and `screenshot` paths to `.capture-manifest.json` at the job workspace root. Follow the staged `.capture-manifest.example.json` and map the pair to `output/<slug>/images/<step>.svg` with the annotation title, text, and mode. Use `mode: "none"` for a capture with no target. Use only successful receipts.

## MDX and publishing contract

Start `guide.mdx` with frontmatter matching `guide-frontmatter.schema.json`; use the supplied `order`, `destination: internal`, and `draft: true`. The publisher sets `draft: false` for publication. Give each article `h2` a stable kebab-case ID.

Use the shared `Note`, `CodeBlock`, `GuideImage`, and `SetupPlan` components. Put each available `GuideImage` inside its matching step with `src`, `alt`, and `walkthroughTitle`. Reference images as `/images/article/<slug>/<filename>.svg` and follow the specification's walkthrough path rules. The backend generates the walkthrough and its TOC entry from the inline images. Leave the SVGs, the player, and its TOC entry to the backend. The publisher maps the referenced SVGs to `frontend/src/assets/images/article/<slug>/`.

Wrap each top-level `h2` and its content in `section.guide-content-section` with a matching `aria-labelledby`; wrap numbered procedure steps in `section.guide-step-section`. Keep each step's text, code, and actor cue together. Use `guide-step__details` only for related content inside a step. Let shared styles own spacing; do not add spacer elements, inline margins, or per-guide layout overrides.

Use anchored `h3` headings for stages inside a method's `h2` section. Link to those stages from the method introduction when stage links would help readers resume a long procedure. The global TOC follows the `h2` sections.

Use one schema-valid `setupPlan` object for timing and permission comparison. Place `<SetupPlan plan={setupPlan} view="timeline" />` in “Before you start” and, when relevant, `<SetupPlan plan={setupPlan} view="permission-review" />` where permissions are chosen. Refer to `example/setup-plan.mdx`; do not author a separate timeline, permission table, or duplicate review duration. Use `reviewEstimateRef` and path applicability when a provider wait derives from the permission model.

If the frontend renderer is accessible, inspect desktop and 320px, 390px, and 595px widths. The document must not overflow horizontally; intentional scrolling belongs inside its widget. If it is not accessible, report that the rendered checks were not performed and continue. The consuming workflow must validate schemas, compile MDX, check local assets, verify section/TOC IDs and setup-plan cross-references, and check the shared section/step layout before publication.


## Choose the main method and classify the actor

- Choose the primary method from the job's requested outcome and supported authentication options. Follow the guide specification for secondary suggestions.
- Keep `setupPlan.paths`, the written procedures, and the walkthrough in one-to-one agreement. Include only primary methods in those structures. Give every timeline path a `link.href` to its method's `h2` section.
- Split the procedure into small numbered steps, one user-visible action per step. Give each step the same number and title in the guide and its `setupPlan` item. Add a separate `kind: "provider"` item only for a genuine external review or waiting period; do not use it to replace an action step. The timeline may visually group adjacent items with the same actor into one colored segment, but its hover/focus tooltip must show every underlying action as a separate row. The automated validator checks the article against the individual `setupPlan` items, not the number of visible segments.
- Classify the action, not the whole method. Use `kind: "agent"` by default for work an authorized browser/API agent can finish in the available session: navigation, creating or editing app settings, entering non-secret values, choosing scopes, registering callbacks, configuring an Auth Config, saving, and safe verification. Use `kind: "manual"` only where a person must intervene or make a personal/security decision: account-owner sign-in when no authorized session can perform it, MFA/OTP, identity checks, accepting legal terms, approving OAuth consent, physical-device steps, or viewing/copying a secret where agent handling would expose it. If a flow contains both, split the agent action from the manual gate. Use `kind: "provider"` only for an external provider decision or wait. Never label a step manual merely because it happens in a browser or requires clicking a button.
- Keep the estimate honest: `active` is hands-on time for the named actor; `elapsed` is time spent waiting. Explain actual prerequisites and parallel work. Do not call a provider review an agent or manual action.

## Draft handoff

1. Read the chosen route as a first-time developer with the player skipped and the permission reference collapsed. At each stage, check that the draft identifies the screen, action, value or state needed for the next step, and how to recognize success. Follow the written route through its verification check.
2. Check that access notes tell the reader what they need to proceed. Check each walkthrough title against the action the image shows and check capture coverage against the stages covered in writing.
3. Check the draft against the schemas and opening layout, match the numbered steps to the setup plan, and trace each `GuideImage` to a successful capture in the manifest. Apply the guide specification to missing captures.
4. Report material blockers and checks you could not perform in the job handoff. Pass the draft back to the worker.
