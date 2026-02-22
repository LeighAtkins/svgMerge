# svgMerge
Using Paper.js to edit SVGs and measurement-guide assets.

Interactive SVG viewer and editor for measurement-guide assets.

This project lets you browse a large SVG catalog, inspect/edit measurement callouts, and export updated SVGs.

## Features

- Browse SVG files from `openpaint-measurement-guides/measurement-guides`
- Search and switch files quickly
- Toggle grid and invert viewer colors
- Edit mode with:
  - Select/move whole elements or groups
  - Anchor mode for line/polyline endpoint dragging
  - Optional snap-to-grid
  - Undo/redo and per-element reset
- Paste raw SVG text directly in the sidebar and load instantly
- Export edited SVG files

## Project Structure

- `index.html` - main UI layout
- `styles.css` - app and editor styling
- `script.js` - viewer state, file loading, measurement inputs, UI wiring
- `editor-paper.js` - overlay-only editor interactions (selection + anchor editing)
- `server.py` - lightweight local HTTP server with `/api/svgs`
- `fixtures/` - small regression SVG fixtures

## Getting Started

### Requirements

- Python 3.10+
- A modern browser (Chrome/Edge/Firefox)

### Run locally

```bash
python3 server.py
```

Open:

```text
http://localhost:3000
```

## Editing Workflow

1. Select a file from the left sidebar.
2. Click `Edit Mode` in the editor panel.
3. Use:
   - `Select` to move selected element/group
   - `Anchor` to drag line/polyline endpoints
4. Click `Export` to download `<name>_edited.svg`.

## Paste SVG Workflow

1. In the left sidebar, paste SVG markup in the paste panel.
2. Optionally provide a filename.
3. Click `Add Pasted SVG`.
4. The SVG is added to the file list and opened immediately.

Note: pasted SVGs are in-memory for the current session.

## Git

Initialize and push (if needed):

```bash
git init
git branch -m main
git remote add origin <your-repo-url>
git push -u origin main
```

## Troubleshooting

- If endpoint drag does not trigger, zoom in and click closer to endpoint handles.
- If stale UI appears after many quick switches, hard refresh (`Ctrl+Shift+R`).
- `favicon.ico` 404 logs are harmless unless you explicitly add that asset.
