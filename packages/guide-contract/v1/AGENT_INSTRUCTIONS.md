# Guide Authoring Instructions — Contract v1

Generate a provider-specific article that can be added to the existing Astro guide site. Follow the requested research and browser-capture task separately; this contract controls only the files and structure you return.

## Return exactly this package shape

```text
<slug>/
  guide.mdx
  images/
    <screenshot-name>.png
```

Use a lowercase kebab-case provider slug. Return only the article and its screenshots. Do not recreate the site shell, header, footer, navigation, stylesheets, or page layout.

## Frontmatter

`guide.mdx` must begin with YAML frontmatter matching `guide-frontmatter.schema.json`. The intake workflow supplies `order`; set `destination: internal` and `draft: true` on a new candidate. Keep `draft: true` until a reviewer approves publication. The publisher sets it to `false` when merging the approved guide.

The `toc` list must match the article's `<h2>` sections in order. Give every `<h2>` an explicit `id` matching its corresponding `toc.id`. Use short, readable lowercase kebab-case IDs.

## MDX content

The article renderer is `GuideLayout.astro` + `Article.astro`; reusable article blocks live in `frontend/src/components/ArticleBlocks/`. Shared guide content rules live in `frontend/src/styles/guide.css`, and design tokens are scoped to `.guide-page`. `frontend/src/styles/site-bundle.css` is the pinned production shell/utility bundle: do not edit it for guide content or spacing.

Use normal Markdown/MDX for paragraphs, links, ordered and unordered lists, emphasis, and headings. Use the existing article components for special blocks:

```mdx
import Note from "../../components/ArticleBlocks/Note.astro"
import CodeBlock from "../../components/ArticleBlocks/CodeBlock.astro"
import GuideImage from "../../components/ArticleBlocks/GuideImage.astro"
import SetupPlan from "../../components/ArticleBlocks/SetupPlan.astro"
```

- Notes: `<Note text="..." />` (optional `label` prop defaults to `NOTE:`).
- Copyable code or URL blocks: `<CodeBlock code="..." />`.
- Screenshots: `<GuideImage src="/images/article/<slug>/<filename>.png" alt="Useful description" />`.

Keep image paths and filenames stable and descriptive. Do not embed screenshots as data URLs or use remote image URLs. Each referenced screenshot must be included in the returned `images/` directory. The publisher maps those files to `frontend/src/assets/images/article/<slug>/`, which is served at `/images/article/<slug>/` by the current Astro configuration.

## Content structure and spacing

The shared guide template owns the vertical space between content blocks. Components own only the spacing between their internal parts. Do not add spacer paragraphs, `<br>` elements, inline margins, padding, or one-off spacing classes to tune a guide.

- Wrap each top-level `<h2>` section and its content in `<section className="guide-content-section" aria-labelledby="...">`. The heading ID must match `aria-labelledby`.
- Put each numbered procedure step in its own `<section className="guide-step-section" aria-labelledby="...">`. Keep that step's explanation, lists, screenshots, code, and actor note inside the section.
- Use `<div className="guide-step__details">` only to group closely related instructions within one step, such as an ordered list. Do not use it to create space around a component.
- Keep blocks in their semantic order. The template supplies the gaps between headings, paragraphs, lists, steps, and components; do not insert empty elements to increase a gap.
- Embedded components such as `SetupPlan`, `InteractiveWalkthrough`, `GuideImage`, `CodeBlock`, and `Note` must not need an outer margin from guide MDX. Their internal spacing is component-owned; the surrounding section or article stack supplies the space before and after them.
- Before returning a guide, inspect the rendered page at desktop and narrow widths. Check that each heading is visually grouped with the content it introduces, list items remain grouped, each step reads as one unit, and embedded widgets do not create an extra gap on top of their parent section's gap.
- Shared guide grids are shrink-safe by default: every structural grid uses a `minmax(0, 1fr)` track and `min-inline-size: 0` on the grid and its direct children. Do not add ad hoc grid wrappers in MDX; extend the shared template classes in `guide.css` when a new structural wrapper is needed.
- At narrow widths, the document itself must not overflow horizontally. Keep intentional horizontal scrolling inside the specific widget that needs it (for example, a code block or timeline track); never use body-level clipping or scrolling to conceal a wide guide section.
- Check document width against viewport width at 320px, 390px, and 595px, then inspect the permission cards, code blocks, images, and timeline at those widths. Any remaining scrollable overflow must belong to a named widget with its own visible/usable scroll area.

### Canonical type and spacing scales

Use the shared `frontend/src/styles/guide.css` tokens; do not choose local font sizes or vertical margins in guide MDX.

- Type sizes: micro 12px, caption 14px, body 16px, step heading 20px, subsection heading 24px, section heading 32px, page title 48px. Body line height is 1.55.
- Spacing tokens are multiples of 4px, with 8px increments at larger values: 4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 64, 80, and 96px.
- Article blocks and the contents inside a step use 16px. Related list items use 8px. A numbered step or top-level section begins 40px after its sibling. Inside a content section, a subsection heading uses a 24px start margin; combined with the 16px section-stack gap, that gives 40px before the heading. Its content begins 16px after the heading.
- Widgets own their internal spacing and may use 4px, 8px, or 12px gaps. Their outer spacing comes from the article or section stack.
- Do not add spacer paragraphs, `<br>` elements, inline margin/padding, or one-off spacing classes. Do not add a second margin to a component already placed in a section stack.

## Shared setup plan and permission review

For new guides, define one `setupPlan` object in `guide.mdx` and validate it against `setup-plan.schema.json`. Render that same object in both locations with the shared `SetupPlan` component:

```mdx
<SetupPlan plan={setupPlan} view="timeline" />
<SetupPlan plan={setupPlan} view="permission-review" />
```

Put the timeline view in “Before you start.” Put the permission-review view inside the step where readers choose or review permissions. The two views are projections of one data object: never hand-author a second table or copy an approval duration into a separate timeline estimate.

- Add one path per genuinely distinct setup method, including managed OAuth, API keys, or other methods only when that guide supports them. One path needs no chooser links. The shared timeline layout adapts to one or many paths.
- Render path-navigation buttons only for multiple primary methods, and link each to its matching guide section. Present a secondary alternative as a short linked suggestion, not an equal-weight path button.
- Each timed step records its number, concise title, owner (`agent`, `manual`, or `provider`), estimate, dependency, and parallel work. Each estimate includes a range, unit, active or elapsed mode, evidence, confidence, assumptions, and sources. Use a sourced estimate or a clearly identified model estimate; do not invent provider commitments.
- A step whose duration is derived from a permission review uses `reviewEstimateRef` with the permission review's ID instead of duplicating an estimate. The review model explicitly defines its aggregation rule, units, evidence, assumptions, and sources. The component derives the timeline wait from the per-permission estimates and rejects missing or path-inapplicable references.
- Add `permissionReview` only when permissions/scopes need comparison. Entries contain stable IDs, permission names, and plain-language descriptions. Add an impact level or approval estimate only when useful and supported. The approval column is hidden when no entries have estimates; rows with partial estimates are clearly marked.
- `appliesToPathIds` limits the review model to relevant paths. This prevents a public app review estimate from appearing to apply to a managed OAuth or API-key path.
- Add references in the review disclosure so readers can inspect where permission descriptions and estimates come from. State whether an estimate is provider-published, observed, or a planning model, and include the relevant caveat.
- If a guide has no meaningful duration estimates, omit the timeline view. If it has no permission model, omit the review view. If permissions exist but approval timing is unknown, show the permissions without an approval estimate rather than guessing.
- The shared review table owns its disclosure, source note, desktop table, and narrow-screen cards. Do not recreate or style the table in guide MDX.

Use only `setup-plan.schema.json` and the shared `SetupPlan` component for setup timing and permission comparison. Do not import or render the internal timeline-bar renderer directly. See `example/setup-plan.mdx` for the canonical pattern.

## Quality requirements

- Keep provider-specific content and data in `guide.mdx`. The template, shared components, and `guide.css` implement this contract; do not override them from an individual guide.
- Ensure all links and heading IDs work, and every table-of-contents entry has a matching heading.
- Use meaningful screenshot alt text. Crop captures to the relevant UI and remove credentials, tokens, personal data, and unrelated browser chrome.
- Return no fabricated steps or credentials. Mark uncertain provider behavior for human review instead of guessing.

The consuming workflow must validate frontmatter against `guide-frontmatter.schema.json`, validate setup data against `setup-plan.schema.json`, compile the MDX, verify local image references exist, confirm the TOC IDs match the rendered headings, and check that content sections and numbered steps follow this spacing contract before publication. Cross-reference validation must confirm each `reviewEstimateRef` resolves to a model applicable to that path. The contract files define these checks; automated layout validation remains a separate implementation task.
