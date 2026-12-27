# SynapseMind (Synapse)

Interactive neural knowledge map and spaced-repetition study application, available both as a standalone single-file web app ([`index.html`](index.html)) and as an installable **Windows desktop app** powered by Electron.

## Windows Desktop App

The Windows app wraps [`index.html`](index.html) directly as its single source of truth—so every feature, visual effect, review interval (`[1, 3, 5, 9, 19, 40, 80]` days), Supabase cloud sync, `.ics` export, and Google Calendar setting works identically, with native Windows desktop conveniences:

- **Windows installer (`SynapseMind-Setup-1.0.0.exe`)**: Standard wizard installer with Desktop and Start Menu shortcuts and clean uninstall.
- **Persistent local storage + automatic disk mirror**: Data is stored inside `%APPDATA%\SynapseMind\` and automatically mirrored to `%APPDATA%\SynapseMind\synapsemind-storage-mirror.json` on blur, every 30s, and on close.
- **Built-in loopback origin (`http://localhost:45892`)**: Keeps `localStorage` consistent across launches and supports adding `http://localhost:45892` as an Authorized JavaScript Origin if using Google Calendar sync.
- **Native Windows notifications & Save As dialogs**: Configured with Windows `AppUserModelId` (`com.synapsemind.app`) for daily reminders, plus native Save As dialogs for `.json` backups and `.ics` calendar files.
- **Single-instance lock & window state memory**: Re-focuses the open window if launched twice and restores your last window size and monitor position.

### Run Locally in Development

```bash
npm install
npm start
```

### Build the Windows Installer Locally

```bash
npm install
npm run build:win
```

The installer will be created at:

```text
dist/SynapseMind-Setup-1.0.0.exe
```

To build both the installer and a no-install portable `.exe`:

```bash
npm run build:win:all
```

### Automated Windows Builds (GitHub Actions)

Run the **Build Windows Installer** workflow (`.github/workflows/build-windows.yml`) manually from GitHub Actions or push a version tag (e.g. `v1.0.0`) to build fresh Windows `.exe` installers on a native `windows-latest` runner.