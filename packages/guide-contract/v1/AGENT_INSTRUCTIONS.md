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

Use normal Markdown/MDX for paragraphs, links, ordered and unordered lists, emphasis, and headings. Use the existing article components for special blocks:

```mdx
import Note from "../../components/ArticleBlocks/Note.astro"
import CodeBlock from "../../components/ArticleBlocks/CodeBlock.astro"
import GuideImage from "../../components/ArticleBlocks/GuideImage.astro"
```

- Notes: `<Note text="..." />` (optional `label` prop defaults to `NOTE:`).
- Copyable code or URL blocks: `<CodeBlock code="..." />`.
- Screenshots: `<GuideImage src="/images/article/<slug>/<filename>.png" alt="Useful description" />`.

Keep image paths and filenames stable and descriptive. Do not embed screenshots as data URLs or use remote image URLs. Each referenced screenshot must be included in the returned `images/` directory. The publisher maps those files to `frontend/src/assets/images/article/<slug>/`, which is served at `/images/article/<slug>/` by the current Astro configuration.

## Guide structure and reader-facing style

The reasoning behind these choices, including the nine template decisions and the 18 Canva annotations that refined them, is recorded in [`EDITORIAL_DECISIONS.md`](./EDITORIAL_DECISIONS.md). Use that record to preserve intent when applying the template to another provider; the provider-specific examples there are not universal requirements.

- Preserve the provider guide's existing title unless the requester explicitly asks to change it. Keep the opening short; use `readTime` for reading length instead of adding a long summary block, so the reader reaches the setup quickly.
- When an interactive walkthrough is present, keep it as a distinct section after the short introduction. If there are multiple supported setup methods, keep common walkthrough steps before a method choice and branch into method-specific steps only when the shared walkthrough component supports it. Do not move the walkthrough into one method's article section.
- Place `Before you start` after the walkthrough. Include only prerequisites that can block the setup, stated plainly with the next practical action. Avoid reassurance or status language such as “confirmed prerequisite,” “unverified,” or “account-specific” when it does not help the reader act; these labels can make routine setup sound uncertain.
- Add a setup-path selector only when multiple methods are confirmed for the provider. Show it once; its controls must jump to complete in-page method sections, not external destinations. Do not add repeated “switch methods” prompts in downstream sections; the selector is a single entry point into the chosen route.
- Keep each path's steps in a predictable order: provider setup, Composio configuration, account connection, and verification when useful. Troubleshooting, verification, and production guidance are optional sections; include them only when they resolve a real provider-specific decision or blocker.
- Keep instructions concise and developer-facing. Do not expose agent task language or boilerplate labels such as “Who,” “Effort,” “Evidence,” or “Done when”; that metadata reads like an agent prompt instead of a guide. Use a short visual cue naming the actor (for example, “Developer or developer-managed agent”); identify the account owner for consent when that differs. Put success confirmation in the instruction itself, and include effort or approval timing only beside the step where it matters and when supported by evidence.
- Link sources beside the claims or actions they support. Do not add a generic sources, review-notes, or research-paper section, including a collapsed source dump; detached references can leave the reader unsure which claim they support. Keep assumptions and unresolved source uncertainty in internal review; omit unsupported timing claims and avoid uncertainty labels in reader-facing copy.
- Do not add lines about work that can continue during a wait unless that advice is useful for the specific blocker. Avoid repeating a prerequisite or approval caveat in multiple sections.
- Mention security limits at the action where they matter, such as keeping client secrets server-side and granting only the permissions the user intends.

## Quality requirements

- Keep all provider-specific article content in `guide.mdx`; do not edit shared components or styles.
- Ensure all links and heading IDs work, and every table-of-contents entry has a matching heading.
- Use meaningful screenshot alt text. Crop captures to the relevant UI and remove credentials, tokens, personal data, and unrelated browser chrome.
- Return no fabricated steps or credentials. Flag uncertain provider behavior for internal human review instead of guessing or adding public-facing uncertainty labels.

The consuming workflow must validate frontmatter against `guide-frontmatter.schema.json`, compile the MDX, verify local image references exist, and confirm the TOC IDs match the rendered headings before publication. The contract files define these checks; the validator itself is a separate implementation task.
