# Conductor

Desktop automation and agent orchestration platform built with Electron and TypeScript. Conductor coordinates AI agents, workflows, and local state in a controlled, extensible desktop environment — powered by LangChain, OpenAI, and Playwright.

---

## Features

- Electron-based desktop application with React UI
- AI agent orchestration via LangChain
- Browser automation with Playwright
- Local session and profile management (runtime only)
- Modular architecture for scripts, tools, and shared logic
- TypeScript throughout — type-safe from renderer to main process

---

## Tech Stack

| Layer | Tools |
|-------|-------|
| Desktop shell | Electron |
| UI | React 18, Vite |
| Language | TypeScript |
| AI / Agents | LangChain, OpenAI API |
| Browser automation | Playwright |
| Build | tsc, Vite |

---

## Project Structure

```
conductor/
├── app/
│   ├── main/        # Electron main process
│   ├── renderer/    # React frontend
│   └── preload.ts   # Electron preload bridge
├── agent/           # Agent logic and orchestration
├── scripts/         # Automation scripts
├── shared/          # Shared types and utilities
└── vite.config.ts
```

---

## Getting Started

### Prerequisites

- Node.js v18+
- npm

### Install and run

```bash
git clone https://github.com/bhanuprasadthota/conductor.git
cd conductor
npm install
npm run dev
```

### Build

```bash
npm run build
npm start
```

---

## License

MIT License — see [LICENSE](LICENSE) for details.
