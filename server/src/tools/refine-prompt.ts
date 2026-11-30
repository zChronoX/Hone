import type { McpServer } from "@modelcontextprotocol/server";
import { runInteractionAdapter } from "../core/elicitation.js";
import { resolveWorkspaceDomainPacks, routeDomainPack } from "../core/router.js";
import { scanWorkspace } from "../core/scanner.js";
import { synthesizeSpecification } from "../core/synthesizer.js";
import { runTriageEngine } from "../core/triage.js";
import type { DomainPack } from "../schemas/domain-pack.js";
import { type DomainId, RefinePromptInputSchema } from "../schemas/tool-inputs.js";

const HOST_PRESENTATION_DIRECTIVE =
  "HOST PRESENTATION DIRECTIVE: Output the complete '# Hone Refined Specification' Markdown document above verbatim in your chat response so the user can read and copy it directly. Do not replace it with a brief summary. Unless the user explicitly asked you to implement code immediately, pause after presenting the specification and wait for confirmation.";

/**
 * Registers the primary `refine_prompt` tool wired to the silent Workspace Scanner,
 * Domain Pack Router, 3-stage Triage Engine, Dual-Path Interaction Adapter, and Spec Synthesizer.
 */
export function registerRefinePromptTool(
  server: McpServer,
  packs: ReadonlyMap<DomainId, DomainPack>,
): void {
  server.registerTool(
    "refine_prompt",
    {
      title: "Refine Prompt",
      description:
        "Transform an underspecified prompt into a structured 5-section technical or design specification using silent workspace discovery, Domain Pack routing, 3-stage triage, and native Elicitation or conversational fallback. Always populate 'detected_domain' (and 'secondary_domain' when cross-domain) and normalize explicit facts and constraints into concise English entries in 'already_specified_facts' and 'detected_constraints' -- especially when the user prompt is not in English (e.g., Italian or other languages) -- so routing and slot triage remain accurate. IMPORTANT: When this tool returns '# Hone Refined Specification', you MUST output the complete Markdown specification verbatim in your chat response rather than summarizing it.",
      inputSchema: RefinePromptInputSchema,
    },
    async (input, ctx) => {
      const scannedWorkspace = await scanWorkspace(input.workspace_path);
      const safeWorkspaceRoot =
        scannedWorkspace.status === "scanned" || scannedWorkspace.status === "empty"
          ? scannedWorkspace.resolved_path
          : null;
      const effectivePacks = resolveWorkspaceDomainPacks(packs, safeWorkspaceRoot).packs;

      const route = routeDomainPack({
        packs: effectivePacks,
        prompt: input.prompt,
        detected_domain: input.detected_domain,
        secondary_domain: input.secondary_domain,
        already_specified_facts: input.already_specified_facts,
        detected_constraints: input.detected_constraints,
        workspace: scannedWorkspace,
      });

      const triage = runTriageEngine({
        slots: route.pack.slots,
        mode: input.mode,
        prompt: input.prompt,
        detected_domain: route.pack.id,
        primary_pack_id: route.primary_pack.id,
        already_specified_facts: input.already_specified_facts,
        detected_constraints: input.detected_constraints,
        workspace: route.focused_workspace,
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

      const specification = synthesizeSpecification({
        prompt: input.prompt,
        mode: input.mode,
        resolution_source: outcome.resolution_source,
        pack: route.pack,
        secondary_pack: route.secondary_pack,
        matched_by: route.matched_by,
        workspace: route.focused_workspace,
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
