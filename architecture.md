# Hone (`hone-mcp`) — Architecture Document

> **Document status:** v1.7 (Living Document — Phases 0–5 + v0.1.0 Release Features Complete)  
> **Purpose:** Define the vision, technical decisions, system architecture, known limitations, and incremental roadmap for **Hone**, an MCP server dedicated to turning underspecified prompts into high-precision technical and design specifications.  
> **Repository policy:** All repository documentation, code, comments, logs, configuration, and commit messages are written in clean, professional English, with zero emojis anywhere in source files, comments, or runtime logs.

---

## 1. Vision and Problem Statement

### 1.1 The Underspecification Problem
In day-to-day work with advanced LLMs — especially across software engineering, system architecture, and UI/UX design — users naturally write brief, incomplete prompts (for example, *"Build me a dashboard"*). Faced with an underspecified request, a large model is forced to fill the gaps with arbitrary assumptions, leading to generic output or poor architectural choices that require expensive rework downstream.

### 1.2 The Solution
**Hone (`hone-mcp`)** is a lightweight, local **Model Context Protocol (MCP) server** with zero local AI models to download, integrated directly into the environments where developers already work (IDEs, CLI agents, and compatible MCP clients). The server intercepts the raw request, silently inspects the project context, eliminates obvious questions, and guides the transformation of the prompt into a structured specification across three depth levels.

### 1.3 Product Guiding Principles
1. **Zero end-user friction:** No copy-pasting between external tools, no local model weights to configure, and single-command installation.
2. **No "prompt bloat":** Avoid empty roleplay or verbose filler instructions; produce concise, actionable, and verifiable specifications.
3. **Hard constraints vs. intentional freedom:** Lock down what is critical (requirements, stack, edge cases), while leaving explicit spaces where the host LLM can propose stronger creative or architectural solutions.
4. **Decision rigor (explicit trade-offs):** For key choices, always surface the recommended option, why it is preferred, and *what is given up* by choosing it.
5. **Hybrid interaction:** Multiple-choice questions with a recommended default for speed, always paired with free-text input (`custom_notes`) for demanding users who want full control.

---

## 2. Architectural Decision Records (ADR)

### ADR-01: MCP Server Instead of a Fine-Tuned Local Model (3B–12B)
* **Decision:** Replace the initial idea of a dedicated local model with a deterministic/structured MCP server that collaborates with the LLM already running in the user's client.
* **Rationale:** Eliminates the primary adoption barrier (downloading quantized weights, RAM/VRAM requirements, managing local runtimes such as Ollama or llama.cpp). Guarantees a single reusable integration point across editors and clients.
* **Trade-offs accepted:** No standalone offline inference on the server side without involving the host client's LLM.

### ADR-02: TypeScript at Runtime + Offline Python for Quality & Evals
* **Decision:** Implement the MCP server entirely in **TypeScript** using the modular **`@modelcontextprotocol/server` v2** (`^2.4.0`) SDK and **Zod v4** (`^4.x`), reserving **Python** for a standalone offline directory (`evals/`) used exclusively for quality benchmarks and regression evaluations.
* **Rationale:**
  * Immediate distribution via `npx hone-mcp` without requiring users to manage a Python virtualenv or dual runtime.
  * Full alignment with the **`2026-07-28` MCP specification** (stateless core and Multi Round-Trip Requests for server-initiated interactions). The stdio entry point uses `serveStdio(() => createHoneServer())` from `@modelcontextprotocol/server/stdio`, which negotiates both `2025`-era (`initialize`) and `2026-07-28` (`server/discover` + `_meta` envelope) clients automatically without custom protocol shims, while client capability differences are handled cleanly at the application layer by the Dual-Path Interaction Adapter (Section 4.5).
  * Standard Schema support with **Zod v4**, leveraging native `z.toJSONSchema()` (targeting `draft-2020-12`) for type-safe JSON Schema generation in Elicitation forms without external `zod-to-json-schema` dependencies.
  * Same ecosystem as modern IDE tooling and ready for future UI evolutions (such as MCP Apps).
* **Trade-offs accepted:** Cannot run Python ML/NLP libraries directly at runtime on the user's machine.

### ADR-03: Primary Target VS Code + Copilot, Built on Tools, Prompts, and Elicitation
* **Decision:** Design and test primarily on **VS Code with GitHub Copilot** (while ensuring compatibility with Cursor, Claude Code, Codex CLI, and ChatGPT), relying exclusively on stable primitives in the `2026-07-28` specification (**Tools, Prompts, Elicitation**) and avoiding primitives deprecated under SEP-2577 (**Sampling, Roots**).
* **Rationale:** Covers the widest modern client base without coupling to deprecated protocol features. Absence of `Roots` is mitigated through a deterministic workspace path resolution chain (Section 4.3).
* **Trade-offs accepted:** No invisible server-side LLM generation via Sampling; final execution and fine-grained semantic understanding remain delegated to the host LLM.

### ADR-04: Hybrid Architecture — Universal Core + Declarative Domain Packs
* **Decision:** Build a universal core engine that loads **modular Domain Packs** (declarative YAML files defining domain rules, slots, and scanner hooks), backed by a universal **Catch-All Pack** for out-of-domain requests.
* **Rationale:** Supports any user prompt from day one while avoiding generic LLM ambiguity in high-value domains (coding, architecture, UI/UX design, debugging/review, product/API specs).
* **Trade-offs accepted:** Slight upfront overhead to define a clean, generic pack schema compared to hard-coding a single use case. Starting in Phase 3, YAML packs are parsed via a lightweight `yaml` dependency and resolved relative to `import.meta.url` so packaged `npx hone-mcp` distributions locate bundled packs reliably.

---

## 3. Three Operating Modes

The server exposes a coherent entry point (health check tool `ping`, primary tool `refine_prompt`, safe export tool `export_spec`, post-build audit tool `verify_against_spec`, plus slash-prompts for chat convenience) across three depth levels, closing the **Refine -> Build -> Verify** loop. Under the default `.mcp.json` server key `hone`, clients namespace the slash-prompts cleanly (for example `/mcp.hone.refine-auto` or `/hone:refine-auto`), avoiding redundant `hone.hone-*` naming:

| Mode | Target User Profile | Server Behavior | Output Produced |
| :--- | :--- | :--- | :--- |
| **`auto`** | Fast workflow / clear task | Runs workspace scan + silent triage; applies sensible defaults to open slots without interrupting flow. | Structured prompt ready for immediate execution. |
| **`quick`** | Balanced daily use | Filters open slots and selects only the **2–4 highest-impact gaps**; presents multiple-choice options + defaults + free text. | Structured prompt calibrated on key user decisions. |
| **`deep`** | Complex projects / new features | Classifies subdomain and guides a focused interview on architecture, trade-offs, edge cases, acceptance criteria, and final review checklist. | Complete specification ready for execution and exportable as `SPEC.md`. |

---

## 4. System Architecture

### 4.1 MCP Interface Layer
* Exposes `refine_prompt` (primary specification engine), `export_spec` (workspace-contained `SPEC.md` writer), `verify_against_spec` (post-implementation audit package generator), and `ping` (connectivity check).
* Accepts the raw prompt, chosen operating mode, optional workspace path, host-pre-extracted metadata (including `detected_domain` and `secondary_domain` hints), and optional fallback `answers`.
* Exposes slash-prompts (`refine-auto`, `refine-quick`, `refine-deep`, and `verify-spec`) for single-command invocation in chat.
* Returns resolved specifications and verification audit packages as dual `TextContent` blocks (`annotations.audience: ["user", "assistant"]` on the primary Markdown document plus an `["assistant"]` presentation or verification directive) so agent-mode hosts present full output or conduct structured audits consistently.
* Exposes CLI commands and diagnostic flags (`init`, `--version`, `--help`, `--check`) on the `hone-mcp` entry point so terminal users can bootstrap client configurations, inspect package metadata, verify Node compatibility, and validate YAML packs without opening a stdio session.

### 4.2 Domain Router & Pack Loader
* Loads and validates bundled Domain Packs against Zod v4 schemas (`domain-pack.ts`) at startup, resolving `server/packs/*.yaml` relative to `import.meta.url` so both local builds and `npx hone-mcp` runs locate assets reliably. Also loads optional project-local custom packs in `.hone/packs/*.yaml` validated with the same `DomainPackSchema`, allowing teams to extend or override built-in packs per repository.
* Classifies requests using weighted keyword scoring (`intent_keywords` weighted `+4` single-word / `+5` multi-word vs. non-duplicate `trigger_keywords` `+2`/`+3`, plus a `+1` workspace detector alignment bonus) or honors explicit host hints (`detected_domain`), keeping `general-catchall` strictly as a fallback when no vertical pack matches (or when explicitly hinted).
* In multi-stack monorepos, narrows `WorkspaceContext` (`focusWorkspaceForDomain`) onto the level-2 subpackage (`frontend/`, `server/`, etc.) best aligned with the routed primary domain and prompt mentions.
* Implements deduplicated **Dual-Pack Composition** (`composeDomainPacks`): triggered explicitly via `secondary_domain` or automatically when a strong secondary vertical scores `runnerUp.score >= 5 && runnerUp.score >= top.score * 0.5`. Composition tags each slot with `origin_pack`, deduplicates colliding slot IDs and shared `auto_resolve_from` keys, and merges bounded `output_sections` rules, guidance, edge cases, and checklists cleanly.

### 4.3 Workspace Context Discovery (Silent Scanner)
* **Workspace Path Resolution Chain:** Because MCP `Roots` is deprecated (SEP-2577), the server resolves the target directory deterministically in order:
  1. Explicit `workspace_path` tool argument (when provided by the host LLM/client).
  2. `HONE_WORKSPACE` environment variable (useful for static client configurations).
  3. `process.cwd()`, guarded by validation that rejects filesystem roots, OS system directories, or bare `$HOME`/`USERPROFILE` directories lacking project manifest signals.
* Quickly inspects only allowlisted "signal" files near the project root (levels 1-2), extracts per-subpackage profiles for monorepo disambiguation, and caches `WorkspaceContext` in memory with a bounded 20-second TTL so multi-round-trip calls avoid redundant disk reads.
* Produces a normalized `WorkspaceContext` object that automatically closes 60–70% of obvious questions.

### 4.4 Triage Engine (3-Stage Anti-Obvious-Question Engine)
* **Stage 1 — Slot Filling from Prompt:** Marks slots already stated or implied in the user's prompt as resolved (combining structured pre-extraction parameters from the host LLM with server-side heuristics).
* **Stage 2 — Slot Filling from Workspace:** Cross-references remaining slots against `WorkspaceContext` (for example, detecting React + Tailwind + TypeScript eliminates framework and styling questions).
* **Stage 3 — High-Impact Gap Filter:** Ranks remaining open slots by impact and reversibility, enforces balanced multi-pack budgeting (`selectQuickQuestionsBalanced` picks up to `2+2` questions across primary and secondary `origin_pack`s in `quick` mode with priority backfill, capped at `<= 4`; `deep` mode is capped at `DEFAULT_MAX_DEEP_QUESTIONS = 8`), and routes overflow or optional creative slots appropriately:
  * *Critical / irreversible* -> selected to ask the user.
  * *Secondary / reversible* -> resolved with declared defaults or delegated to *Intentional Freedom Spaces*.

### 4.5 Interaction Adapter (Dual Path: Native Elicitation + Stateless Fallback)
* **Path A — Native Elicitation:** Form-mode capability detection inspects `ctx.mcpReq.envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities()`, accepting `elicitation: { form: {} }` or bare `elicitation: {}` while excluding URL-only `elicitation: { url: {} }` so non-form clients transition cleanly to Path B without triggering `-32021` capability errors. When form mode is supported, the server dynamically builds a **flat JSON Schema** (`requestedSchema`) compatible with MCP Form-Mode constraints: primitive fields and flat `enum` or SEP-1330 `oneOf` (`const` + `title`) choices only, with no nested objects or non-standard JSON Schema keys. Option trade-offs are encoded concisely inside each option's `title` (`"<Label> — <Trade-off summary>"`) or field `description`, alongside declared defaults and an optional `custom_notes` string field. Rather than the deprecated push `elicitInput()` method, the handler returns `inputRequired({ inputRequests: { clarification: inputRequired.elicit({ mode: "form", message, requestedSchema }) } })` and reads re-entry responses via `inputResponse(ctx.mcpReq.inputResponses, "clarification")`, supporting both native `2026-07-28` Multi Round-Trip Requests and automatic `2025`-era `elicitation/create` round-trips via the SDK shim. When a user or unattended Autopilot session closes/cancels (`action: "cancel"`), Hone degrades gracefully to recommended defaults (`elicitation_cancelled_defaults`) and synthesizes immediately instead of opening a redundant second question widget.
* **Path B — Stateless Conversational Fallback & Anti-Loop Guard:** When `elicitation` is unsupported or explicitly declined (`action: "decline"`), the tool returns a structured `needs_clarification` payload containing the compact list of filtered questions (with options, trade-offs, and defaults) and exact instructions for the host model to ask the user in a single message, then re-invoke `refine_prompt` passing the collected responses in `answers`. **Anti-Loop Rule:** If `refine_prompt` is called with `answers` present (even partial or empty) or `skip_questions: true`, the server never emits a second `needs_clarification` response and deterministically closes any remaining open slots using declared defaults.

### 4.6 Spec Synthesizer
Compiles the final prompt or specification in clean, scannable Markdown with five consistent sections:
1. **Objective & Detected Context** (verified facts from the prompt and workspace).
2. **Hard Constraints** (non-negotiable requirements, stack, security, performance).
3. **Decisions & Accepted Trade-offs** (choices made, rationale, and what was given up).
4. **Intentional Freedom Spaces** (areas where the host model is encouraged to propose better or creative solutions).
5. **Edge Cases, Acceptance Criteria & Review Checklist** (objective criteria to verify final output).

### 4.7 Safe Specification Export (`export_spec`)
* Validates target workspace safety via `scanWorkspace` (`core/path-safety.ts`) before writing (rejecting system roots, bare home directories, or missing roots).
* Enforces strict relative workspace containment on `output_path` (default `SPEC.md`): rejects null bytes, absolute or UNC paths, `..` traversal segments, protected `.git` and `node_modules` directories, secret filenames flagged by `isForbiddenFileName`, non-`.md` extensions, and symlink escapes verified with `fs.realpath`.
* Protects existing files when `overwrite: false`, guarantees a `- [ ]` review checklist is present (appending `## Verification Checklist` if omitted), creates parent subdirectories as needed, and returns normalized forward-slash `relative_path`, `bytes_written`, and `has_review_checklist: true`.

### 4.8 Post-Build Specification Verification (`verify_against_spec`)
* Closes the **Refine -> Build -> Verify** workflow by auditing actual workspace changes against `SPEC.md` (or a custom relative `.md` `spec_path`).
* Reuses the same workspace and `path-safety.ts` containment guards as `export_spec` (plus a `128 KB` spec size cap), parses Markdown checklist items (`- [ ]` / `- [x]`) and `## 2. Hard Constraints` lines while ignoring fenced code blocks.
* Collects Git workspace evidence exclusively via `execFile` (zero shell interpolation, `5s` timeout), validating optional `git_ref` inputs against `^(?!-)[a-zA-Z0-9._/~^-]{1,100}$` to block CLI flag injection. Degrades cleanly with `git_available: false` outside Git repositories.
* Filters `git status`, `changed_files`, `untracked_files`, `git diff --stat`, and bounded unified diffs (`24 KB` safety cap when `include_diff_excerpt` is true) to exclude secret filenames (`isForbiddenFileName`), lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `uv.lock`, etc.), and binary files.
* Returns dual `TextContent` blocks: `# Hone Verification Audit Package` (`audience: ["user", "assistant"]`) and `HOST VERIFICATION DIRECTIVE` (`audience: ["assistant"]`) instructing the host LLM to evaluate every checklist item as `PASS`, `FAIL`, or `UNVERIFIED` and propose only strictly necessary fixes.

### 4.9 Client Bootstrap & Idempotent Rules (`hone-mcp init`)
* Provides zero-friction project setup via `hone-mcp init` with `--client <vscode|cursor|claude|all>` (default `vscode`), `--workspace <dir>`, `--with-rules`, `--local`, and `--dry-run`.
* Performs safe JSON merging under `mcpServers.hone` in `.mcp.json` (VS Code) and `.cursor/mcp.json` (Cursor) preserving all existing servers and root keys, prints ready-to-run `claude mcp add hone -- ...` commands for Claude Code, and rejects malformed JSON files without overwriting them.
* When `--with-rules` is passed, idempotently upserts agent workflow rules into `.github/copilot-instructions.md` and `CLAUDE.md` bounded by `<!-- hone-mcp:start -->` and `<!-- hone-mcp:end -->` markers so existing repository instructions remain untouched.

---

## 5. Domain Pack Ecosystem

### 5.1 Packs Included in the Initial Full Release
1. **`coding-architecture`** — New features, services, software modules, pattern selection, error handling, persistence, scalability, component boundaries.
2. **`ui-ux-design`** — Dashboards, web/mobile interfaces, information density, visual hierarchy, boundary states (loading, empty, error), responsiveness, accessibility, creative margins.
3. **`debug-refactor-review`** — Complex bug analysis, structural refactoring, guided code review, backward-compatibility constraints, test coverage, risk perimeter.
4. **`product-api-spec`** — Translating rough ideas into functional specs, API contracts, data models, roles/permissions, edge cases, and acceptance criteria.
5. **`general-catchall`** — Universal meta-rubric for any prompt outside the four verticals: enforces structure, measurable objective clarification, 2–3 key bifurcations with trade-offs, and explicit freedom margins.

### 5.2 Conceptual Structure of a Domain Pack
Each pack is a declarative YAML file validated against a shared Zod schema defining:
* `id`, `name`, `description`, optional `intent_keywords`, `trigger_keywords` (for weighted routing and dual-pack composition).
* `workspace_detectors`: list of file/dependency signals relevant to the domain.
* `slots`: list of decision dimensions, each containing:
  * `id`, `label`, `priority` (`critical` | `high` | `optional`), `mode_min` (`quick` | `deep`).
  * `auto_resolve_from`: `WorkspaceContext` key that automatically closes the slot.
  * Optional relevance filters (`relevant_domains`, `relevant_keywords`) and composition origin tag (`origin_pack`).
  * `question`: concise, direct question.
  * `options`: quick choices with `value`, `label`, `tradeoff_note` (benefits and what is given up), and optional `keywords` for prompt-stage auto-resolution.
  * `default`: recommended value when skipped or in `auto` mode.
  * `allow_creative_freedom`: flag indicating whether an unpinned slot should be delegated to the LLM's freedom space.
* `output_sections`: domain-specific composition rules and review checklist items.

---

## 6. Repository Structure

```text
hone-mcp/
├── architecture.md             # This document (Single Source of Truth)
├── README.md                   # Project overview, setup, and client usage
├── .gitignore
├── .mcp.json                   # Portable MCP client config ("mcpServers.hone")
├── server/                     # TypeScript runtime (npm package: hone-mcp)
│   ├── src/
│   │   ├── index.ts            # Stdio entry point (CLI bin)
│   │   ├── cli.ts              # CLI commands (`init`, `--version`, `--help`, `--check`)
│   │   ├── server.ts           # McpServer factory and tool/prompt registration
│   │   ├── tools/              # MCP tool definitions (ping, refine_prompt, export_spec, verify_against_spec)
│   │   ├── prompts/            # Slash-prompts (refine-auto, refine-quick, refine-deep, verify-spec)
│   │   ├── core/
│   │   │   ├── path-safety.ts  # Shared workspace & relative Markdown containment guards
│   │   │   ├── router.ts       # Domain Pack selection and composition
│   │   │   ├── scanner.ts      # Safe Workspace Context Discovery
│   │   │   ├── triage.ts       # 3-stage anti-obvious-question engine
│   │   │   ├── elicitation.ts  # Dual-path adapter (Elicitation / Fallback)
│   │   │   └── synthesizer.ts  # 5-section specification builder
│   │   └── schemas/            # Zod v4 schemas (tool I/O, packs, workspace context)
│   ├── packs/                  # Bundled declarative Domain Packs
│   │   ├── coding-architecture.yaml
│   │   ├── ui-ux-design.yaml
│   │   ├── debug-refactor-review.yaml
│   │   ├── product-api-spec.yaml
│   │   └── general-catchall.yaml
│   ├── tests/                  # Vitest unit & integration test suites
│   ├── eslint.config.js
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.test.json
│   └── vitest.config.ts
└── evals/                      # Offline Python evaluation suite (not shipped to npm)
    ├── datasets/               # Real underspecified prompts per domain & edge cases
    ├── run_evals.py            # Automated question-quality and context-respect evals
    └── pyproject.toml
```

---

## 7. Identified Limitations, Architectural Risks, and Mitigations

| Limitation / Risk | Impact | Mitigation Strategy |
| :--- | :--- | :--- |
| **Slot filling without a local LLM:** Pure keyword/regex parsing of natural language can miss nuance, struggle with non-English prompts, or accidentally match generic words. | Medium-High | **Collaborative pre-extraction + curated boundary matching:** `refine_prompt` and slash-prompts instruct the host LLM to always supply `detected_domain` and normalize facts/constraints into concise English (`already_specified_facts`, `detected_constraints`) especially for non-English prompts; server triage combines this with short-keyword-capable boundary matching on curated `option.keywords`, a generic implicit-term blocklist, and promotion of critical/non-creative prompt-resolved slots into `Hard Constraints`. |
| **Missing workspace path without deprecated MCP `Roots`:** Client hosts that omit `workspace_path` leave the scanner blind to the project. | High | **Deterministic fallback chain:** Resolve `workspace_path` argument -> `HONE_WORKSPACE` env var -> validated `process.cwd()` (rejecting bare OS roots or generic home directories). |
| **Uneven MCP Elicitation support / Autopilot mode:** Some clients lack form UIs, and autonomous modes (e.g., Copilot Autopilot) or users cancel elicitation requests. | High | Capability checks + `decline`/`unsupported` transition to **Stateless Conversational Fallback** (`needs_clarification` -> chat response -> second call with `answers`), while `cancel` degrades gracefully to recommended defaults (`elicitation_cancelled_defaults`) without spawning a redundant question widget. |
| **MCP Form-Mode flat JSON Schema limits vs. rich `tradeoff_note` metadata:** Elicitation `requestedSchema` permits only flat primitives and `enum`/`oneOf` without custom schema keys. | Medium | Generate flat schemas via Zod v4 / SEP-1330 `oneOf` (`const` + `title`), encoding concise trade-off notes directly inside each option `title` and field `description`. |
| **Infinite clarification loops in autonomous fallback runs:** Unattended agents re-calling the tool without complete user input risk repeating `needs_clarification`. | Medium-High | **Single-pass clarification guard:** Any invocation carrying `answers` (even partial) or `skip_questions: true` bypasses further clarification and fills remaining slots with defaults. |
| **"Thin wrapper" risk:** A server holding only static prompt templates does not justify installation over local instruction files. | High | Ground value in deterministic server logic: automatic workspace scanning, multi-stage slot filtering, structured Domain Packs with explicit trade-offs, interactive Elicitation forms, and `SPEC.md` export. |
| **Prompt bloat vs. stifling creativity:** Over-prescriptive specs suppress better solutions from the host LLM. | Medium | Strictly separate **Hard Constraints** from **Intentional Freedom Spaces** in synthesized specs, stating goals rather than dictating every implementation detail. |
| **Friction between speed-focused and control-focused users:** Too many questions repel fast workflows; closed options frustrate power users. | Medium | Three distinct modes (`auto` / `quick` / `deep`) + hybrid forms capped at 2–4 questions in `quick`, preselected defaults, and an always-present `custom_notes` field. |
| **Workspace scan security and privacy:** Reading sensitive or massive directories could leak secrets or stall the server. | High | Strict **manifest allowlist** (`package.json`, `pyproject.toml`, `Cargo.toml`, `CMakeLists.txt`, `tsconfig.json`, CSS/linter configs -- excluding prose files such as `README.md`), tight size/depth caps (levels 1–2 only, max 20 files read), and hard exclusion of `.env*`, key files, and heavy directories (`node_modules`, `.git`, `dist`, `build`). |
| **Bundled YAML pack resolution under `npx` distribution:** Relative CWD paths break when executed via global or ephemeral `npx` cache. | Medium | Resolve `packs/` relative to `import.meta.url`, sync `README.md` and `LICENSE` during `prepack`, include `"packs"`, `"README.md"`, and `"LICENSE"` alongside `"dist"` in `server/package.json#files`, and load `SERVER_NAME`/`SERVER_VERSION` directly from `package.json`. |
| **Cross-domain requests & keyword tie-break collisions:** Unweighted keyword counts can misroute mixed prompts (e.g., UI + API), pull vertical packs onto explicit `general-catchall` hints, or overload `quick` mode with duplicate questions. | Medium | Weighted `intent_keywords` vs. `trigger_keywords` scoring, explicit `general-catchall` hint isolation (no automatic secondary vertical composition), deduplicated `composeDomainPacks` (`origin_pack` + slot/auto-resolve deduplication), `primary_pack_id`-anchored balanced `2+2` `quick` cap (`<= 4`), and `deep` cap (`<= 8`). |
| **Arbitrary file writes or path traversal during spec export/verification:** Writing or reading specification artifacts risks escaping the project root or exposing secrets. | High | Shared `path-safety.ts` enforces `scanWorkspace` root validation, `.md`-only extension checks, `.git`/`node_modules`/secret-file blocklists, `path.relative` + `fs.realpath` parent containment, `fs.lstat` rejection of symbolic-link targets, and explicit `overwrite` control on `export_spec`. |
| **Git flag injection or secret/lockfile leakage during `verify_against_spec`:** Unsanitized `git_ref` strings could act as git CLI flags, and diffs could leak `.env` secrets or bloat context with lockfiles/binaries. | High | `verify_against_spec` validates `git_ref` against `^(?!-)[a-zA-Z0-9._/~^-]{1,100}$`, executes `git` via `execFile` with a `5s` timeout and no shell interpolation, excludes secrets/lockfiles/binaries from status and diffs, caps diff excerpts at `24 KB`, and degrades cleanly outside Git repos. |
| **Client config corruption during `hone-mcp init`:** Overwriting existing `.mcp.json` or rule files could destroy other MCP servers or custom agent instructions. | Medium | `hone-mcp init` plans all writes in memory before touching disk, rejects malformed JSON without overwriting, merges strictly under `mcpServers.hone`, supports `--dry-run`, and isolates rules inside `<!-- hone-mcp:start -->` / `<!-- hone-mcp:end -->` markers. |
| **Domain Pack quality drift over time:** Verbose or textbook-style questions degrade UX. | Medium | Offline Python `/evals` suite running deterministically over real MCP `stdio` JSON-RPC (`node ./server/dist/index.js`, zero external API keys required for baseline metrics) plus optional LLM-judged checks before releases. |

---

## 8. Step-by-Step Operational Roadmap

Each phase produces a verifiable deliverable before moving on. Newly discovered limits or ideas are integrated into the relevant step or tracked in Section 9.

### Phase 0 — Foundations and Environment Setup `[Completed]`
* **Goal:** Minimal working MCP server wired to VS Code.
* **Activities:**
  * Initialize TypeScript project (`server/`), strict `tsconfig`, ESLint, Vitest, `@modelcontextprotocol/server` v2, and Zod v4.
  * Implement typed stub tools (`ping` and `refine_prompt`) over `StdioServerTransport` with zero `stdout` pollution.
  * Configure portable `.mcp.json` at workspace root and verify end-to-end connection on VS Code with Copilot.
* **Exit criteria:** Tools appear in VS Code, can be invoked from chat, and respond cleanly.

### Phase 1 — Protocol Skeleton & Dual Interaction Path (Elicitation + Fallback) `[Completed]`
* **Goal:** Validate the core interaction loop before authoring full Domain Packs.
* **Activities:**
  * Define full I/O schemas for `refine_prompt` (including host pre-extraction parameters, `answers`, `custom_notes`, and `skip_questions` anti-loop flag).
  * Implement `elicitation.ts`: flat JSON Schema builder using `inputRequired.elicit` / `inputResponse`, granular form capability check, `accept` / `decline` / `cancel` handling, and automatic `needs_clarification` fallback.
  * Register the three slash-prompts (`refine-auto`, `refine-quick`, `refine-deep`) and switch stdio entry point to `serveStdio`.
* **Exit criteria:** Native Elicitation form renders in VS Code with multiple-choice options and free-text notes; when Elicitation is disabled or cancelled, conversational fallback completes the cycle cleanly without looping.

### Phase 2 — Workspace Context Discovery & Triage Engine `[Completed]`
* **Goal:** Eliminate obvious questions by inspecting the actual project.
* **Activities:**
  * Implement `workspace.ts` + `scanner.ts` with deterministic workspace resolution chain, unsafe-root/home-dir guards, strict manifest allowlist, size/depth limits (levels 1-2), and multi-stack detection (Node/TS/JS, React/Next/Vue/Tailwind/shadcn, Python/uv/FastAPI/Pytest, C/CMake/GTest, Rust/Cargo, Go).
  * Implement `triage.ts` (3 stages: prompt/pre-extracted slot filling + workspace slot filling + priority ranking, `quick` <= 4 cap, and freedom-space delegation).
  * Wire scanner, triage, and verbatim chat-presentation directives (`annotations.audience` + tool/prompt guidance) into `refine_prompt` and slash-prompts.
  * Unit test against sample fixtures (React/Tailwind/TS app, Python `pyproject.toml`, C/CMake, level-2 monorepo, empty folder, and `.env`/unsafe-root privacy guards).
* **Exit criteria:** On an existing project, triage closes stack slots automatically and narrows questions strictly to high-impact gaps.

### Phase 3 — Domain Pack Schema, Spec Synthesizer & First 2 Vertical Packs `[Completed]`
* **Goal:** Deliver end-to-end value on the two highest-frequency use cases.
* **Activities:**
  * Define Zod v4 schemas (`domain-pack.ts`) for YAML Domain Packs and implement `router.ts` loader (`import.meta.url` asset resolution) with monorepo subpackage disambiguation (`focusWorkspaceForDomain`).
  * Implement `synthesizer.ts` with the 5-section output format driven by pack `output_sections` (explicit trade-offs, intentional freedom spaces, edge cases, and checklist).
  * Integrate Elicitation `cancel` default degradation (`elicitation_cancelled_defaults`) and 20s bounded `WorkspaceContext` TTL caching (`scanner.ts`).
  * Author and test `coding-architecture.yaml` and `ui-ux-design.yaml`.
* **Exit criteria:** Real runs on underspecified coding and UI/UX prompts across all three modes produce clean, bloat-free specs and relevant questions.

### Phase 4 — Remaining Packs, Dual-Pack Composition & `SPEC.md` Export Flow `[Completed]`
* **Goal:** Complete domain coverage, handle cross-domain prompts cleanly, and close the loop toward final review via safe file export.
* **Activities:**
  * Author `debug-refactor-review.yaml`, `product-api-spec.yaml`, and `general-catchall.yaml`, and add weighted `intent_keywords` scoring across all 5 YAML Domain Packs (`router.ts`), keeping `general-catchall` strictly as fallback when no vertical pack matches or when explicitly hinted.
  * Implement deduplicated dual-pack composition (`composeDomainPacks` + `secondary_domain` input + automatic strong runner-up composition when `runnerUp.score >= 5 && runnerUp.score >= top.score * 0.5`), paired with balanced `2+2` `quick` question selection (`<= 4` questions total) and a `<= 8` `deep` question cap (`triage.ts`).
  * Implement `export_spec` (`export-spec.ts`) with strict workspace path containment (blocking `../` traversal, absolute paths, `.git`/`node_modules`, symlink escapes, forbidden filenames, non-`.md` extensions, and unsafe roots), `overwrite` safety, and automatic `- [ ]` verification checklist enforcement.
* **Exit criteria:** Any prompt across the four verticals, cross-domain combinations, or general catch-all is handled coherently without trivial questions, and verified specifications export safely to `SPEC.md`.

### Phase 5 — Packaging, Distribution, Local Pack Extensibility & Offline Evals (Python) `[Completed]`
* **Goal:** Zero-friction installation, project-level Domain Pack customization, and measurable quality over time.
* **Activities:**
  * Finalize npm package build runnable via `npx hone-mcp`, implement non-blocking CLI diagnostic flags (`--version`, `--help`, `--check` to validate Node runtime and bundled/local YAML packs cleanly), and document setup for VS Code, Cursor, and Claude Code.
  * Support project-local custom Domain Packs in `.hone/packs/*.yaml` validated against `DomainPackSchema` (safely extending or overriding the 5 built-in packs per repository without forking `hone-mcp`).
  * Build `/evals` Python suite (`37` real underspecified single-domain, terse, anti-false-positive, non-English, dual-pack, monorepo, and local custom pack prompts) executing deterministically over real MCP `stdio` JSON-RPC (`node ./server/dist/index.js`) with zero external API keys required for baseline scoring of routing accuracy, `min_questions..max_questions` question budget, workspace auto-resolution, checklist presence, and `export_spec` safety.
* **Exit criteria:** Clean single-command install, validated CLI diagnostics, working `.hone/packs/*.yaml` overrides, and measured quality baseline across the evaluation dataset.

### 8.1 Consolidated Log of Iterative Enhancements (Phases 1–5)
Beyond the initial baseline design, the following enhancements have been integrated across all completed phases:
* **Phases 1–2 (Applied):** Dual-era (`2025` + `2026-07-28` MRTR) stdio negotiation via `serveStdio`; strict exclusion of URL-only `elicitation: { url: {} }` clients; single-pass `answers`/`skip_questions` anti-loop guard; dual `TextContent` `annotations.audience` + verbatim chat presentation directives; level-1/2 multi-stack detection (`Node/TS`, `React/Next/Vue/Tailwind/shadcn`, `Python/uv/FastAPI/Pytest`, `C/CMake/GTest`, `Rust/Cargo`, `Go`) and unsafe-root/secret privacy guards.
* **Phase 3 (Applied):** Level-2 monorepo subpackage disambiguation (`focusWorkspaceForDomain`); 20s bounded `WorkspaceContext` TTL caching (`scanner.ts`); graceful Elicitation `cancel` default degradation (`elicitation_cancelled_defaults`); `import.meta.url` pack asset resolution.
* **Phase 4 (Applied):** Weighted `intent_keywords` vs. `trigger_keywords` scoring (`router.ts`); deduplicated dual-pack composition (`composeDomainPacks` + `secondary_domain`) with balanced `2+2` `quick` question selection and `<= 8` `deep` cap (`triage.ts`); workspace-contained `export_spec` tool (`SPEC.md`) with symlink checks and automatic `- [ ]` review checklist enforcement.
* **Phase 5 (Applied):** Deterministic stdio JSON-RPC Python `/evals` harness (`0` external API keys needed across 37 cases); CLI diagnostic flags (`--version`, `--help`, `--check`) on `hone-mcp` (`cli.ts`); project-local `.hone/packs/*.yaml` custom Domain Pack loading (`resolveWorkspaceDomainPacks`).
* **Pre-Release v0.1.0 Hardening (Applied):** `fs.lstat` target symlink rejection in `export_spec`; short explicit keyword matching (`mvp`, `prd`, `adr`, `vue`, `mui`, `tdd`) paired with generic implicit-term filtering and YAML `option.keywords` cleanup across packs; promotion of critical/non-creative prompt-resolved slots to `Hard Constraints` and `Decisions & Accepted Trade-offs`; removal of `README.md` from `scanner.ts` readable manifests; `general-catchall` hint isolation and explicit `primary_pack_id` balancing in `triage.ts`; strengthened non-English host normalization instructions; root MIT `LICENSE` + npm tarball doc syncing + dynamic `package.json` version loading; and `min_questions` + `required_question_ids` enforcement in `evals/run_evals.py`.
* **v0.1.0 Public Release Features (Applied):** `hone-mcp init` CLI bootstrap (`--client`, `--workspace`, `--with-rules`, `--local`, `--dry-run`) with safe `mcpServers.hone` JSON merging and marker-bounded rule upserts; `verify_against_spec` MCP tool (`path-safety.ts`, `128 KB` spec cap, `24 KB` diff cap, secret/lockfile/binary exclusion, `execFile` Git evidence, `HOST VERIFICATION DIRECTIVE`); and `/verify-spec` slash-prompt closing the Refine -> Build -> Verify loop.

---

## 9. Future Backlog (Living Ideas)

Open parking lot for high-leverage enhancements after v0.1.0:
* **Visual selectors via MCP Apps:** For `ui-ux-design`, render compact layout density or palette previews inline in chat alongside structured options.
* **User preference profile:** Persist recurring choices (preferred detail level, coding style, output language) across projects.
