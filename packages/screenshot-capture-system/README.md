# Screenshot Capture System

This package turns a Playwright MCP PNG and its DOM measurement record into a single annotated SVG. The SVG embeds the original screenshot, callout, arrow, target treatment, font, and capture metadata. The frontend receives only these final SVGs.

The browser interaction stays in the guide generation run. `capture_target.js` measures the selected page element; `build_screenshot_capture.py` is a local, deterministic post-processing step that uses the Python 3.9+ standard library only.

## JavaScript API and ownership

`index.js` is the reusable Node.js entry point (Node 24+, Python 3.9+, no npm dependencies). It locates the bundled Python builder and assets relative to this package, regardless of the caller's working directory. It has no backend imports and does not read MDX, provider slugs, or job state.

```js
import { buildCaptures } from './packages/screenshot-capture-system/index.js';

// The manifest lives directly in this workspace; its paths are workspace-relative.
await buildCaptures('/absolute/capture-workspace', 'captures.json', {
  keepIntermediates: true,
});
```

Exports:

- `readCaptureManifest(path)` parses manifest JSON and reports parse locations.
- `validateCaptureManifest(manifest)` validates screenshot-v1 structure, annotations, relative paths, and duplicate/conflicting paths.
- `preflightCaptures(workspace, captures)` checks measurement JSON, PNG headers/dimensions, and input/output paths, including symbolic links.
- `buildCaptures(workspace, manifestPath, options)` validates and builds SVGs. `options.manifest` can supply an already-parsed or filtered manifest. Errors include `code`, `file`, `correctable`, and parse `line`/`column` when available.
- `CaptureError` represents capture errors independently of the backend repair implementation.

The package accepts arbitrary workspace-relative capture paths such as `records/step.json`, `screens/step.png`, and `rendered/step.svg`. It requires the fixed screenshot-v1 viewport (1600×900), but does not impose a guide-specific capture limit or output layout.

With `keepIntermediates: false` (the default), a successful JavaScript build deletes only the manifest and its listed input records/PNGs. During repair, use `true` to keep those inputs. Builder failures remove declared partial SVG outputs and leave inputs available to the caller. The caller owns final failure disposal and directory cleanup; unrelated files are never part of package cleanup.

The guide backend adapter (`backend/src/screenshot-capture.js`) owns `.capture-tmp/` and `output/<slug>/images/` path rules, the 200-entry per-job capture manifest limit, guide image selection, clearing the candidate images directory, and temporary-job cleanup policy. The worker owns repair attempts and failure logging. The Python CLI remains available directly; its existing cleanup behavior is unchanged.

Run package tests independently with `npm test --prefix packages/screenshot-capture-system`.

## Job workspace contract

The backend stages the manifest example into each temporary job workspace. Codex calls `capture_step` to save raw captures and measurement records under `.capture-tmp/`, then writes a `.capture-manifest.json` at the job workspace root. Manifest paths are relative to that root:

```text
.capture-manifest.json
.capture-tmp/
  records/step-01.json
  screenshots/step-01.png
output/<slug>/
  guide.mdx
  images/step-01.svg
```

The manifest points to the record and PNG in `.capture-tmp/`, then to the SVG’s final candidate path in `output/<slug>/images/`. After each Codex authoring or repair turn, the backend adapter calls this package before walkthrough and guide validation. The worker keeps captures and the browser available during its bounded repair window, then removes temporary captures on success or final failure. Raw PNGs are never part of the candidate package or PR.

The candidate directory contains exactly `guide.mdx` and `images/`; `images/` contains only SVGs referenced by the guide. The publisher copies only those validated files into the frontend.

## Capture requirements

- Use Playwright MCP at **1600×900 CSS pixels** and take screenshots with `scale: "css"`.
- For guide screenshots, `capture_step` measures a unique DOM target and takes the PNG in the same Playwright call. Use ordinary snapshots for navigation.
- Use a real button, input, link, tab, heading, or exact text section as the target. Never invent coordinates or highlight blank space. A transition with no target can use `mode: "none"`.
- `auto` applies the existing target highlight and page dimming, and places the note and arrow. Keep one primary target per screenshot.
- Include only screenshots that the guide references. Use matching `.svg` paths in the inline `GuideImage` and literal `InteractiveWalkthrough` data.

### Blocked guide steps

If a provider or account blocker prevents a safe, relevant capture, first try a safe preceding or consent screen with personal data hidden. If no suitable image is available, omit only that step's `GuideImage`, set the matching setup-plan step's `screenshotBlocker`, and add a `SCREENSHOT LIMITATION` note with the same text in the guide. The browser blocker limits what can be claimed as observed; it does not end the written procedure. Continue researching and documenting every remaining provider and Composio action through verification. Use current official provider documentation for provider actions and official Composio documentation for Composio actions. If official documentation is silent or unclear, use dated community/forum/Reddit reports as secondary evidence, label those claims as community-reported, and link them beside the instructions. Keep every other safe capture. Never fabricate a screen or imply it was observed. Each primary route still needs at least one safe screenshot for its generated walkthrough.

The worker runs the builder after the agent finishes. Codex should not run the builder or copy raw PNGs into `output/<slug>/images/`.

## Output and assets

- `index.js` — JavaScript validation API, Python builder invocation, and capture error contract.
- `capture-step.js` — combined measurement and screenshot handler for guide jobs.
- `capture_target.js` — Playwright MCP DOM target and viewport measurement helper.
- `build_screenshot_capture.py` — standalone SVG builder and validator.
- `manifest.example.json` — capture manifest template.
- `assets/fonts/` — Caveat variable font, measured glyph metrics, and SIL Open Font License.

The renderer is deterministic. The callout placement scores DOM occupancy and screenshot edge density; it chooses a clear route when possible and omits the arrow when no suitable path fits. Text and SVG attributes are escaped, and the screenshot and font are embedded as data URIs.
