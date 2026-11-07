# Reference implementation map

## Observed structure and behavior

- The page has a dark shell, fixed inset header that hides while scrolling down and returns on upward scroll, a title band, article with a right contents/share rail on desktop, and a multi-part footer. The blue Firewall announcement is intentionally omitted.
- At the `lg` breakpoint (1024 px), the header switches to a three-line menu button. Products, Solutions, and Resources are independent accordions and can remain open together. The Products accordion has Use, Build, and Features groups, each rendered in a two-column grid. Product entries use 16 px inline SVG icons when present, 14 px JetBrains Mono labels, and 13 px Geist descriptions limited to two lines. Each entry has 16 px horizontal and 12 px vertical padding; the group labels are 11 px mono with 12/16/4 px top/line/bottom spacing. The mobile menu uses 8 px between top-level groups and 16 px top inset after its divider.
- The article uses a large balanced title, read time, introductory copy, section headings, paragraphs, a blue-accent note, ordered lists, a callback URL with copy control, and nine inline screenshots from `framerusercontent.com`. Clicking an image opens a blurred, dark preview with an ESC close control.
- On desktop, the article is a two-column layout with a sticky contents/share rail. After scrolling, the rail displays the article title above Contents and keeps Share below it. At 855 px, the rail is hidden and share controls are placed after the article.
- The footer has a CTA, split newsletter area, six groups (Products, Resources, Solutions, For Agents, Customers, Company), and a final social/copyright/Composio symbol row. The groups display six columns on desktop, three at tablet, and two on narrow mobile.
- Footer resource links preserve the reference's tracking destination for Docs (`?cta_placement=footer-docs`). The other footer labels and social destinations were checked against the live accessibility tree.

## Observed visual tokens

- Geist Sans and JetBrains Mono are used. The dark canvas is approximately `#0f0f0f`, panel surfaces `#1e1e1e`, foreground white, with low-contrast white dividers and secondary text. The desktop content shell is about 1240 px wide. Header/menu and footer breakpoints are around 1024 px and 600 px based on visible behavior.
- The public article stylesheet defines prose at 18 px/28 px, heading 2 at 26.4 px/33 px with -0.02em tracking, inline code in JetBrains Mono at .85em with a white/8 background, and links at `#60a5fa` in dark mode. The title is balanced at 48 px on narrow screens and 72 px from the medium breakpoint. At desktop the article grid is a flexible content column plus a 320 px rail with a 96 px gap.
- Public server-rendered menu markup and icons were inspected from `https://composio.dev/auth/canva`. Its linked CSS assets are `/_next/static/css/937ca983e0208160.css` and `/_next/static/css/915e46a69cbd5be9.css`. The mobile Products icons in the local page now reuse the reference's inline SVG path data rather than Unicode substitutes.
- Fresh side-by-side screenshots at 1280×720 show the title, opening article, contents/share rail, footer link groups, social row, and bottom Composio mark aligned after accounting for the 36 px announcement banner omitted locally. The live footer's Docs URL was also confirmed and matched locally. The Step 2 article anchor and header hide/reveal behavior were compared at the same viewport.

## Limits of direct inspection

- The in-app browser exposes rendered DOM accessibility structure and screenshots but does not expose computed-style inspection or viewport overrides through its available controls. The public server-rendered DOM and linked CSS assets were fetched directly to verify actual component markup and utility rules. Same-size live/local screenshot comparison at 1466×827, 855×827, and 390×844 is still outstanding; the available in-app viewport is 1280×720. Runtime computed styles could not be queried.
