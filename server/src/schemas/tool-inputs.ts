import { z } from "zod";
import { type WorkspaceAutoResolveKey, WorkspaceAutoResolveKeySchema } from "./workspace.js";

/**
 * Supported refinement depth modes for Hone.
 */
export const OPERATING_MODES = ["auto", "quick", "deep"] as const;

export const OperatingModeSchema = z.enum(OPERATING_MODES);

export type OperatingMode = z.infer<typeof OperatingModeSchema>;

/**
 * Supported domain identifiers across the planned Domain Pack ecosystem.
 */
export const DOMAIN_IDS = [
  "coding-architecture",
  "ui-ux-design",
  "debug-refactor-review",
  "product-api-spec",
  "general-catchall",
] as const;

export type BuiltinDomainId = (typeof DOMAIN_IDS)[number];

export const CustomDomainIdSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Domain ID must be lowercase kebab-case.");

export const DomainIdSchema = z.union([z.enum(DOMAIN_IDS), CustomDomainIdSchema]);

export type DomainId = BuiltinDomainId | (string & {});

/**
 * Priority tiers used when ranking unresolved clarification slots.
 */
export const SLOT_PRIORITIES = ["critical", "high", "optional"] as const;

export const SlotPrioritySchema = z.enum(SLOT_PRIORITIES);

export type SlotPriority = z.infer<typeof SlotPrioritySchema>;

/**
 * Minimum interactive mode required before surfacing a clarification question.
 */
export const QUESTION_MIN_MODES = ["quick", "deep"] as const;

export const QuestionMinModeSchema = z.enum(QUESTION_MIN_MODES);

export type QuestionMinMode = z.infer<typeof QuestionMinModeSchema>;

/**
 * Single selectable choice for a clarification slot, paired with an explicit trade-off note.
 */
export const ClarificationOptionSchema = z.object({
  value: z.string().trim().min(1),
  label: z.string().trim().min(1),
  tradeoff_note: z.string().trim().min(1),
  keywords: z.array(z.string().trim().min(1)).optional(),
});

export interface ClarificationOption {
  readonly value: string;
  readonly label: string;
  readonly tradeoff_note: string;
  readonly keywords?: readonly string[] | undefined;
}

/**
 * Strongly typed clarification question definition consumed by the Interaction Adapter.
 */
export const ClarificationQuestionSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1),
  priority: SlotPrioritySchema,
  mode_min: QuestionMinModeSchema,
  question: z.string().trim().min(1),
  options: z.tuple([ClarificationOptionSchema]).rest(ClarificationOptionSchema),
  default: z.string().trim().min(1),
  allow_creative_freedom: z.boolean(),
});

export interface ClarificationQuestion {
  readonly id: string;
  readonly label: string;
  readonly priority: SlotPriority;
  readonly mode_min: QuestionMinMode;
  readonly question: string;
  readonly options: readonly [ClarificationOption, ...ClarificationOption[]];
  readonly default: string;
  readonly allow_creative_freedom: boolean;
}

/**
 * Triage-aware slot extending a clarification question with workspace auto-resolution
 * and topic-relevance metadata.
 */
export const TriageSlotSchema = ClarificationQuestionSchema.extend({
  auto_resolve_from: WorkspaceAutoResolveKeySchema.optional(),
  relevant_domains: z.array(DomainIdSchema).optional(),
  relevant_keywords: z.array(z.string().trim().min(1)).optional(),
  origin_pack: DomainIdSchema.optional(),
});

export interface TriageSlot extends ClarificationQuestion {
  readonly auto_resolve_from?: WorkspaceAutoResolveKey | undefined;
  readonly relevant_domains?: readonly DomainId[] | undefined;
  readonly relevant_keywords?: readonly string[] | undefined;
  readonly origin_pack?: DomainId | undefined;
}

/**
 * Input schema for the `ping` connectivity verification tool.
 */
export const PingInputSchema = z.object({
  message: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Optional message echoed back to verify round-trip connectivity."),
});

/**
 * Full input schema for the primary `refine_prompt` tool.
 */
export const RefinePromptInputSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .describe("Raw underspecified user prompt to refine into a structured specification."),
  mode: OperatingModeSchema.default("quick").describe(
    "Refinement depth: auto (zero-interruption defaults), quick (2-4 high-impact questions), or deep (comprehensive specification interview).",
  ),
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional path to the active project workspace."),
  detected_domain: DomainIdSchema.optional().describe(
    "Domain hint pre-classified by the host LLM. Always populate this field, especially for non-English user prompts where English keyword routing would otherwise fall back.",
  ),
  secondary_domain: DomainIdSchema.optional().describe(
    "Optional secondary domain hint for dual-pack composition on cross-domain prompts.",
  ),
  already_specified_facts: z
    .array(z.string().trim().min(1))
    .max(30)
    .optional()
    .describe(
      "List of concrete facts, technologies, or requirements already explicitly stated in the prompt, normalized into concise English (especially for non-English prompts).",
    ),
  detected_constraints: z
    .array(z.string().trim().min(1))
    .max(30)
    .optional()
    .describe(
      "List of hard constraints (stack, security, compatibility, performance) already stated in the prompt, normalized into concise English (especially for non-English prompts).",
    ),
  answers: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      "Map of question IDs to selected option values or custom answers collected during conversational fallback.",
    ),
  custom_notes: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe("Optional free-form user notes or custom overrides collected alongside answers."),
  skip_questions: z
    .boolean()
    .optional()
    .describe(
      "When true, bypasses interactive clarification and resolves open slots with recommended defaults.",
    ),
});

export type RefinePromptInput = z.infer<typeof RefinePromptInputSchema>;

/**
 * Argument schema shared by the `/refine-auto`, `/refine-quick`, and `/refine-deep` prompts.
 */
export const RefinePromptSlashArgsSchema = z.object({
  prompt: z.string().trim().min(1).describe("Raw prompt or feature idea to refine."),
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional path to the active project workspace."),
});

export const ExportSpecInputSchema = z.object({
  specification_markdown: z
    .string()
    .trim()
    .min(1)
    .describe("Final Markdown specification content to export into the workspace."),
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional workspace root directory where the specification file should be written."),
  output_path: z
    .string()
    .trim()
    .min(1)
    .default("SPEC.md")
    .describe(
      "Relative workspace path for the exported Markdown file (defaults to 'SPEC.md'; must stay inside the workspace and use .md).",
    ),
  overwrite: z
    .boolean()
    .default(true)
    .describe("Whether to overwrite the target file if it already exists."),
});

export type ExportSpecInput = z.infer<typeof ExportSpecInputSchema>;

/**
 * Strict Git ref validation pattern rejecting shell metacharacters and leading hyphens
 * to prevent CLI flag injection when passed to `git`.
 */
export const GIT_REF_REGEX = /^(?!-)[a-zA-Z0-9._/~^-]{1,100}$/;

export const GitRefSchema = z
  .string()
  .trim()
  .regex(
    GIT_REF_REGEX,
    "git_ref must match /^[a-zA-Z0-9._/~^-]{1,100}$/ and must not start with '-'.",
  );

/**
 * Input schema for the `verify_against_spec` MCP tool.
 */
export const VerifyAgainstSpecInputSchema = z.object({
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional workspace root directory to inspect and verify against a specification."),
  spec_path: z
    .string()
    .trim()
    .min(1)
    .default("SPEC.md")
    .describe(
      "Relative workspace path to the Markdown specification file (defaults to 'SPEC.md'; must stay inside the workspace and use .md).",
    ),
  git_ref: GitRefSchema.optional().describe(
    "Optional Git ref (branch, tag, or commit such as 'HEAD') to diff against. Must match /^[a-zA-Z0-9._/~^-]{1,100}$/ without a leading hyphen.",
  ),
  include_diff_excerpt: z
    .boolean()
    .default(true)
    .describe(
      "When true, includes a bounded unified diff excerpt (up to 24 KB) excluding secrets, lockfiles, and binary files.",
    ),
});

export type VerifyAgainstSpecInput = z.infer<typeof VerifyAgainstSpecInputSchema>;

/**
 * Argument schema for the `/verify-spec` slash-prompt.
 */
export const VerifySpecSlashArgsSchema = z.object({
  spec_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional relative workspace path to the Markdown specification (defaults to 'SPEC.md')."),
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional path to the active project workspace."),
  git_ref: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional Git ref to diff against (for example 'HEAD' or 'main')."),
});
