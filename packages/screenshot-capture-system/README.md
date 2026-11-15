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

The worker runs the builder after the agent finishes. Codex should not run the builder or copy raw PNGs into `output/<slug>/images/`.

## Output and assets

- `capture_target.js` — Playwright MCP DOM target and viewport measurement helper.
- `build_screenshot_capture.py` — standalone SVG builder and validator.
- `manifest.example.json` — capture manifest template.
- `assets/fonts/` — Caveat variable font, measured glyph metrics, and SIL Open Font License.

The renderer is deterministic. The callout placement scores DOM occupancy and screenshot edge density; it chooses a clear route when possible and omits the arrow when no suitable path fits. Text and SVG attributes are escaped, and the screenshot and font are embedded as data URIs.
