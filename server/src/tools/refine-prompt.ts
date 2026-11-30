import type { McpServer } from "@modelcontextprotocol/server";
import {
  BOOTSTRAP_TRIAGE_SLOTS,
  renderRefinedSpecification,
} from "../core/bootstrap-slots.js";
import { runInteractionAdapter } from "../core/elicitation.js";
import { scanWorkspace } from "../core/scanner.js";
import { runTriageEngine } from "../core/triage.js";
import { RefinePromptInputSchema } from "../schemas/tool-inputs.js";

const HOST_PRESENTATION_DIRECTIVE =
  "HOST PRESENTATION DIRECTIVE: Output the complete '# Hone Refined Specification' Markdown document above verbatim in your chat response so the user can read and copy it directly. Do not replace it with a brief summary. Unless the user explicitly asked you to implement code immediately, pause after presenting the specification and wait for confirmation.";

/**
 * Registers the primary `refine_prompt` tool wired to the silent Workspace Scanner,
 * 3-stage Triage Engine, and Dual-Path Interaction Adapter.
 */
export function registerRefinePromptTool(server: McpServer): void {
  server.registerTool(
    "refine_prompt",
    {
      title: "Refine Prompt",
      description:
        "Transform an underspecified prompt into a structured 5-section technical or design specification using silent workspace discovery, 3-stage triage, and native Elicitation or conversational fallback. IMPORTANT: When this tool returns '# Hone Refined Specification', you MUST output the complete Markdown specification verbatim in your chat response rather than summarizing it.",
      inputSchema: RefinePromptInputSchema,
    },
    async (input, ctx) => {
      const workspace = await scanWorkspace(input.workspace_path);

      const triage = runTriageEngine({
        slots: BOOTSTRAP_TRIAGE_SLOTS,
        mode: input.mode,
        prompt: input.prompt,
        detected_domain: input.detected_domain,
        already_specified_facts: input.already_specified_facts,
        detected_constraints: input.detected_constraints,
        workspace,
      });

      const outcome = runInteractionAdapter({
        mode: input.mode,
        questions: triage.open_questions,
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

      const specification = renderRefinedSpecification({
        prompt: input.prompt,
        mode: input.mode,
        resolution_source: outcome.resolution_source,
        workspace,
        detected_domain: input.detected_domain,
        already_specified_facts: input.already_specified_facts,
        detected_constraints: input.detected_constraints,
        auto_resolved: triage.auto_resolved,
        decisions: outcome.decisions,
        defaulted_slots: triage.defaulted_slots,
        custom_notes: outcome.custom_notes,
      });

      return {
        content: [
          {
            type: "text",
            text: specification,
            annotations: {
              audience: ["user", "assistant"],
              priority: 1,
            },
          },
          {
            type: "text",
            text: HOST_PRESENTATION_DIRECTIVE,
            annotations: {
              audience: ["assistant"],
              priority: 0.9,
            },
          },
        ],
      };
    },
  );
}
