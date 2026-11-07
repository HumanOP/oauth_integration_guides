# Reference implementation map

## Observed structure and behavior

- The page has a dark shell, fixed inset header, title band, article with a right contents/share rail on desktop, and a multi-part footer. The blue Firewall announcement is intentionally omitted.
- At 855 px, the header switches to a menu button. The menu has independently expandable Products, Solutions, and Resources sections; Products and Solutions contain two-column groups, icons, and descriptions. Sign-up, login, Docs, and social links follow the groups. Multiple groups remain open together.
- The article uses a large balanced title, read time, introductory copy, section headings, paragraphs, a blue-accent note, ordered lists, a callback URL with copy control, and nine inline screenshots from `framerusercontent.com`. Clicking an image opens a blurred, dark preview with an ESC close control.
- On desktop, the article is a two-column layout with a sticky contents/share rail. After scrolling, the rail displays the article title above Contents and keeps Share below it. At 855 px, the rail is hidden and share controls are placed after the article.
- The footer has a CTA, split newsletter area, six groups (Products, Resources, Solutions, For Agents, Customers, Company), and a final social/copyright/Composio symbol row. The groups display six columns on desktop, three at tablet, and two on narrow mobile.

## Observed visual tokens

- Geist Sans and JetBrains Mono are used. The dark canvas is approximately `#0f0f0f`, panel surfaces `#1e1e1e`, foreground white, with low-contrast white dividers and secondary text. The desktop content shell is about 1240 px wide. Header/menu and footer breakpoints are around 1024 px and 600 px based on visible behavior.
- The opening title and article layout were compared at 1280×720. At 855×827, the responsive menu, article imagery, and paragraph/list spacing were compared. Footer columns and bottom mark were also compared in the live browser.

## Limits of direct inspection

- The in-app browser exposes rendered DOM accessibility structure and screenshots but did not provide computed-style or stylesheet inspection. A `view-source:` navigation was blocked by the browser’s URL policy, so no alternate route to source inspection was used. Font sizes, colors, and spacing beyond visible comparisons remain approximate.
- Direct live-page comparison at the requested 1466×827 and 390×844 viewports is still outstanding. Local responsive layouts were previously previewed at those widths, but that does not establish a same-size live comparison.
