# Guide authoring agent — contract v1

Create a provider-specific authentication guide for the provider and slug in the job brief. Follow the ordered research and content instructions in `guide-spec.yaml`.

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
2. Turn supported findings into the guide and setup plan. Use the spec's `capture_and_classify` policy and the capture procedure below.
3. Write the draft and manifest at the job paths. Use the existing components and shared styles. Leave site shell files, stylesheets, TypeScript files, and duplicate drafts out of the candidate.

## Browser observations and retries

- Reuse the latest tool result when it shows the current page state and the next target. Take a fresh snapshot or inspect the relevant part of the page when the target or outcome is unclear, or the page has changed since the last observation.
- If an action fails or times out, first check whether it took effect. Before repeating a click, submit, save, or create action, verify that it did not already succeed. If it did, continue from the resulting state.
- Retry the action once when the current evidence points to a specific fix, such as a fresh element reference, a unique selector, the correct frame, or a specific loading condition to wait for. If the corrected attempt fails, stop that approach and continue the unaffected work. Revisit it only when new evidence supports a different approach.
- If `capture_step` reports a missing or ambiguous target, inspect the current page and correct the selector before retrying. The tool already waits for the target and scrolls it into view.
- At a confirmed access gate that prevents progress, stop attempting that browser path. Record the blocker and follow the guide specification for safe screenshot alternatives and documenting the remaining steps from sources.

## Screenshot capture workflow

Use the configured Playwright MCP for navigation and exploration. Use ordinary snapshots and evaluations to inspect pages. Use the ordered route trace as the capture checklist, including the starting dashboard, the control that opens a dialog, and meaningful intermediate states in both products. A generic account chooser or other prompt used solely to navigate does not need a guide capture.

1. Once the current page shows a safe image for a named guide step, call Playwright `capture_step` with a unique `step` ID, a verified unique CSS `selector`, and an optional `label`. The tool brings the target into view, then saves the measurement and a 1600×900 CSS-scale PNG together. Omit the selector for a guide image with no annotation target.
2. Add the receipt's relative `record` and `screenshot` paths to `.capture-manifest.json` at the job workspace root. Follow the staged `.capture-manifest.example.json` and map the pair to `output/<slug>/images/<step>.svg` with the annotation title, text, and mode. Use `mode: "none"` for a capture with no target. Use only successful receipts. Follow the spec for external screenshot fallback. Record provenance separately in the job handoff and never create a live capture receipt for an external image.

## MDX and publishing contract

Set `authMethods` to the methods the guide explains, including managed OAuth if it has setup instructions on the page. The directory uses these labels to describe the guide. A passing mention of another method does not qualify.

Start `guide.mdx` with frontmatter matching `guide-frontmatter.schema.json`; use the supplied `order`, `destination: internal`, and `draft: true`. Preserve a supplied guide title unless the brief explicitly requests a title change. When writing a title, use “How to connect [provider app name] to Composio with [primary authentication method].” Use the provider's display name and a short reader-facing name for each primary method the guide teaches. Join alternative primary methods with “or.” Estimate `readTime` at 200 words per minute of reader-facing article prose. Exclude code, raw URLs, setup durations, and provider waits. Round up to a whole minute, with a minimum of one. The publisher sets `draft: false` for publication. Give every article `h2` and every major method-level `h3` selected for the TOC a stable kebab-case ID.

Use the shared `GuideStep`, `Note`, `CodeBlock`, `GuideImage`, and `SetupPlan` components. Give each `GuideImage` literal `src`, `alt`, and `walkthroughTitle` props. Pass snippets to `CodeBlock` through its string `code` prop. For multiline code, use the template literal shown in `example/guide.mdx` and escape any backslashes, backticks, or interpolation markers that are part of the snippet. Keep the snippet inside its numbered step. Follow `content.article_order` in the spec for walkthrough metadata and image coverage. Reference images as `/images/article/<slug>/<filename>.svg`. The backend generates the SVGs, player, and player TOC entry. It enables the heading-based sidebar. The shared walkthrough renders the same three-icon legend below the player on every guide. The publisher maps the referenced SVGs to `frontend/src/assets/images/article/<slug>/`.

Wrap each top-level `h2` and its content in `section.guide-content-section` with a matching `aria-labelledby`. Group consecutive steps in `<div className="guide-step-list">`. Give each `GuideStep` a literal kebab-case `id`, a `title` in the form `Step 1: Action`, and an `actor`. The component supplies the shared title, role icon, spacing, and alignment. Keep step-specific code, images, source links, and access notes with the action they support. Place a stage transition after that stage's last step.

- **Primary route:** Use the default `GuideStep` variant for every numbered action. Its body uses the shared dropdown. Put the instruction in the default slot, with the title and role visible when the body is closed.
- **Secondary route:** Use `variant="secondary"` for its numbered actions, and choose each step's disclosure layout for its content. Keep a short, standalone instruction fully visible with no toggle. When supporting details qualify—an instructional screenshot, a multiline example, or a separate conditional series—keep the action and prerequisites visible and put those details in one `<div slot="details">` toggle. Steps in the same route may mix visible instructions and collapsed details. Keep required commands and values visible.
- **Role:** Use `actor="agent"` and `kind: "agent"` for work within an authorized agent's delegated access. Use `actor="manual"` and `kind: "manual"` for an action that actually requires a person, such as a physical MFA prompt, identity check, or a consent decision reserved for the connecting user. When an agent can prepare the action but a person must complete a gate, give the gate its own step when it is separable. Keep agent and manual as the two active-work categories in new guides. Use `actor="review"` only when the action triggers provider review. Classify the submission by its actual actor in the setup plan and record the elapsed provider wait separately.

Use the shared type scale: 16px body, 20px step title, 24px subsection, 32px section, and 48px page title. Use the shared 4px/8px spacing tokens through the existing components. Keep spacing, styles, and disclosure controls in the renderer.

Follow `content.article_order` for draft TOC entries and stage hierarchy. Keep step IDs available for deep links from the procedure.

Declare one schema-valid `setupPlan` object and pass it to the shared `SetupPlan` views `timeline` and `permission-review` as applicable. Follow the spec's `content.timing_and_permissions` for placement and timing rules. See `example/setup-plan.mdx` for the MDX.

Keep guide MDX declarative. Leave walkthrough and sidebar metadata to the backend. The walkthrough renders the legend. Import only the shared article components, use literal content and props, and reference `setupPlan` only through the `SetupPlan` component's `plan` prop.

The shared layout controls gaps between blocks. Components control their internal spacing. Keep related step text, nested lists, media, and notes together with the existing markup so the shared styles apply smaller gaps within a group and larger gaps between sections.

Supply content and assets to the shared player, timeline, and article controls. The player supplies its opening overlay, stable media frame, arrow navigation, bottom title and progress, and interactive modal. Keep the default image fit unless a different supported fit preserves the relevant content. The timeline supplies actor colors and hover/focus details. The article supplies share controls and copy feedback. Use these behaviors through the shared renderer and report shared rendering defects in the handoff.

If the frontend renderer is accessible, inspect desktop and 320px, 390px, and 595px widths. In the job handoff, record the actual viewport width in pixels, whether the document overflows horizontally, and whether instructional media is framed and legible. Check each width separately. Intentional scrolling belongs inside its widget. Mark each check you cannot perform as skipped and explain why. The consuming workflow must validate schemas, compile MDX, check local assets, verify section/TOC IDs and setup-plan cross-references, and check the shared section/step layout before publication.


## Route and actor classification

- Apply `research.route_selection` and `content.article_order` in the spec when choosing routes and mapping them to `setupPlan.paths`, written sections, and walkthrough branches.
- During a merge or revision, check that every complete written method has a visible estimate and a chooser entry. Reuse matching route screenshots. Use a written-only chooser entry only when the route has no usable screenshots. Include the estimate for that route. Keep those links on the chooser slide and omit the written-setup navigation row beneath the player in both modes.
- Use `kind: "agent"` for portal navigation, approved form entry, accepting required setup agreements under delegated authority, selecting scopes within that authority, registering callbacks, configuring an Auth Config, or running safe verification when an authorized agent can do the work. UI clicks and capture access failures during authoring do not establish a human requirement. Use `kind: "manual"` when a person must act, such as making an access decision reserved for a person, completing account-owner sign-in, MFA/OTP, identity checks, agreements that expressly require a specific person, granting end-user consent, or handling credentials through a person-only transfer. Name the specific human requirement in the instruction. Split separately actionable human gates from agent preparation and continuation. Use `kind: "provider"` only for an external decision or wait.

## Deterministic validation and repair

- Before handoff, check that the MDX parses and the guide matches the schemas. Check heading IDs, TOC order, route and anchor targets, numbered steps against the setup plan, and image references against the capture manifest. Check that repeated references to the same screenshot agree on the action shown, walkthrough title, and actor. Use distinct matching captures for different actions or screen states. If a matching capture is unavailable, follow the screenshot fallback and record the gap.
- When the backend reports a deterministic error, use its stage, error code, file, and location to find the authored source of the mismatch. Check every occurrence of the affected ID, path, or value. Fix the source and its dependent references together, preserve valid work, and recheck the affected rules before handing the draft back for validation. For example, repair a stale anchor in the heading, TOC, and any links that reference it. The backend regenerates the walkthrough from the authored guide and images.
- Use the existing evidence to resolve authoring and metadata errors. Reopen the browser only when the correction requires a different screen or fresh evidence. An unavailable screen is an evidence gap handled by the capture policy. A fixable markup or reference error stays in the repair flow.

## Draft handoff

1. Read the chosen route as a first-time developer with the player skipped and the permission reference collapsed. At each stage, check that the draft identifies the screen, action, value or state needed for the next step, and how to recognize success. Follow the written route through its verification check.
2. Check that access notes tell the reader what they need to proceed. Walk the capture sequence from each product's entry point to verification. Check that the preceding screen explains how the reader reaches each dialog or form, titles match what the images show, and written steps bridge any missing states. Check that each manual action names the human requirement and each review cue explains the corresponding wait.
3. Check the draft against the schemas and opening layout, match the numbered steps to the setup plan, and trace each `GuideImage` to a successful capture in the manifest. Apply the guide specification to missing captures. If the renderer is available, check that multiline code blocks copy with their indentation and line breaks intact.
4. Review each numbered step for one action. Split it when actions cross products, require a separate security or permission decision, or have distinct success states. Keep tightly coupled interactions together only when they complete one action and the handoff is explicit. Update the matching setup-plan items and capture references after splitting.
5. Report material blockers and skipped checks with reasons. Record responsive results per tested width in the job handoff. Fix detected page overflow or broken media framing and recheck affected widths after a layout or media repair. If you cannot finish because a defect remains, write `.guide-blocked.json` at the job workspace root with `{"code":"PAGE_OVERFLOW","viewportWidth":390}` or use `BROKEN_MEDIA_FRAMING`. Use `{"code":"REQUIRED_ACCESS_UNAVAILABLE"}` only if missing access prevents a compliant draft after following the spec's fallback rules. A terminal handoff ends candidate review. Keep the blocked draft outside the output path and leave the browser open for worker cleanup. Report skipped checks and ordinary screenshot limitations through the usual handoff.
