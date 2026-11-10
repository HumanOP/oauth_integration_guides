# Guide Output Contract

This package is the shared, versioned interface between guide generation and the published Astro site. The backend should use it when instructing and checking the guide authoring agent. The frontend publishing workflow should use the same version when checking a candidate guide before it is merged.

## Versions

- `v1/` defines the current guide frontmatter and the required MDX and screenshot layout.
- Make a new versioned directory for an incompatible output change. Keep old versions available while drafts created under them are being reviewed.

## Package contents

- `v1/guide-frontmatter.schema.json` — machine-readable schema for guide frontmatter.
- `v1/AGENT_INSTRUCTIONS.md` — instructions supplied to the authoring agent.
- `v1/EDITORIAL_DECISIONS.md` — rationale behind the guide structure and reader-facing rules, including the nine template answers and 18 Canva annotations that shaped them.
- `v1/example/guide.mdx` — minimal example in the format used by the current frontend.

This package defines the format; it does not yet implement an MDX/YAML validator or connect the backend to the generator.
