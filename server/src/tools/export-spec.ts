import fs from "node:fs/promises";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { isForbiddenFileName, scanWorkspace } from "../core/scanner.js";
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
const BLOCKED_SEGMENTS = new Set([".git", "node_modules"]);

function validateRelativeMarkdownPath(outputPath: string): string {
  const trimmed = outputPath.trim();
  if (trimmed.length === 0) {
    throw new Error("output_path must not be empty.");
  }

  if (trimmed.includes("\0")) {
    throw new Error("output_path contains invalid null bytes.");
  }

  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("\\\\")) {
    throw new Error(`output_path '${trimmed}' must be relative to the workspace root.`);
  }

  const rawSegments = trimmed.split(/[\\/]+/);
  for (const segment of rawSegments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`output_path '${trimmed}' contains an invalid or escaping path segment.`);
    }
    if (BLOCKED_SEGMENTS.has(segment.toLowerCase())) {
      throw new Error(`output_path '${trimmed}' cannot target protected directory '${segment}'.`);
    }
  }

  const fileName = rawSegments[rawSegments.length - 1];
  if (fileName === undefined || isForbiddenFileName(fileName)) {
    throw new Error(`output_path '${trimmed}' targets a forbidden or secret filename.`);
  }

  if (path.extname(fileName).toLowerCase() !== ".md") {
    throw new Error(`output_path '${trimmed}' must use a .md Markdown extension.`);
  }

  return rawSegments.join(path.sep);
}

async function resolveNearestRealParent(dirPath: string): Promise<string> {
  let current = dirPath;
  while (true) {
    try {
      return await fs.realpath(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return current;
      }
      current = parent;
    }
  }
}

function isContainedWithin(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(rootDir, targetPath);
  return (
    relative.length > 0 &&
    !relative.startsWith("..") &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}

function isSameOrContainedWithin(rootDir: string, targetDir: string): boolean {
  const relative = path.relative(rootDir, targetDir);
  if (relative === "") {
    return true;
  }
  return !relative.startsWith("..") && relative !== ".." && !path.isAbsolute(relative);
}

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
  const workspace = await scanWorkspace(input.workspace_path);
  if (
    workspace.status === "rejected_unsafe_root" ||
    workspace.status === "not_found" ||
    workspace.resolved_path === null
  ) {
    throw new Error(
      workspace.rejection_reason ??
        `Cannot export specification: workspace status is '${workspace.status}'.`,
    );
  }

  const workspaceRoot = path.resolve(workspace.resolved_path);
  const safeRelative = validateRelativeMarkdownPath(input.output_path);
  const targetPath = path.resolve(workspaceRoot, safeRelative);

  if (!isContainedWithin(workspaceRoot, targetPath)) {
    throw new Error(`output_path '${input.output_path}' resolves outside the workspace boundary.`);
  }

  const realWorkspaceRoot = await fs.realpath(workspaceRoot);
  const realTargetParent = await resolveNearestRealParent(path.dirname(targetPath));
  if (!isSameOrContainedWithin(realWorkspaceRoot, realTargetParent)) {
    throw new Error(
      `output_path '${input.output_path}' follows a symlink outside the workspace boundary.`,
    );
  }

  if (!input.overwrite) {
    let alreadyExists = false;
    try {
      await fs.access(targetPath);
      alreadyExists = true;
    } catch {
      // Target does not exist yet; safe to create.
    }
    if (alreadyExists) {
      throw new Error(
        `Target file '${safeRelative.replace(/\\/g, "/")}' already exists and overwrite is false.`,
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
