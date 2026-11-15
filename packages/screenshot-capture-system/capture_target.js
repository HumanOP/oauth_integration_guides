// Run this function with Playwright MCP browser_evaluate at 1600x900.
// Replace TARGET_SELECTOR with one unique CSS selector, or leave it empty for
// a screenshot with no annotation (for example, an intermediary page).
async () => {
  const WIDTH = 1600;
  const HEIGHT = 900;
  const TARGET_SELECTOR = "__TARGET_SELECTOR__";
  const TARGET_LABEL = "__TARGET_LABEL__";

  if (innerWidth !== WIDTH || innerHeight !== HEIGHT) {
    throw new Error(`Expected ${WIDTH}x${HEIGHT}, got ${innerWidth}x${innerHeight}`);
  }

  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  const result = {
    schema_version: 1,
    capture_contract: "screenshot-v1",
    title: document.title,
    url: location.href,
    viewport: { width: WIDTH, height: HEIGHT },
    target: null
  };

  if (!TARGET_SELECTOR) return result;

  let matches;
  try {
    matches = [...document.querySelectorAll(TARGET_SELECTOR)];
  } catch (error) {
    throw new Error(`Invalid target selector: ${TARGET_SELECTOR}: ${error.message}`);
  }
  if (matches.length !== 1) {
    throw new Error(`Target selector must match exactly one element; found ${matches.length}: ${TARGET_SELECTOR}`);
  }

  const target = matches[0];
  const elementRect = target.getBoundingClientRect();
  const style = getComputedStyle(target);
  if (style.display === "none" || style.visibility === "hidden") {
    throw new Error(`Target is not visibly present in the screenshot viewport: ${TARGET_SELECTOR}`);
  }

  // Text inputs are often borderless children inside a padded, bordered field
  // wrapper. Prefer that nearest visible frame for annotation geometry, while
  // preserving the input itself as the actionable selector in the record.
  const hasVisibleBorder = element => {
    const s = getComputedStyle(element);
    return ["Top", "Right", "Bottom", "Left"].some(side => {
      const width = parseFloat(s[`border${side}Width`]) || 0;
      const borderStyle = s[`border${side}Style`];
      const color = s[`border${side}Color`];
      const transparent = /rgba\([^)]*,\s*0(?:\.0+)?\s*\)$/.test(color);
      return width > 0 && borderStyle !== "none" && borderStyle !== "hidden" && !transparent;
    });
  };
  let frame = target;
  let frameLevels = 0;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) && !hasVisibleBorder(target)) {
    let ancestor = target.parentElement;
    for (let level = 1; ancestor && level <= 5; level++, ancestor = ancestor.parentElement) {
      const candidate = ancestor.getBoundingClientRect();
      const leftPad = elementRect.left - candidate.left;
      const rightPad = candidate.right - elementRect.right;
      const topPad = elementRect.top - candidate.top;
      const bottomPad = candidate.bottom - elementRect.bottom;
      const maxHorizontalPad = Math.max(40, elementRect.width * 0.15);
      const maxVerticalPad = Math.max(24, elementRect.height * 0.5);
      const containsControl = leftPad >= -1 && rightPad >= -1 && topPad >= -1 && bottomPad >= -1;
      const isTightFrame = leftPad <= maxHorizontalPad && rightPad <= maxHorizontalPad &&
        topPad <= maxVerticalPad && bottomPad <= maxVerticalPad;
      if (containsControl && isTightFrame && hasVisibleBorder(ancestor)) {
        frame = ancestor;
        frameLevels = level;
        break;
      }
    }
  }

  const rect = frame.getBoundingClientRect();
  const x = Math.max(0, rect.left);
  const y = Math.max(0, rect.top);
  const right = Math.min(WIDTH, rect.right);
  const bottom = Math.min(HEIGHT, rect.bottom);
  if (right - x < 2 || bottom - y < 2) {
    throw new Error(`Target is not visibly present in the screenshot viewport: ${TARGET_SELECTOR}`);
  }

  // Record a compact map of visible content so the offline SVG builder can
  // put its note card in open space without re-querying the browser or
  // performing a full-resolution image analysis on future captures.
  const layoutSelector = [
    "h1", "h2", "h3", "h4", "p", "li", "a", "button", "input", "textarea", "select", "label",
    "img", "video", "canvas", "svg", "iframe", "[role=button]", "[role=link]", "[role=tab]",
    "[role=combobox]", "[role=checkbox]", "[role=radio]", "[role=switch]", "[role=menuitem]"
  ].join(",");
  const layoutRegions = [];
  for (const element of document.querySelectorAll(layoutSelector)) {
    if (element === target || target.contains(element)) continue;
    const rect = element.getBoundingClientRect();
    const computed = getComputedStyle(element);
    if (computed.display === "none" || computed.visibility === "hidden" || Number(computed.opacity) < 0.05) continue;
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    const right = Math.min(WIDTH, rect.right), bottom = Math.min(HEIGHT, rect.bottom);
    if (right - left < 12 || bottom - top < 8) continue;
    const tag = element.tagName.toLowerCase();
    const role = element.getAttribute("role") || "";
    const kind = /^(img|video|canvas|svg|iframe)$/.test(tag) ? "media" :
      (/^(a|button|input|textarea|select)$/.test(tag) || ["button", "link", "tab", "combobox", "checkbox", "radio", "switch", "menuitem"].includes(role) ? "control" : "text");
    layoutRegions.push({ x: left, y: top, width: right - left, height: bottom - top, kind });
    if (layoutRegions.length >= 240) break;
  }

  const role = target.getAttribute("role") || "";
  const isControl = /^(BUTTON|INPUT|TEXTAREA|SELECT|SUMMARY)$/.test(target.tagName) ||
    target.isContentEditable ||
    ["button", "tab", "combobox", "option", "checkbox", "radio", "switch", "menuitem"].includes(role) ||
    (target.tagName === "A" && target.hasAttribute("href"));
  const kind = isControl ? "control" : (target.innerText || target.textContent || "").trim() ? "content" : "element";
  const label = TARGET_LABEL || target.getAttribute("aria-label") || target.getAttribute("placeholder") ||
    target.getAttribute("title") || target.innerText?.trim().replace(/\s+/g, " ").slice(0, 120) ||
    target.getAttribute("alt") || target.tagName.toLowerCase();

  // Keep the occupancy map at record level for the SVG builder's placement
  // scorer. The nested copy remains for compatibility with earlier records.
  result.layout_regions = layoutRegions;
  result.target = {
    selector: TARGET_SELECTOR,
    label,
    tag: target.tagName.toLowerCase(),
    role,
    kind,
    bbox: { x, y, width: right - x, height: bottom - y },
    element_bbox: { x: elementRect.x, y: elementRect.y, width: elementRect.width, height: elementRect.height },
    bbox_source: frame === target ? "action-element" : `visible-border-ancestor:${frame.tagName.toLowerCase()}:${frameLevels}`,
    clipped: x !== rect.left || y !== rect.top || right !== rect.right || bottom !== rect.bottom,
    layout_regions: layoutRegions
  };
  return result;
}
