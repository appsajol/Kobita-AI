# Kobita-AI

Kobita-AI is a lightweight, offline-first Windows desktop assistant built with Electron + Node.js.

## What it includes

- Electron desktop app (`pc/`)
- Bengali/English chat UI, voice controls (Web Speech / system voices where available)
- SQLite persistent memory, conversation history, settings
- Local-first rule-based brain with optional OpenAI-compatible cloud mode
- Windows-safe computer actions (open allowed apps/folders/URLs, file read/create in permitted dirs)
- System info panel (CPU/RAM/disk/battery where available)
- Plugin foundation (local metadata/enable/disable/remove, no untrusted auto-execution)
- GitHub Actions Windows installer workflow

## PC app

```powershell
cd pc
npm install
npm run lint
npm start
```

Build installer:

```powershell
cd pc
npm run dist
```

## Notes

- Designed for low-end Windows 10 (i5 5th-7th gen, 4GB RAM, SSD): no heavyweight local LLM/GPU requirement.
- Speech recognition uses Web Speech in Electron/Chromium; availability may depend on system/WebView2/online services. Text input always works.
- Cloud AI is optional; API keys are stored in local app data, not in source.
- Existing Android project remains in `app/`.
