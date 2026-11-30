import fs from "node:fs/promises";
import path from "node:path";
import { isForbiddenFileName, scanWorkspace } from "./scanner.js";

const BLOCKED_SEGMENTS = new Set([".git", "node_modules"]);

export type MarkdownPathFieldName = "output_path" | "spec_path";

export interface ContainedMarkdownPathResult {
  readonly workspaceRoot: string;
  readonly realWorkspaceRoot: string;
  readonly safeRelative: string;
  readonly normalizedRelativePath: string;
  readonly targetPath: string;
}

/**
 * Validates that a workspace root is safe and exists on disk before reading or writing
 * specification artifacts.
 */
export async function validateSafeWorkspaceRoot(
  workspacePath: string | undefined,
  actionLabel: string,
): Promise<string> {
  const workspace = await scanWorkspace(workspacePath);
  if (
    workspace.status === "rejected_unsafe_root" ||
    workspace.status === "not_found" ||
    workspace.resolved_path === null
  ) {
    throw new Error(
      workspace.rejection_reason ??
        `Cannot ${actionLabel}: workspace status is '${workspace.status}'.`,
    );
  }
  return path.resolve(workspace.resolved_path);
}

/**
 * Validates that a user-supplied Markdown path is strictly relative, stays inside the workspace,
 * avoids protected folders and secret filenames, and uses a `.md` extension.
 */
export function validateRelativeMarkdownPath(
  rawPath: string,
  fieldName: MarkdownPathFieldName,
): string {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new Error(`${fieldName} must not be empty.`);
  }

  if (trimmed.includes("\0")) {
    throw new Error(`${fieldName} contains invalid null bytes.`);
  }

  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith("\\\\")) {
    throw new Error(`${fieldName} '${trimmed}' must be relative to the workspace root.`);
  }

  const rawSegments = trimmed.split(/[\\/]+/);
  for (const segment of rawSegments) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new Error(`${fieldName} '${trimmed}' contains an invalid or escaping path segment.`);
    }
    if (BLOCKED_SEGMENTS.has(segment.toLowerCase())) {
      throw new Error(
        `${fieldName} '${trimmed}' cannot target protected directory '${segment}'.`,
      );
    }
    if (isForbiddenFileName(segment)) {
      throw new Error(`${fieldName} '${trimmed}' targets a forbidden or secret filename.`);
    }
  }

  const fileName = rawSegments[rawSegments.length - 1];
  if (fileName === undefined || path.extname(fileName).toLowerCase() !== ".md") {
    throw new Error(`${fieldName} '${trimmed}' must use a .md Markdown extension.`);
  }

  return rawSegments.join(path.sep);
}

export async function resolveNearestRealParent(dirPath: string): Promise<string> {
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

export function isContainedWithin(rootDir: string, targetPath: string): boolean {
  const relative = path.relative(rootDir, targetPath);
  return (
    relative.length > 0 &&
    !relative.startsWith("..") &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}

export function isSameOrContainedWithin(rootDir: string, targetDir: string): boolean {
  const relative = path.relative(rootDir, targetDir);
  if (relative === "") {
    return true;
  }
  return !relative.startsWith("..") && relative !== ".." && !path.isAbsolute(relative);
}

/**
 * Resolves a relative Markdown file path inside a validated workspace while verifying that
 * neither the lexical path nor any intermediate symlink/junction escapes the workspace root.
 */
export async function resolveContainedMarkdownPath(params: {
  readonly workspaceRoot: string;
  readonly rawRelativePath: string;
  readonly fieldName: MarkdownPathFieldName;
}): Promise<ContainedMarkdownPathResult> {
  const safeRelative = validateRelativeMarkdownPath(params.rawRelativePath, params.fieldName);
  const targetPath = path.resolve(params.workspaceRoot, safeRelative);

  if (!isContainedWithin(params.workspaceRoot, targetPath)) {
    throw new Error(
      `${params.fieldName} '${params.rawRelativePath}' resolves outside the workspace boundary.`,
    );
  }

  const realWorkspaceRoot = await fs.realpath(params.workspaceRoot);
  const realTargetParent = await resolveNearestRealParent(path.dirname(targetPath));
  if (!isSameOrContainedWithin(realWorkspaceRoot, realTargetParent)) {
    throw new Error(
      `${params.fieldName} '${params.rawRelativePath}' follows a symlink outside the workspace boundary.`,
    );
  }

  return {
    workspaceRoot: params.workspaceRoot,
    realWorkspaceRoot,
    safeRelative,
    normalizedRelativePath: safeRelative.replace(/\\/g, "/"),
    targetPath,
  };
}
