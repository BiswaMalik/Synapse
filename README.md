# SynapseMind (Synapse)

Interactive neural knowledge map and spaced-repetition study application, available both as a standalone web app ([`index.html`](index.html)) and as an installable **Windows desktop app** powered by Electron.

## Highlights (`v1.2.0`)

### Premium Theme & Visual Craft (`v1.2.0`)
- **3 Curated Themes (`Obsidian`, `Midnight`, `Warm Ivory`):** Switch instantly from the toolbar theme toggle or the 3-swatch Theme Picker in Settings (with full light-mode canvas rendering and flash-free Obsidian startup chrome).
- **Frosted Glass Floating Docks & Vector Iconography:** Single-row frosted toolbar, paired zoom + HiDPI minimap dock, bespoke SVG icons, unified 4-column hairline metrics strip, left-accented active cards, and smooth modal animations.
- **Atmospheric Canvas & Forgetting Curve:** Grid-free radial canvas backdrop, symmetrically padded pill labels behind neuron titles/subtitles, label-aware Fit-to-Screen framing, and an upgraded full-width gradient SVG forgetting curve.

### Windows Desktop Pack
- **Single Windows Setup Installer (`SynapseMind-Setup-1.2.0.exe`):** Standard wizard installer with Desktop & Start Menu shortcuts and clean uninstall (preserving your study data in `%APPDATA%\SynapseMind\`).
- **System Tray & Launch at Startup:** Minimizes cleanly to the Windows System Tray on close (configurable in `File` or the tray menu), shows live due counts in the tray tooltip/menu, and supports quiet auto-start on Windows login (`--hidden`).
- **Native Background Daily Reminders:** Fires native Windows Toast Notifications even while minimized to the tray; clicking a notification opens SynapseMind straight into your Review session.
- **Rolling 30-Day Local Snapshots:** Automatically saves a restore-compatible daily JSON snapshot to `%APPDATA%\SynapseMind\snapshots\synapsemind-YYYY-MM-DD.json` (plus an atomic storage mirror), accessible via `File → Open Daily Snapshots Folder`.
- **Offline Bundled Font:** Bundles `Inter` (`Regular`, `SemiBold`, `Bold`) locally in `assets/fonts/` for crisp offline rendering.
- **Built-in Loopback Origin (`http://localhost:45892`):** Keeps `localStorage` consistent across launches and supports registering `http://localhost:45892` for Google Calendar OAuth.

### Study & UX Pack
- **Rich Markdown Notes:** Supports headings, bold/italic/strikethrough, inline & fenced code blocks, lists, checklists (`- [ ]` / `- [x]`), blockquotes, and clickable links up to 20,000 characters.
- **Keyboard Shortcuts & Undo/Redo:**
  - `Ctrl+N` new topic · `Ctrl+F` search · `Ctrl+R` start review · `F` fit all neurons · `?` shortcuts help
  - `Space` / `Enter` reveal review answer · `1`–`4` grade (`Forgot`, `Hard`, `Good`, `Easy`)
  - `Ctrl+Z` / `Ctrl+Y` undo & redo (up to 30 steps for moves, edits, links, grades, deletes, and resets)
- **True Fit-to-Screen (`⤢`):** Computes the bounding box of visible neurons and centers/zooms cleanly.
- **Drag-to-Connect (`Shift + drag`):** Hold `Shift` and drag from one neuron to another to connect or disconnect synapses visually.
- **Focus Mode & Cluster Filters:** Filter the sidebar and canvas by `Due today`, `Unread`, `Main topic`, or `Category`, and toggle `Focus: ON` to dim unrelated neurons around your current selection.
- **Customizable Review Schedules:** Pick a preset (`Default`, `Exam Cram`, `Long-Term`) or define custom day intervals right inside Settings.

## Development & Building

```bash
npm install
npm test
npm start
```

Build the Windows Setup installer locally:

```bash
npm run build:win
```

Output: `dist/SynapseMind-Setup-1.2.0.exe`. (You can also run `npm run build:portable` if you want a standalone portable `.exe`.)