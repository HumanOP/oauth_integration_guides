# Guide Output Contract

This package is the shared, versioned interface between guide generation and the published Astro site. The backend should use it when instructing and checking the guide authoring agent. The frontend publishing workflow should use the same version when checking a candidate guide before it is merged.

## Versions

- `v1/` defines the current guide frontmatter, MDX, and annotated SVG screenshot layout. Version 1 is updated in place for the screenshot pipeline because no historical jobs or in-flight drafts need the earlier PNG format.
- For future incompatible changes, make a new versioned directory and keep old versions available while jobs created under them are active.

## Package contents

- `v1/guide-frontmatter.schema.json` — machine-readable schema for guide frontmatter.
- `v1/AGENT_INSTRUCTIONS.md` — agent entrypoint, context map, output format, and validation workflow.
- `v1/guide-spec.yaml` — research workflow and reader-facing guide requirements.
- `v1/EDITORIAL_DECISIONS.md` — historical rationale; the agent contract does not depend on this file.
- `v1/example/guide.mdx` — minimal example in the format used by the current frontend.
- `v1/setup-plan.schema.json` — canonical structured input for estimated setup time and optional permission review comparisons.
- `v1/example/setup-plan.mdx` — shared setup plan example with timeline and permission review projections.

The agent returns `guide.mdx` with inline `GuideImage` declarations and an `images/` directory containing only referenced annotated SVGs. After screenshot annotation, the backend builds the walkthrough and its TOC entry from those declarations. The player uses the Canva design: an “Interactive Walkthrough” intro over the first screenshot with a 40% dim overlay; shared images, when declared, play before a route-choice screen; selecting a primary route continues through that route's images. A single primary route has a sequential player with no choice. If a safe capture cannot be made for a required action, the candidate must report a blocker and must not be published. Raw Playwright PNGs and DOM measurement records stay under the temporary job capture directory and are deleted after annotation. Every setup timeline or permission review uses `setup-plan.schema.json`, so both views share one MDX data object. Agents render it through `SetupPlan`; timeline bars and permission tables are not separately authored. Each primary method's numbered actions must match its non-provider setup-plan items one for one, including number and title. The timeline may visually group adjacent same-actor items, but its tooltip retains each item as a separate row. Secondary alternatives do not become timeline or walkthrough paths. The backend checks those counts and titles deterministically, along with images and section references. Agents do not create `.ts` files. The backend performs deterministic contract validation, screenshot annotation, and walkthrough generation before validation.
