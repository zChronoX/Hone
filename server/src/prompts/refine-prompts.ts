import type { McpServer } from "@modelcontextprotocol/server";
import { type OperatingMode, RefinePromptSlashArgsSchema } from "../schemas/tool-inputs.js";

interface SlashPromptConfig {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly mode: OperatingMode;
  readonly behaviorSummary: string;
}

const SLASH_PROMPT_CONFIGS: readonly SlashPromptConfig[] = [
  {
    name: "refine-auto",
    title: "Refine Prompt (Auto)",
    description:
      "Silently refine a prompt into a structured specification using workspace context and recommended defaults without interrupting flow.",
    mode: "auto",
    behaviorSummary: "Apply workspace context and defaults silently without asking interactive questions.",
  },
  {
    name: "refine-quick",
    title: "Refine Prompt (Quick)",
    description:
      "Refine a prompt into a structured specification by resolving only the 2-4 highest-impact gaps via Elicitation or a single fallback turn.",
    mode: "quick",
    behaviorSummary: "Surface only high-impact choices with trade-offs and defaults after triage.",
  },
  {
    name: "refine-deep",
    title: "Refine Prompt (Deep)",
    description:
      "Run a comprehensive refinement interview covering scope, architecture, edge cases, acceptance criteria, and review checklist.",
    mode: "deep",
    behaviorSummary: "Run the full structured specification interview after workspace triage.",
  },
];

function buildPromptInstruction(
  mode: OperatingMode,
  behaviorSummary: string,
  rawPrompt: string,
  workspacePath: string | undefined,
): string {
  const workspaceLine =
    workspacePath !== undefined && workspacePath.trim().length > 0
      ? `Pass \`workspace_path: "${workspacePath.trim()}"\`.`
      : "Include the active workspace path in `workspace_path` if available in your context.";

  return [
    `Call the \`refine_prompt\` tool with \`mode: "${mode}"\` and \`prompt\` set to the user request below.`,
    behaviorSummary,
    workspaceLine,
    "Pre-populate `detected_domain`, `already_specified_facts`, and `detected_constraints` from facts already explicit in the request.",
    "If `refine_prompt` returns `needs_clarification`, ask the listed questions concisely in a single message (showing defaults and trade-offs), then call `refine_prompt` once more passing `answers` and optional `custom_notes`.",
    "Once you receive '# Hone Refined Specification', render the full Markdown specification verbatim in your chat reply so the user can inspect and copy it directly (never collapse it into a short summary). Unless the user explicitly requested immediate implementation, pause after presenting the specification and ask whether to proceed.",
    ...(mode === "deep"
      ? [
          "If the user confirms they want to save the refined specification to disk (for example `SPEC.md`), call `export_spec` with the Markdown text.",
        ]
      : []),
    "",
    "User prompt:",
    rawPrompt,
  ].join("\n");
}

/**
 * Registers the three Hone slash-prompts (`refine-auto`, `refine-quick`, `refine-deep`).
 */
export function registerRefinePrompts(server: McpServer): void {
  for (const config of SLASH_PROMPT_CONFIGS) {
    server.registerPrompt(
      config.name,
      {
        title: config.title,
        description: config.description,
        argsSchema: RefinePromptSlashArgsSchema,
      },
      ({ prompt, workspace_path }) => ({
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: buildPromptInstruction(
                config.mode,
                config.behaviorSummary,
                prompt,
                workspace_path,
              ),
            },
          },
        ],
      }),
    );
  }
}
