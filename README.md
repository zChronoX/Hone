# Hone (`hone-mcp`)

Lightweight TypeScript MCP server that turns underspecified prompts into high-precision technical and design specifications with zero local LLM overhead.

## Architecture & Roadmap

See [architecture.md](./architecture.md) for the living architecture document, design decisions (ADRs), and completed Phase 0–5 roadmap.

**Current status:** v0.1.0 — All Core Phases (0–5) Complete.

## Capabilities

* **Tools:**
  * `ping` — server health and connectivity check.
  * `refine_prompt` — silent workspace discovery with level-2 monorepo subpackage disambiguation, weighted YAML Domain Pack routing (`intent_keywords` + `trigger_keywords`), deduplicated dual-pack composition, 3-stage anti-obvious-question triage (`2+2` balanced `quick` selection, `<= 8` `deep` cap), dual-path Elicitation form + stateless conversational fallback, and 5-section spec synthesis across `auto`, `quick`, and `deep` modes.
  * `export_spec` — workspace-contained Markdown (`SPEC.md`) export with symlink/traversal guards, secret-filename blocklist, `overwrite` protection, and automatic `- [ ]` review checklist enforcement.
* **Built-In Domain Packs (`server/packs/`):** `coding-architecture.yaml`, `ui-ux-design.yaml`, `debug-refactor-review.yaml`, `product-api-spec.yaml`, `general-catchall.yaml`.
* **Project-Local Custom Packs (`.hone/packs/*.yaml`):** Drop custom YAML Domain Packs validated against `DomainPackSchema` into `<workspace>/.hone/packs/` to add new domains or override built-in packs per repository.
* **Slash-Prompts:** `refine-auto`, `refine-quick`, `refine-deep`.
* **CLI Diagnostics:** `hone-mcp --version`, `hone-mcp --help`, `hone-mcp --check [--workspace <dir>]`.

## Requirements

* Node.js `>= 22.19.0`
* npm
* Python `>= 3.11` (optional, only for running the offline `/evals` benchmark suite)

## Client Installation & Setup

### Option A: `npx` (Recommended once published)

```json
{
  "mcpServers": {
    "hone": {
      "command": "npx",
      "args": ["-y", "hone-mcp"]
    }
  }
}
```

### Option B: Local Build Setup

Build `server/` once (`cd server && npm install && npm run build`), then point your client to `server/dist/index.js`:

* **VS Code (GitHub Copilot):** This repository already ships a root [`.mcp.json`](./.mcp.json) using `node ./server/dist/index.js`. Ensure `chat.mcp.workspaceRootConfig.enabled` is enabled, open **MCP: List Servers** from the Command Palette, and start/restart `hone`.
* **Cursor (`.cursor/mcp.json`):**

```json
{
  "mcpServers": {
    "hone": {
      "command": "node",
      "args": ["/absolute/path/to/Hone/server/dist/index.js"]
    }
  }
}
```

* **Claude Code:**

```bash
claude mcp add hone -- npx -y hone-mcp
```

* **Diagnostics (`--check`):**

```bash
node ./server/dist/index.js --version
node ./server/dist/index.js --check --workspace .
```

If an MCP host omits `workspace_path`, set `HONE_WORKSPACE` in the server `env` block to target a fixed repository root.

## Project-Local Domain Packs (`.hone/packs/*.yaml`)

Create `<workspace>/.hone/packs/<custom-domain>.yaml` following the built-in pack structure (`id` in lowercase kebab-case, `intent_keywords`, `trigger_keywords`, `workspace_detectors`, `slots`, `output_sections`). Validate local packs anytime with:

```bash
node ./server/dist/index.js --check --workspace /path/to/project
```

## Development (`server/`)

```bash
cd server
npm install
npm run build
npm run typecheck
npm run lint
npm test
npm pack --dry-run
```

## Offline Evaluation Suite (`evals/`)

The Python `/evals` harness runs `node ./server/dist/index.js` over live `stdio` JSON-RPC across 28 curated prompts (covering all 5 built-in verticals, dual-pack composition, monorepo disambiguation, custom `.hone/packs`, conversational fallback, live `elicitation/create` forms, and `export_spec` safety) using Python stdlib only — zero external API keys or pip installs required.

```bash
python evals/run_evals.py
python evals/run_evals.py --json
python -m unittest discover -s evals
```
