import type {
  ClarificationQuestion,
  DomainId,
  OperatingMode,
} from "../schemas/tool-inputs.js";
import type { ResolutionSource, ResolvedSlotDecision } from "./elicitation.js";

/**
 * Representative Phase 1 skeleton questions used to validate the end-to-end
 * Elicitation and conversational fallback experience prior to Phase 2-3
 * workspace scanning, triage, and Domain Packs.
 */
export const PHASE1_SKELETON_QUESTIONS: readonly ClarificationQuestion[] = [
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
      },
      {
        value: "mvp-focused",
        label: "Focused MVP",
        tradeoff_note: "Prioritizes core flow speed; defers secondary hardening and edge integrations.",
      },
      {
        value: "prototype-spike",
        label: "Prototype / Spike",
        tradeoff_note: "Fastest validation path; sacrifices modularity and test coverage.",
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
    id: "output_deliverable",
    label: "Primary Deliverable Format",
    priority: "optional",
    mode_min: "deep",
    question: "What execution format should follow this specification?",
    options: [
      {
        value: "direct-implementation",
        label: "Direct Code Implementation + Summary",
        tradeoff_note: "Moves straight to working edits; leaves less time to review alternatives beforehand.",
      },
      {
        value: "stepwise-plan-first",
        label: "Step-by-Step Implementation Plan First",
        tradeoff_note: "Lets you approve trade-offs before edits; adds one confirmation round.",
      },
    ],
    default: "direct-implementation",
    allow_creative_freedom: true,
  },
];

/**
 * Selects the Phase 1 skeleton questions relevant to the requested operating mode.
 * `auto` and `quick` use `quick`-tier questions; `deep` includes `deep`-tier questions.
 */
export function selectPhase1Questions(mode: OperatingMode): readonly ClarificationQuestion[] {
  if (mode === "deep") {
    return PHASE1_SKELETON_QUESTIONS;
  }
  return PHASE1_SKELETON_QUESTIONS.filter((question) => question.mode_min === "quick");
}

export interface RenderPhase1SpecParams {
  readonly prompt: string;
  readonly mode: OperatingMode;
  readonly resolution_source: ResolutionSource;
  readonly resolved_workspace: string;
  readonly detected_domain: DomainId | undefined;
  readonly already_specified_facts: readonly string[] | undefined;
  readonly detected_constraints: readonly string[] | undefined;
  readonly decisions: readonly ResolvedSlotDecision[];
  readonly custom_notes: string | null;
}

/**
 * Compiles the 5-section refined specification Markdown matching architecture.md Section 4.6.
 */
export function renderPhase1Specification(params: RenderPhase1SpecParams): string {
  const {
    prompt,
    mode,
    resolution_source,
    resolved_workspace,
    detected_domain,
    already_specified_facts,
    detected_constraints,
    decisions,
    custom_notes,
  } = params;

  const contextLines: string[] = [
    `- **Raw Prompt:** ${prompt}`,
    `- **Operating Mode:** \`${mode}\` (resolved via \`${resolution_source}\`)`,
    `- **Workspace Path:** \`${resolved_workspace}\``,
  ];

  if (detected_domain !== undefined) {
    contextLines.push(`- **Detected Domain:** \`${detected_domain}\``);
  }

  if (already_specified_facts !== undefined && already_specified_facts.length > 0) {
    contextLines.push("- **Already Specified Facts:**");
    for (const fact of already_specified_facts) {
      contextLines.push(`  - ${fact}`);
    }
  }

  const constraintLines: string[] = [];
  if (detected_constraints !== undefined && detected_constraints.length > 0) {
    for (const constraint of detected_constraints) {
      constraintLines.push(`- ${constraint}`);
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
    constraintLines.push("- No hard constraints pinned yet; rely on verified workspace conventions.");
  }

  const decisionLines = decisions.map(
    (decision) =>
      `- **${decision.label}:** ${decision.selected_label} (\`${decision.selected_value}\`, source: \`${decision.source}\`) -- *Trade-off:* ${decision.tradeoff_note}`,
  );

  const freedomDecisions = decisions.filter(
    (decision) => decision.allow_creative_freedom && decision.source === "default",
  );
  const freedomLines: string[] = freedomDecisions.map(
    (decision) =>
      `- **${decision.label}:** Defaulted to \`${decision.selected_value}\`, intentionally left open for the host model to propose stronger patterns or cleaner abstractions if the workspace justifies it.`,
  );
  freedomLines.push(
    "- Propose concrete improvements to naming, module boundaries, and user ergonomics where they do not violate the Hard Constraints above.",
  );

  const checklistLines: string[] = [
    "- [ ] All Hard Constraints and user `custom_notes` overrides are satisfied without unrequested scope creep.",
    "- [ ] Boundary and failure cases (empty input, invalid state, downstream errors) are handled explicitly.",
    "- [ ] Selected verification depth is executed and passing after the final edit.",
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
      : ["- No interactive decisions required for this request."]),
    "",
    "## 4. Intentional Freedom Spaces",
    ...freedomLines,
    "",
    "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
    ...checklistLines,
  ].join("\n");
}
