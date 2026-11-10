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

## Quality requirements

- Keep all provider-specific article content in `guide.mdx`; do not edit shared components or styles.
- Ensure all links and heading IDs work, and every table-of-contents entry has a matching heading.
- Use meaningful screenshot alt text. Crop captures to the relevant UI and remove credentials, tokens, personal data, and unrelated browser chrome.
- Return no fabricated steps or credentials. Mark uncertain provider behavior for human review instead of guessing.

The consuming workflow must validate frontmatter against `guide-frontmatter.schema.json`, compile the MDX, verify local image references exist, and confirm the TOC IDs match the rendered headings before publication. The contract files define these checks; the validator itself is a separate implementation task.
