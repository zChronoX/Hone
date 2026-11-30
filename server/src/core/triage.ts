import type {
  ClarificationOption,
  ClarificationQuestion,
  DomainId,
  OperatingMode,
  SlotPriority,
  TriageSlot,
} from "../schemas/tool-inputs.js";
import type { WorkspaceAutoResolveKey, WorkspaceContext } from "../schemas/workspace.js";

export const DEFAULT_MAX_QUICK_QUESTIONS = 4;
export const DEFAULT_MAX_DEEP_QUESTIONS = 8;

export type TriageResolutionStage = "prompt" | "workspace";

export interface AutoResolvedSlot {
  readonly id: string;
  readonly label: string;
  readonly resolved_value: string;
  readonly stage: TriageResolutionStage;
  readonly reason: string;
}

export interface DeferredFreedomSlot {
  readonly id: string;
  readonly label: string;
  readonly default_value: string;
  readonly default_label: string;
  readonly tradeoff_note: string;
  readonly delegated_to_freedom: boolean;
}

export interface TriageResult {
  readonly auto_resolved: readonly AutoResolvedSlot[];
  readonly open_questions: readonly ClarificationQuestion[];
  readonly defaulted_slots: readonly DeferredFreedomSlot[];
}

export interface TriageEngineParams {
  readonly slots: readonly TriageSlot[];
  readonly mode: OperatingMode;
  readonly prompt: string;
  readonly detected_domain?: DomainId | undefined;
  readonly primary_pack_id?: DomainId | undefined;
  readonly already_specified_facts?: readonly string[] | undefined;
  readonly detected_constraints?: readonly string[] | undefined;
  readonly workspace: WorkspaceContext;
  readonly max_quick_questions?: number | undefined;
  readonly max_deep_questions?: number | undefined;
}

const PRIORITY_RANK: Readonly<Record<SlotPriority, number>> = {
  critical: 0,
  high: 1,
  optional: 2,
};

const FRONTEND_FRAMEWORKS = new Set([
  "React",
  "Next.js",
  "Vue",
  "Svelte",
  "SvelteKit",
  "Angular",
]);

const FRONTEND_PROMPT_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bnext\.?js\b/i, "Next.js"],
  [/\breact\b/i, "React"],
  [/\bvue(?:\.?js)?\b/i, "Vue"],
  [/\bsvelte(?:kit)?\b/i, "Svelte"],
  [/\bangular\b/i, "Angular"],
];

const STACK_MENTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\btypescript\b/i, "TypeScript"],
  [/\bjavascript\b|\bnode\.?js\b/i, "JavaScript / Node.js"],
  [/\bpython\b|\bfastapi\b|\bdjango\b|\bflask\b/i, "Python"],
  [/\brust\b|\bcargo\b|\baxum\b|\btokio\b/i, "Rust"],
  [/\bgolang\b|\b(?:in|using|with)\s+go\b|\bgo\s+(?:service|api|cli|module)\b/i, "Go"],
  [/\bc\+\+\b|\bcmake\b|\b(?:in|using|ansi)\s+c\b/i, "C / C++"],
  ...FRONTEND_PROMPT_PATTERNS,
];

const UI_STYLING_MENTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\btailwind(?:\s*css)?\b/i, "Tailwind CSS"],
  [/\bshadcn(?:\/ui)?\b/i, "shadcn/ui"],
  [/\bmaterial\s*ui\b|\bmui\b/i, "Material UI"],
  [/\bchakra\s*ui\b/i, "Chakra UI"],
  [/\bcss\s*modules\b/i, "CSS Modules"],
  [/\bstyled-components\b/i, "styled-components"],
];

const TEST_RUNNER_MENTION_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\bvitest\b/i, "Vitest"],
  [/\bjest\b/i, "Jest"],
  [/\bpytest\b/i, "Pytest"],
  [/\bplaywright\b/i, "Playwright"],
  [/\bcypress\b/i, "Cypress"],
  [/\bgoogletest\b|\bgtest\b|\bctest\b/i, "CTest / GoogleTest"],
];

const GENERIC_IMPLICIT_OPTION_TERMS = new Set([
  "auto",
  "none",
  "default",
  "other",
  "custom",
  "basic",
  "simple",
  "minimal",
  "standard",
  "internal",
  "general",
  "clean",
  "fast",
  "team",
  "service",
  "module",
  "error",
  "public",
  "existing",
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsTermBoundarySafe(corpus: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const escaped = escapeRegExp(trimmed);
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return pattern.test(corpus);
}

function buildPromptCorpus(
  prompt: string,
  facts: readonly string[] | undefined,
  constraints: readonly string[] | undefined,
): string {
  return [prompt, ...(facts ?? []), ...(constraints ?? [])].join("\n");
}

function isSlotRelevant(
  slot: TriageSlot,
  detectedDomain: DomainId | undefined,
  corpus: string,
  workspace: WorkspaceContext,
): boolean {
  const hasDomainFilter =
    slot.relevant_domains !== undefined && slot.relevant_domains.length > 0;
  const hasKeywordFilter =
    slot.relevant_keywords !== undefined && slot.relevant_keywords.length > 0;

  if (!hasDomainFilter && !hasKeywordFilter) {
    return true;
  }

  if (
    hasDomainFilter &&
    detectedDomain !== undefined &&
    slot.relevant_domains?.includes(detectedDomain) === true
  ) {
    return true;
  }

  if (
    hasKeywordFilter &&
    slot.relevant_keywords?.some((keyword) => containsTermBoundarySafe(corpus, keyword)) === true
  ) {
    return true;
  }

  if (
    slot.auto_resolve_from === "ui_styling" &&
    workspace.ui_styling.length > 0 &&
    containsTermBoundarySafe(corpus, "ui")
  ) {
    return true;
  }

  return false;
}

function matchPatternList(
  corpus: string,
  patterns: readonly (readonly [RegExp, string])[],
): string | null {
  const matches: string[] = [];
  for (const [pattern, label] of patterns) {
    if (pattern.test(corpus) && !matches.includes(label)) {
      matches.push(label);
    }
  }
  return matches.length > 0 ? matches.join(", ") : null;
}

function tryResolveFromPrompt(slot: TriageSlot, corpus: string): AutoResolvedSlot | null {
  if (slot.auto_resolve_from === "primary_language" || slot.auto_resolve_from === "frameworks") {
    const stackMatch = matchPatternList(corpus, STACK_MENTION_PATTERNS);
    if (stackMatch !== null) {
      return {
        id: slot.id,
        label: slot.label,
        resolved_value: stackMatch,
        stage: "prompt",
        reason: "Explicitly specified in prompt or pre-extracted facts.",
      };
    }
  }

  if (slot.auto_resolve_from === "frontend_framework") {
    const frontendMatch = matchPatternList(corpus, FRONTEND_PROMPT_PATTERNS);
    if (frontendMatch !== null) {
      return {
        id: slot.id,
        label: slot.label,
        resolved_value: frontendMatch,
        stage: "prompt",
        reason: "Frontend framework explicitly specified in prompt or pre-extracted facts.",
      };
    }
  }

  if (slot.auto_resolve_from === "ui_styling") {
    const stylingMatch = matchPatternList(corpus, UI_STYLING_MENTION_PATTERNS);
    if (stylingMatch !== null) {
      return {
        id: slot.id,
        label: slot.label,
        resolved_value: stylingMatch,
        stage: "prompt",
        reason: "UI styling system specified in prompt or pre-extracted facts.",
      };
    }
  }

  if (slot.auto_resolve_from === "test_runner") {
    const runnerMatch = matchPatternList(corpus, TEST_RUNNER_MENTION_PATTERNS);
    if (runnerMatch !== null) {
      return {
        id: slot.id,
        label: slot.label,
        resolved_value: runnerMatch,
        stage: "prompt",
        reason: "Test runner specified in prompt or pre-extracted facts.",
      };
    }
  }

  for (const option of slot.options) {
    const explicitKeywords = option.keywords ?? [];
    const matchedExplicit = explicitKeywords.some((keyword) =>
      containsTermBoundarySafe(corpus, keyword),
    );
    const implicitTerms = [option.value, option.label];
    const matchedImplicit = implicitTerms.some((term) => {
      const normalized = term.trim().toLowerCase();
      return (
        normalized.length >= 4 &&
        !GENERIC_IMPLICIT_OPTION_TERMS.has(normalized) &&
        containsTermBoundarySafe(corpus, term)
      );
    });

    if (matchedExplicit || matchedImplicit) {
      return {
        id: slot.id,
        label: slot.label,
        resolved_value: `${option.label} (${option.value})`,
        stage: "prompt",
        reason: "Matched explicit choice keyword in prompt or constraints.",
      };
    }
  }

  return null;
}

function resolveKeyFromWorkspace(
  workspace: WorkspaceContext,
  key: WorkspaceAutoResolveKey,
): string | null {
  switch (key) {
    case "primary_language": {
      if (workspace.primary_language === null) {
        return null;
      }
      if (workspace.frameworks.length > 0) {
        return `${workspace.primary_language} (${workspace.frameworks.join(", ")})`;
      }
      return workspace.primary_language;
    }
    case "runtime":
      return workspace.runtime;
    case "package_manager":
      return workspace.package_manager;
    case "frameworks":
      return workspace.frameworks.length > 0 ? workspace.frameworks.join(", ") : null;
    case "frontend_framework": {
      const matched = workspace.frameworks.filter((framework) =>
        FRONTEND_FRAMEWORKS.has(framework),
      );
      return matched.length > 0 ? matched.join(", ") : null;
    }
    case "ui_styling":
      return workspace.ui_styling.length > 0 ? workspace.ui_styling.join(", ") : null;
    case "test_runner":
      return workspace.test_runner;
    case "build_system":
      return workspace.build_system;
    case "linters_formatters":
      return workspace.linters_formatters.length > 0
        ? workspace.linters_formatters.join(", ")
        : null;
  }
}

function tryResolveFromWorkspace(
  slot: TriageSlot,
  workspace: WorkspaceContext,
): AutoResolvedSlot | null {
  if (slot.auto_resolve_from === undefined) {
    return null;
  }
  const value = resolveKeyFromWorkspace(workspace, slot.auto_resolve_from);
  if (value === null) {
    return null;
  }
  return {
    id: slot.id,
    label: slot.label,
    resolved_value: value,
    stage: "workspace",
    reason: `Detected from workspace (${slot.auto_resolve_from}).`,
  };
}

function resolveDefaultOption(slot: TriageSlot): ClarificationOption {
  return slot.options.find((opt) => opt.value === slot.default) ?? slot.options[0];
}

function toDeferredSlot(slot: TriageSlot): DeferredFreedomSlot {
  const option = resolveDefaultOption(slot);
  return {
    id: slot.id,
    label: slot.label,
    default_value: option.value,
    default_label: option.label,
    tradeoff_note: option.tradeoff_note,
    delegated_to_freedom: slot.allow_creative_freedom,
  };
}

function toClarificationQuestion(slot: TriageSlot): ClarificationQuestion {
  return {
    id: slot.id,
    label: slot.label,
    priority: slot.priority,
    mode_min: slot.mode_min,
    question: slot.question,
    options: slot.options,
    default: slot.default,
    allow_creative_freedom: slot.allow_creative_freedom,
  };
}

function selectQuickQuestionsBalanced(
  quickCandidates: readonly TriageSlot[],
  maxQuickQuestions: number,
  primaryPackId?: DomainId | undefined,
): ReadonlySet<string> {
  const selectedIds = new Set<string>();
  const originOrder: string[] = [];

  for (const slot of quickCandidates) {
    if (slot.origin_pack !== undefined && !originOrder.includes(slot.origin_pack)) {
      originOrder.push(slot.origin_pack);
    }
  }

  if (originOrder.length >= 2) {
    const primaryOrigin =
      primaryPackId !== undefined && originOrder.includes(primaryPackId)
        ? primaryPackId
        : originOrder[0];
    const secondaryOrigin = originOrder.find((origin) => origin !== primaryOrigin);

    if (primaryOrigin !== undefined && secondaryOrigin !== undefined) {
      const primaryQuota = Math.ceil(maxQuickQuestions / 2);
      const secondaryQuota = Math.floor(maxQuickQuestions / 2);

      let primaryPicked = 0;
      let secondaryPicked = 0;

      for (const slot of quickCandidates) {
        if (slot.origin_pack === primaryOrigin && primaryPicked < primaryQuota) {
          selectedIds.add(slot.id);
          primaryPicked += 1;
        } else if (slot.origin_pack === secondaryOrigin && secondaryPicked < secondaryQuota) {
          selectedIds.add(slot.id);
          secondaryPicked += 1;
        }
      }
    }
  }

  for (const slot of quickCandidates) {
    if (selectedIds.size >= maxQuickQuestions) {
      break;
    }
    selectedIds.add(slot.id);
  }

  return selectedIds;
}

/**
 * Executes the 3-Stage Anti-Obvious-Question Triage Engine:
 * 1. Slot filling from prompt + host pre-extracted facts/constraints.
 * 2. Slot filling from normalized `WorkspaceContext`.
 * 3. High-impact gap ranking, balanced dual-pack mode capping (`quick` <= 4, `deep` <= 8), and freedom delegation.
 */
export function runTriageEngine(params: TriageEngineParams): TriageResult {
  const {
    slots,
    mode,
    prompt,
    detected_domain,
    primary_pack_id,
    already_specified_facts,
    detected_constraints,
    workspace,
    max_quick_questions = DEFAULT_MAX_QUICK_QUESTIONS,
    max_deep_questions = DEFAULT_MAX_DEEP_QUESTIONS,
  } = params;

  const corpus = buildPromptCorpus(prompt, already_specified_facts, detected_constraints);
  const autoResolved: AutoResolvedSlot[] = [];
  const unresolved: TriageSlot[] = [];

  for (const slot of slots) {
    if (!isSlotRelevant(slot, detected_domain, corpus, workspace)) {
      continue;
    }

    const fromPrompt = tryResolveFromPrompt(slot, corpus);
    if (fromPrompt !== null) {
      autoResolved.push(fromPrompt);
      continue;
    }

    const fromWorkspace = tryResolveFromWorkspace(slot, workspace);
    if (fromWorkspace !== null) {
      autoResolved.push(fromWorkspace);
      continue;
    }

    unresolved.push(slot);
  }

  const ranked = unresolved
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => {
      const rankDiff = PRIORITY_RANK[a.slot.priority] - PRIORITY_RANK[b.slot.priority];
      return rankDiff !== 0 ? rankDiff : a.index - b.index;
    })
    .map((entry) => entry.slot);

  const openQuestions: ClarificationQuestion[] = [];
  const defaultedSlots: DeferredFreedomSlot[] = [];

  if (mode === "auto") {
    for (const slot of ranked) {
      if (slot.mode_min === "quick") {
        defaultedSlots.push(toDeferredSlot(slot));
      }
    }
    return {
      auto_resolved: autoResolved,
      open_questions: openQuestions,
      defaulted_slots: defaultedSlots,
    };
  }

  if (mode === "quick") {
    const quickRequired = ranked.filter(
      (slot) => slot.mode_min === "quick" && slot.priority !== "optional",
    );
    const selectedIds = selectQuickQuestionsBalanced(
      quickRequired,
      max_quick_questions,
      primary_pack_id,
    );

    for (const slot of ranked) {
      if (slot.mode_min !== "quick") {
        continue;
      }
      if (selectedIds.has(slot.id)) {
        openQuestions.push(toClarificationQuestion(slot));
      } else {
        defaultedSlots.push(toDeferredSlot(slot));
      }
    }
    return {
      auto_resolved: autoResolved,
      open_questions: openQuestions,
      defaulted_slots: defaultedSlots,
    };
  }

  for (const slot of ranked) {
    if (
      (slot.priority === "optional" && slot.allow_creative_freedom) ||
      openQuestions.length >= max_deep_questions
    ) {
      defaultedSlots.push(toDeferredSlot(slot));
    } else {
      openQuestions.push(toClarificationQuestion(slot));
    }
  }

  return {
    auto_resolved: autoResolved,
    open_questions: openQuestions,
    defaulted_slots: defaultedSlots,
  };
}
