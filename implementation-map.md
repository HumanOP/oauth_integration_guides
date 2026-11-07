# Reference implementation map

The local page uses the public page's rendered markup and two linked production stylesheets. The blue Firewall announcement element is omitted; the announcement offset variable is set to `0px`, so the page starts at the top without leaving a blank banner-sized gap. Root-relative asset and navigation URLs in the copied markup point to `composio.dev`.

## Source layout and assets

- Header, desktop and mobile navigation, title, article, contents/share rail, footer link groups, image URLs, inline SVG icons, and footer mark come from the inspected page DOM. The newsletter section and code-block copy button are included from the hydrated public DOM because those elements are added after the initial server markup.
- Stylesheets are `/_next/static/css/937ca983e0208160.css` and `/_next/static/css/915e46a69cbd5be9.css`; they provide the original tokens, typography, responsive utilities, and component rules. Geist Sans, Geist Sans italic, and JetBrains Mono assets are preloaded from the same public site.
- The page uses the original nine Framer article images and the original Composio logo assets. Article images are ordinary images in the reference DOM; no lightbox is added.
- The header is inset at desktop and full width below 1024px. The desktop article/contents grid begins at 1024px; the contents rail is hidden below that breakpoint. The source's `md` breakpoint is 768px.
- The mobile header opens a scrollable navigation panel. Products, Solutions, and Resources accordions use the original nested markup and remain independently expandable.

## Local interaction code

`app.js` restores the behavior that depended on the original page's client runtime: it copies the hidden server-rendered desktop menu templates into their original popover frames, opens/closes desktop menus, expands mobile accordions, toggles the mobile menu icon, hides/reveals the fixed header while scrolling, tracks the active contents link, and handles article code and share-link copy buttons. The source's own menu templates, icons, descriptions, widths, and styles are reused. Newsletter submission is kept local and does not post visitor data to the public service.

## Validation

The built-in browser was set to the requested 1466×827, 855×827, and 390×844 viewports. The source page and local page were compared at each size; comparisons account for the 36px banner omitted locally. Header, title, article, typography, note wrapping, tablet rail breakpoint, mobile menu, and footer were checked. At 1466px the article and newsletter geometry match the source after the 36px banner offset; the mobile footer and code-copy control also match. The desktop Products popover matched the source at 1466px (same 868px width and position, with a subpixel height rounded up locally).
