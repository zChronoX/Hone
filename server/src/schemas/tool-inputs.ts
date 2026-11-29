import { z } from "zod";

/**
 * Supported refinement depth modes for Hone.
 */
export const OPERATING_MODES = ["auto", "quick", "deep"] as const;

export const OperatingModeSchema = z.enum(OPERATING_MODES);

export type OperatingMode = z.infer<typeof OperatingModeSchema>;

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
 * Phase 0 stub input schema for the primary `refine_prompt` tool.
 */
export const RefinePromptStubInputSchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1)
    .describe("Raw underspecified user prompt to refine into a structured specification."),
  mode: OperatingModeSchema.default("quick").describe(
    "Refinement depth: auto (zero-interruption defaults), quick (2-4 high-impact questions), or deep (full spec interview).",
  ),
  workspace_path: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Optional path to the active project workspace."),
});
