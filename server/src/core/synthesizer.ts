import type { DomainPack } from "../schemas/domain-pack.js";
import type { ClarificationOption, OperatingMode, TriageSlot } from "../schemas/tool-inputs.js";
import type { WorkspaceAutoResolveKey, WorkspaceContext } from "../schemas/workspace.js";
import type { ResolutionSource, ResolvedSlotDecision } from "./elicitation.js";
import type { RouteMatchReason } from "./router.js";
import type { AutoResolvedSlot, DeferredFreedomSlot } from "./triage.js";

const LOCKED_STACK_KEYS = new Set<WorkspaceAutoResolveKey>([
  "primary_language",
  "frameworks",
  "frontend_framework",
  "ui_styling",
]);

function findMatchedOption(
  slot: TriageSlot | undefined,
  resolvedValue: string,
): ClarificationOption | undefined {
  if (slot === undefined) {
    return undefined;
  }
  return slot.options.find(
    (opt) =>
      resolvedValue === `${opt.label} (${opt.value})` ||
      opt.value === resolvedValue ||
      opt.label.toLowerCase() === resolvedValue.toLowerCase(),
  );
}

export interface SynthesizeSpecParams {
  readonly prompt: string;
  readonly mode: OperatingMode;
  readonly resolution_source: ResolutionSource;
  readonly pack: DomainPack;
  readonly secondary_pack?: DomainPack | null | undefined;
  readonly matched_by: RouteMatchReason;
  readonly workspace: WorkspaceContext;
  readonly already_specified_facts: readonly string[] | undefined;
  readonly detected_constraints: readonly string[] | undefined;
  readonly auto_resolved: readonly AutoResolvedSlot[];
  readonly decisions: readonly ResolvedSlotDecision[];
  readonly defaulted_slots: readonly DeferredFreedomSlot[];
  readonly custom_notes: string | null;
}

/**
 * Compiles the 5-section refined specification Markdown driven by the selected Domain Pack,
 * workspace discovery context, and 3-stage triage decisions.
 */
export function synthesizeSpecification(params: SynthesizeSpecParams): string {
  const {
    prompt,
    mode,
    resolution_source,
    pack,
    secondary_pack,
    matched_by,
    workspace,
    already_specified_facts,
    detected_constraints,
    auto_resolved,
    decisions,
    defaulted_slots,
    custom_notes,
  } = params;

  const slotLookup = new Map<string, TriageSlot>(
    [...(secondary_pack?.slots ?? []), ...pack.slots].map((slot) => [slot.id, slot]),
  );
  const workspaceLabel = workspace.resolved_path ?? "unavailable";
  const domainSummary =
    secondary_pack !== undefined && secondary_pack !== null && secondary_pack.id !== pack.id
      ? `${pack.name} (\`${pack.id}\`) + ${secondary_pack.name} (\`${secondary_pack.id}\`, routed via \`${matched_by}\`)`
      : `${pack.name} (\`${pack.id}\`, routed via \`${matched_by}\`)`;

  const contextLines: string[] = [
    `- **Raw Prompt:** ${prompt}`,
    `- **Selected Domain Pack:** ${domainSummary}`,
    `- **Domain Framing:** ${pack.output_sections.objective_framing}`,
    `- **Operating Mode:** \`${mode}\` (resolved via \`${resolution_source}\`)`,
    `- **Workspace Path:** \`${workspaceLabel}\` (status: \`${workspace.status}\`, source: \`${workspace.resolution_source}\`)`,
  ];

  if (workspace.focused_subpackage !== null) {
    contextLines.push(`- **Focused Monorepo Subpackage:** \`${workspace.focused_subpackage}\``);
  }

  if (workspace.rejection_reason !== null) {
    contextLines.push(`- **Workspace Scan Notice:** ${workspace.rejection_reason}`);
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
    const slot = slotLookup.get(item.id);
    if (
      slot?.auto_resolve_from !== undefined &&
      LOCKED_STACK_KEYS.has(slot.auto_resolve_from)
    ) {
      constraintLines.push(`- **${item.label} (Locked from Context):** ${item.resolved_value}`);
    } else if (
      item.stage === "prompt" &&
      slot !== undefined &&
      (slot.priority === "critical" || !slot.allow_creative_freedom)
    ) {
      constraintLines.push(`- **${item.label} (Locked from Prompt):** ${item.resolved_value}`);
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

  for (const rule of pack.output_sections.hard_constraint_rules) {
    constraintLines.push(`- ${rule}`);
  }

  const decisionIds = new Set(decisions.map((decision) => decision.id));
  const decisionLines: string[] = [];

  for (const item of auto_resolved) {
    if (item.stage !== "prompt" || decisionIds.has(item.id)) {
      continue;
    }
    const slot = slotLookup.get(item.id);
    const matchedOption = findMatchedOption(slot, item.resolved_value);
    if (matchedOption !== undefined) {
      decisionLines.push(
        `- **${item.label}:** ${matchedOption.label} (\`${matchedOption.value}\`, source: \`prompt\`) -- *Trade-off:* ${matchedOption.tradeoff_note}`,
      );
    }
  }

  for (const decision of decisions) {
    decisionLines.push(
      `- **${decision.label}:** ${decision.selected_label} (\`${decision.selected_value}\`, source: \`${decision.source}\`) -- *Trade-off:* ${decision.tradeoff_note}`,
    );
  }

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
  for (const guidance of pack.output_sections.freedom_guidance) {
    freedomLines.push(`- ${guidance}`);
  }

  const edgeCaseLines: string[] = [
    "- **Key Edge Cases to Address:**",
    ...pack.output_sections.edge_cases_to_consider.map((edgeCase) => `  - ${edgeCase}`),
  ];

  const checklistLines: string[] = [
    "- **Acceptance & Review Checklist:**",
    ...pack.output_sections.review_checklist.map((item) => `  - [ ] ${item}`),
  ];

  if (workspace.test_runner !== null) {
    checklistLines.push(
      `  - [ ] Automated checks pass using the detected workspace test runner (\`${workspace.test_runner}\`) and configured linters.`,
    );
  }

  if (custom_notes !== null) {
    checklistLines.push(
      "  - [ ] All user `custom_notes` overrides are satisfied without unrequested scope creep.",
    );
  }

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
      : ["- All relevant domain and stack decisions were resolved automatically from context."]),
    "",
    "## 4. Intentional Freedom Spaces",
    ...freedomLines,
    "",
    "## 5. Edge Cases, Acceptance Criteria & Review Checklist",
    ...edgeCaseLines,
    ...checklistLines,
  ].join("\n");
}
