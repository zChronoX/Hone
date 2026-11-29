import type { McpServer } from "@modelcontextprotocol/server";
import { RefinePromptStubInputSchema } from "../schemas/tool-inputs.js";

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
 * Registers the Phase 0 stub for `refine_prompt`.
 * Full elicitation, workspace scanning, triage, and synthesis are added in Phases 1-3.
 */
export function registerRefinePromptTool(server: McpServer): void {
  server.registerTool(
    "refine_prompt",
    {
      title: "Refine Prompt",
      description:
        "Transform an underspecified prompt into a structured technical or design specification (Phase 0 stub).",
      inputSchema: RefinePromptStubInputSchema,
    },
    async ({ prompt, mode, workspace_path }) => {
      const resolvedWorkspace = resolveCandidateWorkspace(workspace_path);
      const previewLimit = 120;
      const promptPreview =
        prompt.length > previewLimit ? `${prompt.slice(0, previewLimit)}...` : prompt;

      const payload = {
        status: "stub_ready",
        phase: 0,
        mode,
        resolved_workspace: resolvedWorkspace,
        prompt_length: prompt.length,
        prompt_preview: promptPreview,
        note: "Phase 0 connectivity stub. Protocol elicitation, workspace scanning, triage, and Domain Packs will be wired in Phases 1-3.",
      };

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(payload, null, 2),
          },
        ],
      };
    },
  );
}
