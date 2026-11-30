import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  isContainedWithin,
  resolveContainedMarkdownPath,
  validateSafeWorkspaceRoot,
} from "../core/path-safety.js";
import { type ExportSpecInput, ExportSpecInputSchema } from "../schemas/tool-inputs.js";

export interface ExportSpecResult {
  readonly status: "exported";
  readonly path: string;
  readonly relative_path: string;
  readonly bytes_written: number;
  readonly has_review_checklist: true;
}

const DEFAULT_VERIFICATION_CHECKLIST = [
  "",
  "## Verification Checklist",
  "- [ ] Acceptance criteria and constraints verified against implementation",
  "- [ ] Edge cases and failure modes reviewed",
  "- [ ] Relevant automated tests and linters pass",
].join("\n");

const CHECKLIST_ITEM_PATTERN = /^\s*[-*]\s+\[[ xX]\]\s+/m;

export function ensureVerificationChecklist(markdown: string): string {
  const trimmedEnd = markdown.trimEnd();
  if (CHECKLIST_ITEM_PATTERN.test(trimmedEnd)) {
    return `${trimmedEnd}\n`;
  }
  return `${trimmedEnd}\n${DEFAULT_VERIFICATION_CHECKLIST}\n`;
}

/**
 * Validates target containment inside an existing safe workspace, guarantees a Markdown
 * verification checklist is present, and exports `SPEC.md` (or custom `.md` path) to disk.
 */
export async function exportSpecFile(input: ExportSpecInput): Promise<ExportSpecResult> {
  const workspaceRoot = await validateSafeWorkspaceRoot(
    input.workspace_path,
    "export specification",
  );
  const { realWorkspaceRoot, normalizedRelativePath, targetPath } =
    await resolveContainedMarkdownPath({
      workspaceRoot,
      rawRelativePath: input.output_path,
      fieldName: "output_path",
    });

  let targetStat: Awaited<ReturnType<typeof fs.lstat>> | null = null;
  try {
    targetStat = await fs.lstat(targetPath);
  } catch (error) {
    const errCode =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    if (errCode !== "ENOENT") {
      throw error;
    }
  }

  if (targetStat !== null) {
    if (targetStat.isSymbolicLink()) {
      throw new Error(
        `output_path '${input.output_path}' targets a symbolic link and cannot be written.`,
      );
    }
    const realTargetPath = await fs.realpath(targetPath);
    if (!isContainedWithin(realWorkspaceRoot, realTargetPath)) {
      throw new Error(
        `output_path '${input.output_path}' follows a symlink outside the workspace boundary.`,
      );
    }
    if (!input.overwrite) {
      throw new Error(
        `Target file '${normalizedRelativePath}' already exists and overwrite is false.`,
      );
    }
  }

  const finalMarkdown = ensureVerificationChecklist(input.specification_markdown);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.writeFile(targetPath, finalMarkdown, "utf8");

  return {
    status: "exported",
    path: targetPath,
    relative_path: path.relative(workspaceRoot, targetPath).replace(/\\/g, "/"),
    bytes_written: Buffer.byteLength(finalMarkdown, "utf8"),
    has_review_checklist: true,
  };
}

/**
 * Registers the `export_spec` MCP tool to save refined specifications safely to disk.
 */
export function registerExportSpecTool(server: McpServer): void {
  server.registerTool(
    "export_spec",
    {
      title: "Export Specification",
      description:
        "Safely write a refined Hone Markdown specification (such as SPEC.md) inside the validated workspace after explicit user confirmation. Enforces strict workspace containment, rejects traversal or secret filenames, and ensures a verification checklist is present.",
      inputSchema: ExportSpecInputSchema,
    },
    async (input) => {
      try {
        const result = await exportSpecFile(input);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ status: "error", message }, null, 2),
            },
          ],
        };
      }
    },
  );
}
