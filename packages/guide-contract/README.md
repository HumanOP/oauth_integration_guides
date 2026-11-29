# Guide Output Contract

This package is the shared, versioned interface between guide generation and the published Astro site. The backend should use it when instructing and checking the guide authoring agent. The frontend publishing workflow should use the same version when checking a candidate guide before it is merged.

## Versions

- `v1/` defines the current guide frontmatter, MDX, and annotated SVG screenshot layout. Version 1 is updated in place for the screenshot pipeline because no historical jobs or in-flight drafts need the earlier PNG format.
- For future incompatible changes, make a new versioned directory and keep old versions available while jobs created under them are active.

## Package contents

- `v1/guide-frontmatter.schema.json` — machine-readable schema for guide frontmatter.
- `v1/AGENT_INSTRUCTIONS.md` — agent entrypoint, context map, output format, and validation workflow.
- `v1/guide-spec.yaml` — research workflow and reader-facing guide requirements.
- `v1/example/guide.mdx` — Canva layout example in the authored draft format, with illustrative SVG paths. The local `/guide-contract-preview` page uses the published Canva content and assets to show the rendered layout.
- `v1/setup-plan.schema.json` — canonical structured input for estimated setup time and optional permission review comparisons.
- `v1/example/setup-plan.mdx` — shared setup plan example with timeline and permission review projections.

The spec organizes the procedure into `research` (what to investigate and how to source it) and `content` (article order, writing, and timing). Browser and capture instructions live under `research`. Visual presentation rules live in `content.article_order` under `walkthrough`. The backend selects research and article sections by ID for the text-only job handoff.

The agent returns draft MDX with inline `GuideImage` declarations and a capture manifest. The backend renders the referenced SVGs, builds the walkthrough and its TOC entry, and validates the package. Follow the spec for screenshot limitations and player coverage. The published page uses the shared renderer for the player, sharing controls, typography, and spacing.

The timeline and permission comparison share one `setupPlan` defined by the schema. Each complete route's numbered actions match its non-provider timeline items one for one, including number and title. Grouped timeline segments retain a tooltip row for each underlying action. The timeline chooser links to primary routes when there is more than one. The walkthrough chooser includes every complete route when it offers a choice.

## Shared renderer decisions

- The player uses an opening state with its title centered over the first screenshot on a 40% black overlay. Keep the largest screenshot's aspect ratio across slides. Fit screenshots without stretching or obscuring instructions and use a dark matte for empty space. Keep the same active player in the centered modal with a blurred backdrop. Article screenshots outside the player use the regular image preview.
- Keep the screenshot itself undimmed during normal navigation. Use compact translucent chevrons, a centered title on a 70% black bottom overlay, and a progress bar along the bottom edge. Animate the progress fill independently of slide changes. Use the title and progress as the indicators. Keep step lists and numeric counters out of the player. The intended behavior is to hide unavailable arrows at the ends. The current component renders them disabled.
- Keep timeline segments compact and round the outer ends. Size segments from compressed duration midpoints. Use deep blue for agent work, sky blue for manual work, and striped charcoal for provider waits. Show step details on hover or keyboard focus with one row per action. Keep duration labels off the bars and scaling details out of the tooltip.
- Let share controls wrap on narrow screens. Keep copy feedback local to its button and show success after the copy succeeds. Preserve the in-page destination in share links and keep credentials out of them. During copy-link success, remove the icon and its space while keeping the label width stable.
