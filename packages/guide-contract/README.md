# Guide Output Contract

This package is the shared, versioned interface between guide generation and the published Astro site. The backend should use it when instructing and checking the guide authoring agent. The frontend publishing workflow should use the same version when checking a candidate guide before it is merged.

## Versions

- `v1/` defines the current guide frontmatter and the required MDX and screenshot layout.
- Make a new versioned directory for an incompatible output change. Keep old versions available while drafts created under them are being reviewed.

## Package contents

- `v1/guide-frontmatter.schema.json` — machine-readable schema for guide frontmatter.
- `v1/AGENT_INSTRUCTIONS.md` — authoring instructions, including the content structure and spacing contract for consistent section and component rhythm.
- `v1/EDITORIAL_DECISIONS.md` — rationale behind the guide structure and reader-facing rules, including the nine template answers and 18 Canva annotations that shaped them.
- `v1/example/guide.mdx` — minimal example in the format used by the current frontend.
- `v1/setup-plan.schema.json` — canonical structured input for estimated setup time and optional permission review comparisons.
- `v1/example/setup-plan.mdx` — shared setup plan example with timeline and permission review projections.

The agent returns the same `guide.mdx` and `images/` package whether or not it includes a setup plan. Every setup timeline or permission review uses `setup-plan.schema.json`, so both views share one MDX data object. Agents render it through `SetupPlan`; timeline bars and permission tables are not separately authored. Agents do not create `.ts` files. Automated contract validation and backend integration remain separate implementation work.
