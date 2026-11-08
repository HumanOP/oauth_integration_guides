# Canva auth page replica

## Run locally

From this directory, start a static HTTP server:

```sh
python3 -m http.server 5173
```

Open <http://localhost:5173/>. The page's stylesheets, fonts, and image assets are stored under `assets/`; no external static asset host is required to render it.

## Repository structure

- `index.html` — copied page structure, with the Firewall announcement omitted.
- `app.js` — page interactions recreated from the live reference.
- `assets/css/` — the two pinned production stylesheets, with their URLs rewritten to local assets.
- `assets/fonts/` — font files referenced by those stylesheets.
- `assets/images/` — article images, Composio marks, navigation icons, and the stylesheet background image.
- `assets/sources.json` — original public source URL, byte size, and SHA-256 for each vendored asset.

The CSS bundle filenames correspond to Composio deployment `dpl_4YTxM4ZTx5Dvcukah5zGpptXy3Pg`. To refresh or compare a vendored asset, use its source URL and checksum in `assets/sources.json`, then recheck the page at the target viewport sizes.

Navigation destinations and the newsletter submission endpoint intentionally remain remote. The repository's MIT license applies to project code; third-party fonts, marks, and images retain their respective owners' terms.
