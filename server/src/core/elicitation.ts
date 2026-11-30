import {
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  type ElicitRequestFormParams,
  type InputRequiredResult,
  type ServerContext,
  type StringSchema,
  type TitledSingleSelectEnumSchema,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import type {
  ClarificationOption,
  ClarificationQuestion,
  OperatingMode,
} from "../schemas/tool-inputs.js";

export const ELICITATION_REQUEST_KEY = "clarification";
export const CUSTOM_NOTES_FIELD = "custom_notes";

export type ClarificationFallbackReason =
  | "elicitation_unsupported"
  | "elicitation_declined";

export type ResolutionSource =
  | "no_open_questions"
  | "auto_mode"
  | "skip_questions"
  | "fallback_answers"
  | "elicitation_accepted"
  | "elicitation_cancelled_defaults";

export type DecisionValueSource = "elicitation" | "fallback_answer" | "default";

export interface ResolvedSlotDecision {
  readonly id: string;
  readonly label: string;
  readonly selected_value: string;
  readonly selected_label: string;
  readonly tradeoff_note: string;
  readonly source: DecisionValueSource;
  readonly allow_creative_freedom: boolean;
}

export interface NeedsClarificationQuestionItem {
  readonly id: string;
  readonly label: string;
  readonly question: string;
  readonly default: string;
  readonly options: readonly ClarificationOption[];
}

export interface NeedsClarificationPayload {
  readonly status: "needs_clarification";
  readonly reason: ClarificationFallbackReason;
  readonly mode: "quick" | "deep";
  readonly questions: readonly NeedsClarificationQuestionItem[];
  readonly custom_notes_prompt: string;
  readonly host_instructions: string;
}

export type InteractionOutcome =
  | { readonly kind: "input_required"; readonly result: InputRequiredResult }
  | { readonly kind: "needs_clarification"; readonly payload: NeedsClarificationPayload }
  | {
      readonly kind: "resolved";
      readonly resolution_source: ResolutionSource;
      readonly decisions: readonly ResolvedSlotDecision[];
      readonly custom_notes: string | null;
    };

export interface InteractionAdapterParams {
  readonly mode: OperatingMode;
  readonly questions: readonly ClarificationQuestion[];
  readonly answers: Record<string, string> | undefined;
  readonly custom_notes: string | undefined;
  readonly skip_questions: boolean | undefined;
  readonly ctx: ServerContext;
  readonly getLegacyCapabilities: () => ClientCapabilities | undefined;
}

/**
 * Resolves the client capabilities for the current request across both
 * 2026-07-28 (`_meta` envelope) and 2025-era (`initialize`) connections.
 */
export function resolveRequestClientCapabilities(
  ctx: ServerContext,
  getLegacyCapabilities: () => ClientCapabilities | undefined,
): ClientCapabilities | undefined {
  const envelope = ctx.mcpReq.envelope as Readonly<Record<string, unknown>> | undefined;
  const envelopeCapabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY];
  if (typeof envelopeCapabilities === "object" && envelopeCapabilities !== null) {
    return envelopeCapabilities as ClientCapabilities;
  }
  return getLegacyCapabilities();
}

/**
 * Checks whether the client supports MCP form-mode elicitation.
 * Accepts explicit `elicitation.form` or bare `elicitation: {}` (implied form support),
 * while rejecting URL-only `elicitation: { url: {} }`.
 */
export function supportsFormElicitation(capabilities: ClientCapabilities | undefined): boolean {
  const elicitation = capabilities?.elicitation;
  if (elicitation === undefined || typeof elicitation !== "object" || elicitation === null) {
    return false;
  }

  if (elicitation.form !== undefined) {
    return true;
  }

  return elicitation.url === undefined;
}

/**
 * Builds a flat MCP Form-Mode `requestedSchema` compliant with SEP-1330 `oneOf` titled enums,
 * encoding concise trade-off notes inside each option title alongside an optional `custom_notes` field.
 */
export function buildElicitationFormSchema(
  questions: readonly ClarificationQuestion[],
): ElicitRequestFormParams["requestedSchema"] {
  if (questions.length === 0) {
    throw new Error("Cannot build an elicitation form schema with zero questions.");
  }

  const properties: ElicitRequestFormParams["requestedSchema"]["properties"] = {};
  const required: string[] = [];

  for (const question of questions) {
    if (question.id === CUSTOM_NOTES_FIELD) {
      throw new Error(`Question ID '${CUSTOM_NOTES_FIELD}' is reserved for free-text notes.`);
    }

    const enumSchema: TitledSingleSelectEnumSchema = {
      type: "string",
      title: question.label,
      description: question.question,
      oneOf: question.options.map((option) => ({
        const: option.value,
        title: `${option.label} - ${option.tradeoff_note}`,
      })),
      default: question.default,
    };

    properties[question.id] = enumSchema;
    required.push(question.id);
  }

  const notesSchema: StringSchema = {
    type: "string",
    title: "Custom Notes or Overrides (Optional)",
    description: "Add extra requirements, constraints, or override any selection above.",
    maxLength: 2000,
  };
  properties[CUSTOM_NOTES_FIELD] = notesSchema;

  return {
    type: "object",
    properties,
    required,
  };
}

function normalizeOptionalText(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function mergeCustomNotes(primary: string | null, secondary: string | null): string | null {
  if (primary !== null && secondary !== null) {
    return primary === secondary ? primary : `${primary}\n${secondary}`;
  }
  return primary ?? secondary;
}

function findOptionOrDefault(
  question: ClarificationQuestion,
  value: string,
): ClarificationOption | undefined {
  return question.options.find((option) => option.value === value);
}

function resolveDefaultOption(question: ClarificationQuestion): ClarificationOption {
  const matched = findOptionOrDefault(question, question.default);
  return matched ?? question.options[0];
}

function resolveSingleDecision(
  question: ClarificationQuestion,
  rawAnswer: string | undefined,
  answerSource: Exclude<DecisionValueSource, "default">,
  allowCustomText: boolean,
): ResolvedSlotDecision {
  const normalized = normalizeOptionalText(rawAnswer);
  if (normalized !== null) {
    const matchedOption = findOptionOrDefault(question, normalized);
    if (matchedOption !== undefined) {
      return {
        id: question.id,
        label: question.label,
        selected_value: matchedOption.value,
        selected_label: matchedOption.label,
        tradeoff_note: matchedOption.tradeoff_note,
        source: answerSource,
        allow_creative_freedom: question.allow_creative_freedom,
      };
    }

    if (allowCustomText) {
      return {
        id: question.id,
        label: question.label,
        selected_value: normalized,
        selected_label: normalized,
        tradeoff_note: "Custom user-specified requirement overriding preset options.",
        source: answerSource,
        allow_creative_freedom: false,
      };
    }
  }

  const fallbackOption = resolveDefaultOption(question);
  return {
    id: question.id,
    label: question.label,
    selected_value: fallbackOption.value,
    selected_label: fallbackOption.label,
    tradeoff_note: fallbackOption.tradeoff_note,
    source: "default",
    allow_creative_freedom: question.allow_creative_freedom,
  };
}

function resolveDecisionsMap(
  questions: readonly ClarificationQuestion[],
  values: Readonly<Record<string, unknown>> | undefined,
  answerSource: Exclude<DecisionValueSource, "default">,
  allowCustomText: boolean,
): readonly ResolvedSlotDecision[] {
  return questions.map((question) => {
    const candidate = values?.[question.id];
    const stringValue = typeof candidate === "string" ? candidate : undefined;
    return resolveSingleDecision(question, stringValue, answerSource, allowCustomText);
  });
}

function validateElicitationContent(
  questions: readonly ClarificationQuestion[],
  rawContent: Record<string, unknown> | undefined,
): Record<string, string | undefined> {
  const shape: Record<string, z.ZodType<string | undefined>> = {
    [CUSTOM_NOTES_FIELD]: z.string().max(2000).optional(),
  };

  for (const question of questions) {
    shape[question.id] = z.string().optional();
  }

  const validator = z.object(shape).passthrough();
  const parsed = validator.safeParse(rawContent ?? {});
  if (!parsed.success) {
    return {};
  }

  const validated: Record<string, string | undefined> = {};
  for (const key of Object.keys(shape)) {
    const value = parsed.data[key];
    if (typeof value === "string") {
      validated[key] = value;
    }
  }
  return validated;
}

function buildNeedsClarificationPayload(
  mode: "quick" | "deep",
  questions: readonly ClarificationQuestion[],
  reason: ClarificationFallbackReason,
): NeedsClarificationPayload {
  return {
    status: "needs_clarification",
    reason,
    mode,
    questions: questions.map((question) => ({
      id: question.id,
      label: question.label,
      question: question.question,
      default: question.default,
      options: question.options,
    })),
    custom_notes_prompt:
      "Optional: add any extra constraints, preferences, or custom overrides to include in the specification.",
    host_instructions:
      "Ask the user these clarification questions concisely in a single message (showing the recommended defaults and trade-offs), then call refine_prompt again passing their selections in `answers` (keyed by question `id`) and any extra instructions in `custom_notes`. If the user wants defaults, call refine_prompt with `skip_questions: true`.",
  };
}

/**
 * Executes the Dual-Path Interaction Adapter:
 * - Path A: Native MCP Form-Mode Elicitation via `inputRequired.elicit(...)` / `inputResponse(...)`.
 * - Path B: Stateless conversational fallback (`needs_clarification`) with single-pass anti-loop protection.
 */
export function runInteractionAdapter(params: InteractionAdapterParams): InteractionOutcome {
  const { mode, questions, answers, custom_notes, skip_questions, ctx, getLegacyCapabilities } =
    params;
  const suppliedNotes = normalizeOptionalText(custom_notes);

  if (mode === "auto") {
    return {
      kind: "resolved",
      resolution_source: "auto_mode",
      decisions: resolveDecisionsMap(questions, answers, "fallback_answer", true),
      custom_notes: suppliedNotes,
    };
  }

  if (questions.length === 0) {
    return {
      kind: "resolved",
      resolution_source: "no_open_questions",
      decisions: [],
      custom_notes: suppliedNotes,
    };
  }

  if (skip_questions === true) {
    return {
      kind: "resolved",
      resolution_source: "skip_questions",
      decisions: resolveDecisionsMap(questions, answers, "fallback_answer", true),
      custom_notes: suppliedNotes,
    };
  }

  if (answers !== undefined) {
    return {
      kind: "resolved",
      resolution_source: "fallback_answers",
      decisions: resolveDecisionsMap(questions, answers, "fallback_answer", true),
      custom_notes: suppliedNotes,
    };
  }

  const elicitView = inputResponse(ctx.mcpReq.inputResponses, ELICITATION_REQUEST_KEY);
  if (elicitView.kind === "elicit") {
    if (elicitView.action === "accept") {
      const validatedContent = validateElicitationContent(questions, elicitView.content);
      const formNotes = normalizeOptionalText(validatedContent[CUSTOM_NOTES_FIELD]);
      return {
        kind: "resolved",
        resolution_source: "elicitation_accepted",
        decisions: resolveDecisionsMap(questions, validatedContent, "elicitation", false),
        custom_notes: mergeCustomNotes(suppliedNotes, formNotes),
      };
    }

    if (elicitView.action === "cancel") {
      return {
        kind: "resolved",
        resolution_source: "elicitation_cancelled_defaults",
        decisions: resolveDecisionsMap(questions, undefined, "elicitation", false),
        custom_notes: suppliedNotes,
      };
    }

    return {
      kind: "needs_clarification",
      payload: buildNeedsClarificationPayload(mode, questions, "elicitation_declined"),
    };
  }

  const capabilities = resolveRequestClientCapabilities(ctx, getLegacyCapabilities);
  if (supportsFormElicitation(capabilities)) {
    const requestedSchema = buildElicitationFormSchema(questions);
    const message = `Hone (${mode} mode): Confirm key decisions to refine your prompt. Recommended defaults are preselected; add optional custom notes below.`;

    return {
      kind: "input_required",
      result: inputRequired({
        inputRequests: {
          [ELICITATION_REQUEST_KEY]: inputRequired.elicit({
            mode: "form",
            message,
            requestedSchema,
          }),
        },
      }),
    };
  }

  return {
    kind: "needs_clarification",
    payload: buildNeedsClarificationPayload(mode, questions, "elicitation_unsupported"),
  };
}
