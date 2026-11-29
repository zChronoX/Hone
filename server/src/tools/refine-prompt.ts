import type { McpServer } from "@modelcontextprotocol/server";
import { runInteractionAdapter } from "../core/elicitation.js";
import {
  renderPhase1Specification,
  selectPhase1Questions,
} from "../core/phase1-skeleton.js";
import { RefinePromptInputSchema } from "../schemas/tool-inputs.js";

/**
 * Resolves a candidate workspace directory using the explicit parameter,
 * the `HONE_WORKSPACE` environment variable, or `process.cwd()`.
 */
function resolveCandidateWorkspace(explicitPath: string | undefined): string {
  if (explicitPath !== undefined) {
    return explicitPath;
  }

  const envWorkspace = process.env["HONE_WORKSPACE"]?.trim();
  if (envWorkspace !== undefined && envWorkspace.length > 0) {
    return envWorkspace;
  }

  return process.cwd();
}

/**
 * Registers the primary `refine_prompt` tool wired to the Phase 1 Dual-Path
 * Interaction Adapter (native Elicitation + stateless conversational fallback).
 */
export function registerRefinePromptTool(server: McpServer): void {
  server.registerTool(
    "refine_prompt",
    {
      title: "Refine Prompt",
      description:
        "Transform an underspecified prompt into a structured technical or design specification using auto, quick, or deep mode with native Elicitation or conversational fallback.",
      inputSchema: RefinePromptInputSchema,
    },
    async (input, ctx) => {
      const resolvedWorkspace = resolveCandidateWorkspace(input.workspace_path);
      const questions = selectPhase1Questions(input.mode);

      const outcome = runInteractionAdapter({
        mode: input.mode,
        questions,
        answers: input.answers,
        custom_notes: input.custom_notes,
        skip_questions: input.skip_questions,
        ctx,
        getLegacyCapabilities: () => server.server.getClientCapabilities(),
      });

      if (outcome.kind === "input_required") {
        return outcome.result;
      }

      if (outcome.kind === "needs_clarification") {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(outcome.payload, null, 2),
            },
          ],
        };
      }

      const specification = renderPhase1Specification({
        prompt: input.prompt,
        mode: input.mode,
        resolution_source: outcome.resolution_source,
        resolved_workspace: resolvedWorkspace,
        detected_domain: input.detected_domain,
        already_specified_facts: input.already_specified_facts,
        detected_constraints: input.detected_constraints,
        decisions: outcome.decisions,
        custom_notes: outcome.custom_notes,
      });

      return {
        content: [
          {
            type: "text",
            text: specification,
          },
        ],
      };
    },
  );
}
