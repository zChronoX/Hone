# Hone (`hone-mcp`)

**Pre-flight Spec, Triage & Verification Engine for AI coding agents.**

Hone stops AI coding agents from guessing architecture, skipping edge cases, or asking redundant questions about your stack. Instead of acting as a generic prompt wrapper, it pairs deterministic project analysis with your existing host LLM to turn underspecified requests into verifiable engineering specifications and audit the resulting code against `SPEC.md`.

* **Zero local LLM weights, API keys, or cloud dependencies:** Runs as a lightweight TypeScript MCP server (`npx -y hone-mcp`) alongside the model already powering VS Code Copilot, Cursor, or Claude Code.
* **Silent workspace discovery cuts obvious questions:** Inspects allowlisted manifests (`package.json`, `tsconfig.json`, `pyproject.toml`, `Cargo.toml`, `CMakeLists.txt`, `go.mod`, plus level-2 monorepo subpackages) to auto-resolve stack slots before asking anything.
* **Closes the full `Refine -> Build -> Verify` loop:** Synthesizes 5-section specs (`refine_prompt`), exports workspace-contained specs (`export_spec`), and audits real Git diffs against every checklist item and hard constraint (`verify_against_spec`).

<!-- TODO: Add 15s demo GIF recorded in VS Code -->

---

## Before & After: Turning 4 Words Into a Verifiable Spec

**Raw user prompt** inside a React + Tailwind CSS + TypeScript + Vitest workspace:

```text
"Build a billing dashboard"
```

Without pre-flight triage, an agent either asks what framework/styling you use or invents layout density and skips loading, empty, and error states.

**What Hone (`refine_prompt` in `quick` mode) does automatically:**

1. **Silent workspace scan:** Detects `React`, `Tailwind CSS`, `TypeScript`, and `Vitest` from `package.json` and `tsconfig.json`, automatically closing `frontend_framework` and `ui_styling_system`.
2. **Focused 3-question triage (with trade-offs and defaults):** Surfaces only the highest-impact unresolved decisions via native MCP Elicitation forms (or a single-turn chat fallback), plus an optional `custom_notes` field:
   * **Information Density & Visual Hierarchy** — default: `Balanced & Scannable Hierarchy` *(clear primary KPI focus with whitespace vs. compact power-user density)*
   * **Boundary & Interaction States** — default: `Loading + Empty + Error + Success Feedback` *(prevents blank UI moments vs. optimistic inline rollback)*
   * **Responsive Viewport Coverage** — default: `Responsive Mobile + Tablet + Desktop` *(seamless cross-viewport layout vs. desktop-first)*
3. **Structured 5-section output (`# Hone Refined Specification`):**

```markdown
# Hone Refined Specification

## 1. Objective & Detected Context
- **Selected Domain Pack:** UI/UX & Frontend Design (`ui-ux-design`, routed via `keyword_routing`)
- **Detected Workspace Context:** TypeScript, React, Tailwind CSS, Vitest

## 2. Hard Constraints
- **Frontend Framework (Locked from Context):** React
- **UI Styling & Component System (Locked from Context):** Tailwind CSS
- **Boundary & Interaction States:** Loading + Empty + Error + Success Feedback (`full-lifecycle-states`)
- Explicitly handle loading, empty, error, and disabled/read-only UI states alongside the happy path.
- Maintain accessible color contrast, visible focus indicators, and keyboard operability across interactive controls.

## 3. Decisions & Accepted Trade-offs
- **Boundary & Interaction States:** Loading + Empty + Error + Success Feedback (`full-lifecycle-states`, source: `elicitation`) -- *Trade-off:* Prevents broken or blank UI moments; adds skeleton/empty-state components to build.
- **Responsive Viewport Coverage:** Responsive Mobile + Tablet + Desktop (`mobile-and-desktop`, source: `elicitation`) -- *Trade-off:* Works seamlessly across all screen sizes; requires adapting navigation and dense tables/grids.

## 4. Intentional Freedom Spaces
- **Information Density & Visual Hierarchy:** Defaulted to `balanced-scannable`, intentionally left open for the host model to propose stronger patterns or cleaner abstractions if the workspace justifies it.
- Propose refined layout composition, typographic rhythm, spacing tokens, and micro-copy that elevate clarity without clutter.

## 5. Edge Cases, Acceptance Criteria & Review Checklist
- [ ] Visual hierarchy highlights the primary user action while secondary metadata stays scannable.
- [ ] Loading, empty, and error states render deliberately with actionable recovery paths.
- [ ] Automated checks pass using the detected workspace test runner (`Vitest`) and configured linters.
```

From there, the loop closes in two calls:
`export_spec` writes `SPEC.md` -> your agent builds the feature -> `verify_against_spec` (or `/verify-spec`) inspects `SPEC.md` and your Git diff so the host LLM audits every checklist item as `PASS`, `FAIL`, or `UNVERIFIED`.

---

## Quick Start in 15 Seconds

Bootstrap your repository configuration with one command using `hone-mcp init`:

```bash
# VS Code (merges .mcp.json + idempotent .github/copilot-instructions.md rules)
npx -y hone-mcp init --client vscode --with-rules

# Cursor (merges .cursor/mcp.json)
npx -y hone-mcp init --client cursor

# Claude Code (prints `claude mcp add` command + idempotent CLAUDE.md rules)
npx -y hone-mcp init --client claude --with-rules
```

`hone-mcp init` also supports `--client all`, `--workspace <dir>`, `--local` (targets `node ./server/dist/index.js` instead of `npx -y hone-mcp`), and `--dry-run`. It merges strictly under `mcpServers.hone` without touching existing servers, refuses to overwrite malformed JSON, and wraps rules inside `<!-- hone-mcp:start -->` / `<!-- hone-mcp:end -->` markers.

### One-Click Install for VS Code

[Install Hone in VS Code](https://vscode.dev/redirect/mcp/install?name=hone&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22hone-mcp%22%5D%7D)

### Manual Client Configuration

Add Hone to `.mcp.json` (VS Code) or `.cursor/mcp.json` (Cursor):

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

Or register directly in Claude Code:

```bash
claude mcp add hone -- npx -y hone-mcp
```

> If an MCP host omits `workspace_path`, set `HONE_WORKSPACE` in the server `env` block to target a fixed repository root.

---

## How It Works (Modes, Tools & Full Loop)

| Mode | When to Use | Triage Behavior | Output |
| :--- | :--- | :--- | :--- |
| **`auto`** | Clear tasks / fast iteration | Silent workspace scan + prompt pre-extraction; applies recommended defaults with zero interruptions. | Complete 5-section spec ready for immediate execution. |
| **`quick`** | Daily feature work (default) | Filters resolved slots and asks only the **2–4 highest-impact** open choices with trade-offs and defaults. | Calibrated 5-section spec aligned on key decisions. |
| **`deep`** | Complex or greenfield specs | Runs a comprehensive structured interview (capped at 8 questions) covering architecture, edge cases, and criteria. | Full specification ready for `export_spec` (`SPEC.md`). |

### MCP Tools & Slash-Prompts

* **Tools:**
  * `refine_prompt` — silent workspace discovery, weighted Domain Pack routing (`intent_keywords` + `trigger_keywords`), automatic Dual-Pack Composition, 3-stage triage, native Elicitation form or stateless conversational fallback (`needs_clarification` -> `answers`), and 5-section spec synthesis.
  * `export_spec` — writes Markdown specs (`SPEC.md` by default) inside the validated workspace and guarantees a `- [ ]` review checklist is present.
  * `verify_against_spec` — parses `SPEC.md` checklist items and `## 2. Hard Constraints`, collects safe Git status/diff evidence (excluding secrets, lockfiles, and binaries), and emits `# Hone Verification Audit Package` + `HOST VERIFICATION DIRECTIVE` for `PASS` / `FAIL` / `UNVERIFIED` auditing.
  * `ping` — lightweight server health and version check.
* **Slash-Prompts:** `refine-auto`, `refine-quick`, `refine-deep`, `verify-spec` (namespaced by clients as e.g. `/mcp.hone.refine-quick` or `/hone:refine-quick`).
* **Built-In Domain Packs (`server/packs/`):** `coding-architecture`, `ui-ux-design`, `debug-refactor-review`, `product-api-spec`, and `general-catchall`.

---

## Customizing Per Repo (`.hone/packs/*.yaml`) & Diagnostics

Extend Hone with team-specific Domain Packs (or override a built-in pack ID) by dropping YAML files into `<workspace>/.hone/packs/*.yaml`:

```yaml
id: devops-platform
name: Cloud Infrastructure & Kubernetes Delivery
description: Guides Terraform, Kubernetes, and Helm rollout specs.
intent_keywords: [terraform, kubernetes, helm]
trigger_keywords: [deployment, ingress, rollback]
workspace_detectors:
  dir_hints: [infra, charts]
slots:
  - id: rollout_strategy
    label: Rollout Strategy
    priority: critical
    mode_min: quick
    question: Which deployment rollout strategy should be enforced?
    default: rolling-with-readiness
    allow_creative_freedom: false
    options:
      - value: rolling-with-readiness
        label: Rolling Update With Readiness Gates
        tradeoff_note: Zero duplicate footprint; slower instant cutback than blue-green.
      - value: canary-progressive
        label: Progressive Canary Cutover
        tradeoff_note: Limits blast radius; requires traffic-splitting rules.
output_sections:
  objective_framing: Frame infrastructure changes with deterministic provisioning and safe rollback gates.
  hard_constraint_rules:
    - Never hardcode cloud credentials or plain-text secrets in manifests.
  freedom_guidance:
    - Structure modules cleanly for reuse across environments.
  edge_cases_to_consider:
    - State lock contention and zero-capacity eviction windows.
  review_checklist:
    - Templates render without plain-text secret literals.
```

Validate Node.js compatibility, bundled Domain Packs, and project-local packs anytime from the terminal:

```bash
npx -y hone-mcp --check --workspace .
```

---

## Architecture, Security & Offline Evals

See [architecture.md](./architecture.md) for Architectural Decision Records (ADRs), `2026-07-28` MCP Elicitation details, and module design.

### Security & Privacy Guarantees

* **Allowlisted manifest-only scanning:** Inspects only known build/config manifests (`<= 20` files, `<= 64 KB` each, levels 1–2 only); never reads arbitrary source files or `README.md` prose during `refine_prompt`.
* **Categorical secret & noise exclusion:** Blocks `.env*`, private keys (`.pem`, `.key`, `.pfx`, `.p12`, `id_rsa*`, `id_ed25519*`), and `*secret*`/`*credential*` paths in both workspace scanning and `verify_against_spec`, while filtering lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `uv.lock`, etc.) and binaries out of Git diffs (`24 KB` excerpt cap, `128 KB` spec cap).
* **Containment & execution safety:** Enforces `scanWorkspace` root validation, `.md`-only extension checks, `.git`/`node_modules` blocks, and `fs.realpath`/`fs.lstat` symlink/traversal guards on `export_spec` and `verify_against_spec`. Git commands run exclusively via `execFile` (`5s` timeout, zero shell interpolation, strict non-flag `git_ref` regex). Diagnostic logs write only to `stderr` so MCP `stdout` stays strictly JSON-RPC clean.

### Requirements, Development & Evals

* **Runtime:** Node.js `>= 22.19.0`, npm
* **Evals (optional):** Python `>= 3.11` (stdlib only, zero external API keys or pip packages required)

```bash
# Build, typecheck, lint, and run all Vitest suites
npm --prefix server run build
npm --prefix server run typecheck
npm --prefix server run lint
npm --prefix server test

# Run the offline stdio MCP evaluation suite (37 prompt cases + protocol checks)
python evals/run_evals.py
python -m unittest discover -s evals
```

## License

MIT — see [LICENSE](./LICENSE).
