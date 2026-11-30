# Hone (`hone-mcp`) — Architecture Document

> **Document status:** v1.4 (Living Document — Phase 3 Complete)  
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

The server exposes a coherent entry point (health check tool `ping`, primary tool `refine_prompt`, Phase 4 `export_spec`, plus slash-prompts for chat convenience) across three depth levels. Under the default `.mcp.json` server key `hone`, clients namespace the slash-prompts cleanly (for example `/mcp.hone.refine-auto` or `/hone:refine-auto`), avoiding redundant `hone.hone-*` naming:

| Mode | Target User Profile | Server Behavior | Output Produced |
| :--- | :--- | :--- | :--- |
| **`auto`** | Fast workflow / clear task | Runs workspace scan + silent triage; applies sensible defaults to open slots without interrupting flow. | Structured prompt ready for immediate execution. |
| **`quick`** | Balanced daily use | Filters open slots and selects only the **2–4 highest-impact gaps**; presents multiple-choice options + defaults + free text. | Structured prompt calibrated on key user decisions. |
| **`deep`** | Complex projects / new features | Classifies subdomain and guides a focused interview on architecture, trade-offs, edge cases, acceptance criteria, and final review checklist. | Complete specification ready for execution and exportable as `SPEC.md`. |

---

## 4. System Architecture

### 4.1 MCP Interface Layer
* Exposes the primary `refine_prompt` tool (alongside `ping` for connectivity checks and Phase 4 `export_spec` for writing `SPEC.md`).
* Exposes slash-prompts (`refine-auto`, `refine-quick`, `refine-deep`) for single-command invocation in chat.
* Accepts the raw prompt, chosen operating mode, optional workspace path, host-pre-extracted metadata, and optional fallback `answers`.
* Returns resolved specifications as dual `TextContent` blocks (`annotations.audience: ["user", "assistant"]` on the `# Hone Refined Specification` Markdown body plus an `["assistant"]` presentation directive) so agent-mode hosts render the full specification verbatim in chat rather than collapsing it into a tool-output summary.

### 4.2 Domain Router & Pack Loader
* Loads and validates bundled Domain Packs against Zod v4 schemas (`domain-pack.ts`) at startup, resolving `server/packs/*.yaml` relative to `import.meta.url` so both local builds and `npx hone-mcp` runs locate assets reliably.
* Classifies the request toward the best-matching vertical Domain Pack via host hint, boundary-safe trigger keywords, and workspace signals, or falls back when no vertical matches.
* In multi-stack monorepos, narrows `WorkspaceContext` (`focusWorkspaceForDomain`) onto the level-2 subpackage (`frontend/`, `server/`, etc.) best aligned with the routed domain and prompt mentions.
* Supports lightweight composition when a request spans two adjacent domains (planned for Phase 4).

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
* **Stage 3 — High-Impact Gap Filter:** Ranks remaining open slots by impact and reversibility:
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
* `id`, `name`, `description`, `trigger_keywords` (for routing and composition).
* `workspace_detectors`: list of file/dependency signals relevant to the domain.
* `slots`: list of decision dimensions, each containing:
  * `id`, `label`, `priority` (`critical` | `high` | `optional`), `mode_min` (`quick` | `deep`).
  * `auto_resolve_from`: `WorkspaceContext` key that automatically closes the slot.
  * `question`: concise, direct question.
  * `options`: quick choices with `value`, `label`, and `tradeoff_note` (benefits and what is given up).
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
│   │   ├── server.ts           # McpServer factory and tool/prompt registration
│   │   ├── tools/              # MCP tool definitions (ping, refine_prompt, export_spec)
│   │   ├── prompts/            # Slash-prompts (refine-auto, refine-quick, refine-deep)
│   │   ├── core/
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
| **Slot filling without a local LLM:** Pure keyword/regex parsing of natural language can miss nuance and still ask already-answered questions. | Medium-High | **Collaborative pre-extraction in tool parameters:** `refine_prompt` exposes lightweight optional fields (`detected_domain`, `already_specified_facts`, `detected_constraints`) filled automatically by the host LLM at call time, merged with server heuristics and workspace scan results. |
| **Missing workspace path without deprecated MCP `Roots`:** Client hosts that omit `workspace_path` leave the scanner blind to the project. | High | **Deterministic fallback chain:** Resolve `workspace_path` argument -> `HONE_WORKSPACE` env var -> validated `process.cwd()` (rejecting bare OS roots or generic home directories). |
| **Uneven MCP Elicitation support / Autopilot mode:** Some clients lack form UIs, and autonomous modes (e.g., Copilot Autopilot) or users cancel elicitation requests. | High | Capability checks + `decline`/`unsupported` transition to **Stateless Conversational Fallback** (`needs_clarification` -> chat response -> second call with `answers`), while `cancel` degrades gracefully to recommended defaults (`elicitation_cancelled_defaults`) without spawning a redundant question widget. |
| **MCP Form-Mode flat JSON Schema limits vs. rich `tradeoff_note` metadata:** Elicitation `requestedSchema` permits only flat primitives and `enum`/`oneOf` without custom schema keys. | Medium | Generate flat schemas via Zod v4 / SEP-1330 `oneOf` (`const` + `title`), encoding concise trade-off notes directly inside each option `title` and field `description`. |
| **Infinite clarification loops in autonomous fallback runs:** Unattended agents re-calling the tool without complete user input risk repeating `needs_clarification`. | Medium-High | **Single-pass clarification guard:** Any invocation carrying `answers` (even partial) or `skip_questions: true` bypasses further clarification and fills remaining slots with defaults. |
| **"Thin wrapper" risk:** A server holding only static prompt templates does not justify installation over local instruction files. | High | Ground value in deterministic server logic: automatic workspace scanning, multi-stage slot filtering, structured Domain Packs with explicit trade-offs, interactive Elicitation forms, and `SPEC.md` export. |
| **Prompt bloat vs. stifling creativity:** Over-prescriptive specs suppress better solutions from the host LLM. | Medium | Strictly separate **Hard Constraints** from **Intentional Freedom Spaces** in synthesized specs, stating goals rather than dictating every implementation detail. |
| **Friction between speed-focused and control-focused users:** Too many questions repel fast workflows; closed options frustrate power users. | Medium | Three distinct modes (`auto` / `quick` / `deep`) + hybrid forms capped at 2–4 questions in `quick`, preselected defaults, and an always-present `custom_notes` field. |
| **Workspace scan security and privacy:** Reading sensitive or massive directories could leak secrets or stall the server. | High | Strict **manifest allowlist** (`package.json`, `pyproject.toml`, `Cargo.toml`, `CMakeLists.txt`, `tsconfig.json`, CSS/linter configs, `README.md`), tight size/depth caps (levels 1–2 only), and hard exclusion of `.env*`, key files, and heavy directories (`node_modules`, `.git`, `dist`, `build`). |
| **Bundled YAML pack resolution under `npx` distribution:** Relative CWD paths break when executed via global or ephemeral `npx` cache. | Medium | Resolve `packs/` relative to `import.meta.url` and include `"packs"` alongside `"dist"` in `server/package.json#files` (implemented in Phase 3). |
| **Domain Pack quality drift over time:** Verbose or textbook-style questions degrade UX. | Medium | Offline Python `/evals` suite with real prompt datasets and automated rubrics verifying conciseness, relevance, and context awareness before releases. |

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

### Phase 4 — Remaining Packs & `SPEC.md` Export Flow
* **Goal:** Complete domain coverage and close the loop toward final review.
* **Activities:**
  * Author `debug-refactor-review.yaml`, `product-api-spec.yaml`, and `general-catchall.yaml`.
  * Support dual-pack composition (for example, UI + Coding).
  * Add optional `export_spec` (`SPEC.md`) export with a verifiable code-review checklist.
* **Exit criteria:** Any prompt across the four verticals or general catch-all is handled coherently without trivial questions.

### Phase 5 — Packaging, Distribution & Offline Evals (Python)
* **Goal:** Zero-friction installation and measurable quality over time.
* **Activities:**
  * Finalize npm package build runnable via `npx hone-mcp` and document setup for VS Code, Cursor, and Claude Code.
  * Build `/evals` Python suite with 20–30 real underspecified prompts and automated scoring for question conciseness, relevance, and workspace awareness.
* **Exit criteria:** Clean single-command install and measured quality baseline across the evaluation dataset.

---

## 9. Future Backlog (Living Ideas)

Open parking lot for high-leverage enhancements after the core phases:
* **Visual selectors via MCP Apps:** For `ui-ux-design`, render compact layout density or palette previews inline in chat alongside structured options.
* **Project-local custom Domain Packs:** Allow teams or developers to drop custom YAML packs into `.hone/packs/` (for internal conventions, embedded/firmware, DevOps).
* **User preference profile:** Persist recurring choices (preferred detail level, coding style, output language) across projects.
* **Post-review verification (`verify_against_spec`):** Dedicated tool comparing generated code or a git diff against the `SPEC.md` checklist produced upfront.
