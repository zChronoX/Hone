import type { DomainId, OperatingMode, TriageSlot } from "../schemas/tool-inputs.js";
import type { WorkspaceContext } from "../schemas/workspace.js";
import type { ResolutionSource, ResolvedSlotDecision } from "./elicitation.js";
import type { AutoResolvedSlot, DeferredFreedomSlot } from "./triage.js";

/**
 * Bootstrap triage slots active prior to Phase 3 YAML Domain Packs.
 * Demonstrates Stage 1 (prompt), Stage 2 (workspace), and Stage 3 (ranking & freedom delegation).
 */
export const BOOTSTRAP_TRIAGE_SLOTS: readonly TriageSlot[] = [
  {
    id: "target_stack",
    label: "Target Language & Stack",
    priority: "critical",
    mode_min: "quick",
    auto_resolve_from: "primary_language",
    question: "Which primary language and runtime stack should this implementation target?",
    options: [
      {
        value: "typescript-node",
        label: "TypeScript / Node.js",
        tradeoff_note: "Strong static typing and npm ecosystem; requires build/typecheck step.",
        keywords: ["typescript", "node", "nodejs", "ts"],
      },
      {
        value: "python",
        label: "Python",
        tradeoff_note: "Fast scripting and data/API ecosystem; dynamic typing unless mypy/pydantic enforced.",
        keywords: ["python", "fastapi", "django", "flask"],
      },
      {
        value: "systems-rust-cpp-go",
        label: "Systems (Rust / C++ / Go)",
        tradeoff_note: "High runtime performance and single-binary deployment; slower iteration cycle.",
        keywords: ["rust", "cargo", "cmake", "golang"],
      },
      {
        value: "web-frontend",
        label: "Modern Web Frontend (React / Next / Vue)",
        tradeoff_note: "Rich interactive UI tooling; adds bundler and client state complexity.",
        keywords: ["react", "nextjs", "vue", "svelte", "angular"],
      },
    ],
    default: "typescript-node",
    allow_creative_freedom: false,
  },
  {
    id: "ui_styling_system",
    label: "UI Styling & Component System",
    priority: "high",
    mode_min: "quick",
    auto_resolve_from: "ui_styling",
    relevant_domains: ["ui-ux-design"],
    relevant_keywords: [
      "ui",
      "ux",
      "ui design",
      "ux design",
      "visual design",
      "interface",
      "dashboard",
      "frontend",
      "component",
      "page",
      "screen",
      "layout",
      "modal",
      "css",
      "tailwind",
      "style",
    ],
    question: "Which styling approach or component system should the UI follow?",
    options: [
      {
        value: "tailwind-utility",
        label: "Tailwind CSS Utilities",
        tradeoff_note: "Rapid consistent styling without CSS cascade leaks; verbose class lists in markup.",
        keywords: ["tailwind", "tailwindcss"],
      },
      {
        value: "component-library",
        label: "Headless / UI Kit (shadcn/ui, Radix, MUI)",
        tradeoff_note: "Accessible primitives out of the box; adds component dependency conventions.",
        keywords: ["shadcn", "radix", "mui", "chakra"],
      },
      {
        value: "scoped-css-modules",
        label: "CSS Modules / Vanilla CSS Variables",
        tradeoff_note: "Zero utility-class lock-in and standard CSS; slower prototyping for complex themes.",
        keywords: ["css modules", "vanilla css"],
      },
      {
        value: "custom-design-tokens",
        label: "Custom Design Tokens",
        tradeoff_note: "Maximum brand precision; requires defining spacing, typography, and surface scales.",
        keywords: ["design tokens", "design system"],
      },
    ],
    default: "tailwind-utility",
    allow_creative_freedom: true,
  },
  {
    id: "delivery_scope",
    label: "Delivery Scope",
    priority: "critical",
    mode_min: "quick",
    question: "What level of completeness and hardening should the output target?",
    options: [
      {
        value: "production-complete",
        label: "Production-Complete",
        tradeoff_note: "Includes validation, error handling, and tests; takes more implementation steps.",
        keywords: ["production-ready", "production grade"],
      },
      {
        value: "mvp-focused",
        label: "Focused MVP",
        tradeoff_note: "Prioritizes core flow speed; defers secondary hardening and edge integrations.",
        keywords: ["mvp"],
      },
      {
        value: "prototype-spike",
        label: "Prototype / Spike",
        tradeoff_note: "Fastest validation path; sacrifices modularity and test coverage.",
        keywords: ["prototype", "proof of concept", "poc"],
      },
    ],
    default: "production-complete",
    allow_creative_freedom: false,
  },
  {
    id: "architecture_posture",
    label: "Architecture Posture",
    priority: "high",
    mode_min: "quick",
    question: "How should complexity and modularity be balanced?",
    options: [
      {
        value: "modular-clean",
        label: "Clean Modular Boundaries",
        tradeoff_note: "Clear separation of concerns for long-term maintenance; slightly more files upfront.",
      },
      {
        value: "pragmatic-minimal",
        label: "Pragmatic Minimalism",
        tradeoff_note: "Smallest possible footprint; easier to read now, harder to split later.",
      },
      {
        value: "extensible-plugin",
        label: "Extensible / Plugin-Ready",
        tradeoff_note: "Supports future variants via contracts; adds abstraction overhead today.",
      },
    ],
    default: "modular-clean",
    allow_creative_freedom: true,
  },
  {
    id: "verification_depth",
    label: "Verification Depth",
    priority: "high",
    mode_min: "quick",
    question: "What level of automated verification should accompany the work?",
    options: [
      {
        value: "unit-and-integration",
        label: "Unit + Integration Tests",
        tradeoff_note: "High confidence across boundaries; requires writing and maintaining test fixtures.",
      },
      {
        value: "smoke-tests",
        label: "Critical-Path Smoke Tests",
        tradeoff_note: "Covers happy path and key regressions quickly; leaves subtle edge cases manual.",
      },
      {
        value: "manual-only",
        label: "Manual Verification Only",
        tradeoff_note: "Zero test boilerplate; higher regression risk on future changes.",
      },
    ],
    default: "unit-and-integration",
    allow_creative_freedom: false,
  },
  {
    id: "test_toolchain",
    label: "Test Toolchain",
    priority: "high",
    mode_min: "deep",
    auto_resolve_from: "test_runner",
    question: "Which automated test runner or verification harness should be used?",
    options: [
      {
        value: "existing-workspace-runner",
        label: "Native Ecosystem Runner (Vitest / Pytest / CTest)",
        tradeoff_note: "Zero extra tooling friction; bound to the project's default runner features.",
      },
      {
        value: "lightweight-unit-runner",
        label: "Minimal Built-in Test Runner",
        tradeoff_note: "Zero external dev dependencies; fewer mocking and snapshot conveniences.",
      },
      {
        value: "contract-integration-harness",
        label: "End-to-End / Contract Harness",
        tradeoff_note: "Validates real boundaries; slower test execution loop.",
      },
    ],
    default: "existing-workspace-runner",
    allow_creative_freedom: true,
  },
  {
    id: "error_boundary_policy",
    label: "Failure & Edge-Case Policy",
    priority: "high",
    mode_min: "deep",
    question: "How should invalid input, missing state, or downstream failures behave?",
    options: [
      {
        value: "fail-loud-typed",
        label: "Fail Loudly with Typed Errors",
        tradeoff_note: "Surfaces actionable diagnostics early; requires explicit caller error handling.",
      },
      {
        value: "graceful-degradation",
        label: "Graceful Fallback & Safe Defaults",
        tradeoff_note: "Keeps user workflows uninterrupted; can mask misconfiguration unless logged.",
      },
    ],
    default: "fail-loud-typed",
    allow_creative_freedom: true,
  },
  {
    id: "module_ergonomics",
    label: "Naming & Module Ergonomics",
    priority: "optional",
    mode_min: "deep",
    question: "How strictly should internal naming and file layout follow existing conventions?",
    options: [
      {
        value: "idiomatic-conventions",
        label: "Follow Idiomatic Workspace Conventions",
        tradeoff_note: "Matches existing project style seamlessly; avoids inventing new abstractions.",
      },
      {
        value: "minimal-surface-area",
        label: "Minimal Public Surface Area",
        tradeoff_note: "Limits exported APIs tightly; easier to refactor later, fewer helpers exposed.",
      },
    ],
    default: "idiomatic-conventions",
    allow_creative_freedom: true,
  },
];

export interface RenderRefinedSpecParams {
  readonly prompt: string;
  readonly mode: OperatingMode;
  readonly resolution_source: ResolutionSource;
  readonly workspace: WorkspaceContext;
  readonly detected_domain: DomainId | undefined;
  readonly already_specified_facts: readonly string[] | undefined;
  readonly detected_constraints: readonly string[] | undefined;
  readonly auto_resolved: readonly AutoResolvedSlot[];
  readonly decisions: readonly ResolvedSlotDecision[];
  readonly defaulted_slots: readonly DeferredFreedomSlot[];
  readonly custom_notes: string | null;
}

/**
 * Compiles the 5-section refined specification Markdown matching architecture.md Section 4.6,
 * incorporating workspace discovery facts and 3-stage triage outcomes.
 */
export function renderRefinedSpecification(params: RenderRefinedSpecParams): string {
  const {
    prompt,
    mode,
    resolution_source,
    workspace,
    detected_domain,
    already_specified_facts,
    detected_constraints,
    auto_resolved,
    decisions,
    defaulted_slots,
    custom_notes,
  } = params;

  const workspaceLabel = workspace.resolved_path ?? "unavailable";
  const contextLines: string[] = [
    `- **Raw Prompt:** ${prompt}`,
    `- **Operating Mode:** \`${mode}\` (resolved via \`${resolution_source}\`)`,
    `- **Workspace Path:** \`${workspaceLabel}\` (status: \`${workspace.status}\`, source: \`${workspace.resolution_source}\`)`,
  ];

  if (workspace.rejection_reason !== null) {
    contextLines.push(`- **Workspace Scan Notice:** ${workspace.rejection_reason}`);
  }

  if (detected_domain !== undefined) {
    contextLines.push(`- **Detected Domain:** \`${detected_domain}\``);
  }

  if (workspace.summary_facts.length > 0) {
    contextLines.push("- **Detected Workspace Context:**");
    for (const fact of workspace.summary_facts) {
      contextLines.push(`  - ${fact}`);
    }
  }

  if (already_specified_facts !== undefined && already_specified_facts.length > 0) {
    contextLines.push("- **Already Specified Facts:**");
    for (const fact of already_specified_facts) {
      contextLines.push(`  - ${fact}`);
    }
  }

  if (auto_resolved.length > 0) {
    contextLines.push("- **Auto-Resolved Slots (Skipped Obvious Questions):**");
    for (const item of auto_resolved) {
      contextLines.push(
        `  - **${item.label}:** ${item.resolved_value} (stage: \`${item.stage}\` -- ${item.reason})`,
      );
    }
  }

  const constraintLines: string[] = [];
  if (detected_constraints !== undefined && detected_constraints.length > 0) {
    for (const constraint of detected_constraints) {
      constraintLines.push(`- ${constraint}`);
    }
  }

  for (const item of auto_resolved) {
    if (item.id === "target_stack" || item.id === "ui_styling_system") {
      constraintLines.push(`- **${item.label} (Locked):** ${item.resolved_value}`);
    }
  }

  const pinnedDecisions = decisions.filter(
    (decision) => decision.source !== "default" || !decision.allow_creative_freedom,
  );
  for (const decision of pinnedDecisions) {
    constraintLines.push(
      `- **${decision.label}:** ${decision.selected_label} (\`${decision.selected_value}\`)`,
    );
  }

  if (custom_notes !== null) {
    constraintLines.push(`- **User Custom Notes / Overrides:** ${custom_notes}`);
  }

  if (constraintLines.length === 0) {
    constraintLines.push("- No hard constraints pinned yet; follow verified workspace conventions.");
  }

  const decisionLines: string[] = decisions.map(
    (decision) =>
      `- **${decision.label}:** ${decision.selected_label} (\`${decision.selected_value}\`, source: \`${decision.source}\`) -- *Trade-off:* ${decision.tradeoff_note}`,
  );

  for (const deferred of defaulted_slots) {
    if (!deferred.delegated_to_freedom) {
      decisionLines.push(
        `- **${deferred.label}:** ${deferred.default_label} (\`${deferred.default_value}\`, source: \`default\`) -- *Trade-off:* ${deferred.tradeoff_note}`,
      );
    }
  }

  const freedomLines: string[] = [];
  for (const decision of decisions) {
    if (decision.allow_creative_freedom && decision.source === "default") {
      freedomLines.push(
        `- **${decision.label}:** Defaulted to \`${decision.selected_value}\`, intentionally left open for the host model to propose stronger patterns or cleaner abstractions if the workspace justifies it.`,
      );
    }
  }
  for (const deferred of defaulted_slots) {
    if (deferred.delegated_to_freedom) {
      freedomLines.push(
        `- **${deferred.label}:** Delegated to host discretion (baseline default: \`${deferred.default_value}\` -- *Trade-off:* ${deferred.tradeoff_note}).`,
      );
    }
  }
  freedomLines.push(
    "- Propose concrete improvements to naming, module boundaries, and user ergonomics where they do not violate the Hard Constraints above.",
  );

  const testVerificationItem =
    workspace.test_runner !== null
      ? `- [ ] Automated checks pass using the detected workspace test runner (\`${workspace.test_runner}\`) and configured linters.`
      : "- [ ] Selected verification depth is executed and passing after the final edit.";

  const checklistLines: string[] = [
    "- [ ] All Hard Constraints and user `custom_notes` overrides are satisfied without unrequested scope creep.",
    "- [ ] Boundary and failure cases (empty input, invalid state, downstream errors) are handled explicitly.",
    testVerificationItem,
    "- [ ] Output remains concise, modular, and aligned with the existing workspace conventions.",
  ];

  return [
    "# Hone Refined Specification",
    "",
    "## 1. Objective & Detected Context",
    ...contextLines,
    "",
    "## 2. Hard Constraints",
    ...constraintLines,
    "",
    "## 3. Decisions & Accepted Trade-offs",
    ...(decisionLines.length > 0
      ? decisionLines
      : ["- All relevant stack and scope decisions were resolved automatically from context."]),
    "",
    "## 4. Intentional Freedom Spaces",
    ...freedomLines,
    "",
    "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
    ...checklistLines,
  ].join("\n");
}
