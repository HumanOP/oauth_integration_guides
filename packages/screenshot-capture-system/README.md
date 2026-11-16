# Screenshot Capture System

This package turns a Playwright MCP PNG and its DOM measurement record into a single annotated SVG. The SVG embeds the original screenshot, callout, arrow, target treatment, font, and capture metadata. The frontend receives only these final SVGs.

The browser interaction stays in the guide generation run. `capture_target.js` measures the selected page element; `build_screenshot_capture.py` is a local, deterministic post-processing step that uses the Python 3.9+ standard library only.

## Job workspace contract

The backend stages the target helper and manifest example into each temporary job workspace. Codex saves raw captures and measurement records only under `.capture-tmp/`, and writes a `.capture-manifest.json` at the job workspace root. Manifest paths are relative to that root:

```text
.capture-manifest.json
.capture-tmp/
  capture_target.js
  records/step-01.json
  screenshots/step-01.png
output/<slug>/
  guide.mdx
  images/step-01.svg
```

The manifest points to the record and PNG in `.capture-tmp/`, then to the SVG’s final candidate path in `output/<slug>/images/`. After Codex exits, the backend validates the manifest and runs the builder before guide validation. The builder removes its listed records, PNGs, and manifest after successful output; the backend removes the temporary directory on both success and failure. Raw PNGs are never part of the candidate package or PR.

The candidate directory contains exactly `guide.mdx` and `images/`; `images/` contains only SVGs referenced by the guide. The publisher copies only those validated files into the frontend.

## Capture requirements

- Use Playwright MCP at **1600×900 CSS pixels** and take screenshots with `scale: "css"`.
- For every screenshot, measure one visible, unique DOM target with `capture_target.js`, then screenshot the same page state without interacting with or navigating the page between calls.
- Use a real button, input, link, tab, heading, or exact text section as the target. Never invent coordinates or highlight blank space. A transition with no target can use `mode: "none"`.
- `auto` applies the existing target highlight and page dimming, and places the note and arrow. Keep one primary target per screenshot.
- Include only screenshots that the guide references. Use matching `.svg` paths in the inline `GuideImage` and literal `InteractiveWalkthrough` data.

### Blocked guide steps

If a provider or account blocker prevents a safe, relevant capture, first try a safe preceding or consent screen with personal data hidden. If no suitable image is available, omit only that step's `GuideImage`, set the matching setup-plan step's `screenshotBlocker`, and add a `SCREENSHOT LIMITATION` note with the same text in the guide. The browser blocker limits what can be claimed as observed; it does not end the written procedure. Continue researching and documenting every remaining provider and Composio action through verification. Use current official provider documentation for provider actions and official Composio documentation for Composio actions. If official documentation is silent or unclear, use dated community/forum/Reddit reports as secondary evidence, label those claims as community-reported, and link them beside the instructions. Keep every other safe capture. Never fabricate a screen or imply it was observed. Each primary route still needs at least one safe screenshot for its generated walkthrough.

The worker runs the builder after the agent finishes. Codex should not run the builder or copy raw PNGs into `output/<slug>/images/`.

## Output and assets

- `capture_target.js` — Playwright MCP DOM target and viewport measurement helper.
- `build_screenshot_capture.py` — standalone SVG builder and validator.
- `manifest.example.json` — capture manifest template.
- `assets/fonts/` — Caveat variable font, measured glyph metrics, and SIL Open Font License.

The renderer is deterministic. The callout placement scores DOM occupancy and screenshot edge density; it chooses a clear route when possible and omits the arrow when no suitable path fits. Text and SVG attributes are escaped, and the screenshot and font are embedded as data URIs.
