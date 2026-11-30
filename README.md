# Hone (`hone-mcp`)

Lightweight TypeScript MCP server that turns underspecified prompts into high-precision technical and design specifications with zero local LLM overhead.

## Architecture & Roadmap

See [architecture.md](./architecture.md) for the living architecture document, design decisions (ADRs), and phased roadmap.

**Current status:** Phase 3 (Domain Pack Schema, Spec Synthesizer & First 2 Vertical Packs).

## Capabilities

* **Tools:** `ping` (connectivity check), `refine_prompt` (silent workspace discovery with monorepo subpackage disambiguation, YAML Domain Pack routing, 3-stage anti-obvious-question triage, dual-path Elicitation form + stateless conversational fallback, and 5-section spec synthesis across `auto`, `quick`, and `deep` modes).
* **Domain Packs (`server/packs/`):** `coding-architecture.yaml`, `ui-ux-design.yaml`.
* **Prompts:** `refine-auto`, `refine-quick`, `refine-deep`.

## Requirements

* Node.js `>= 22.19.0`
* npm

## Development (`server/`)

```bash
cd server
npm install
npm run build
npm run typecheck
npm run lint
npm test
```

## Local Workspace Integration

This repository includes a portable [`.mcp.json`](./.mcp.json) configuration at the workspace root registering the `hone` server via `node ./server/dist/index.js`.

In VS Code (with `chat.mcp.workspaceRootConfig.enabled` enabled), build `server/` first and run **MCP: List Servers** from the Command Palette to start and inspect `hone`.
