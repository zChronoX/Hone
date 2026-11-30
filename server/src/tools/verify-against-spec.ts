import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  isContainedWithin,
  resolveContainedMarkdownPath,
  validateSafeWorkspaceRoot,
} from "../core/path-safety.js";
import { isForbiddenFileName } from "../core/scanner.js";
import {
  GIT_REF_REGEX,
  type VerifyAgainstSpecInput,
  VerifyAgainstSpecInputSchema,
} from "../schemas/tool-inputs.js";

const execFileAsync = promisify(execFile);

export const MAX_SPEC_FILE_BYTES = 128 * 1024;
export const MAX_DIFF_EXCERPT_BYTES = 24 * 1024;
export const GIT_COMMAND_TIMEOUT_MS = 5_000;
const MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 32 * 1024;
const MAX_PATHSPEC_ARGS = 200;

const LOCKFILE_NAMES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "uv.lock",
  "bun.lock",
  "bun.lockb",
  "poetry.lock",
  "cargo.lock",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".7z",
  ".wasm",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".bin",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".mp3",
  ".mp4",
  ".sqlite",
  ".db",
  ".pyc",
]);

export const HOST_VERIFICATION_DIRECTIVE = [
  "HOST VERIFICATION DIRECTIVE:",
  "Audit every numbered checklist item and Hard Constraint in the `# Hone Verification Audit Package` above against the concrete workspace evidence (git status, diff stat, diff excerpt, and any targeted file reads needed).",
  "For each checklist item, assign an explicit verdict (`PASS`, `FAIL`, or `UNVERIFIED`) backed by specific file/symbol evidence.",
  "List any unverified requirements, constraint violations, or potential regressions, and propose only the strictly necessary minimal fixes to close confirmed gaps.",
].join(" ");

export interface SpecChecklistItem {
  readonly index: number;
  readonly checked: boolean;
  readonly text: string;
}

export interface ParsedSpecSummary {
  readonly checklist: readonly SpecChecklistItem[];
  readonly hard_constraints: readonly string[];
}

export interface VerifyGitEvidence {
  readonly git_available: boolean;
  readonly git_ref: string | null;
  readonly status_summary: string;
  readonly changed_files: readonly string[];
  readonly untracked_files: readonly string[];
  readonly excluded_paths_count: number;
  readonly diff_stat: string;
  readonly diff_excerpt: string | null;
}

export interface VerifyAgainstSpecResult {
  readonly status: "verified_package";
  readonly workspace_path: string;
  readonly spec_path: string;
  readonly spec_bytes: number;
  readonly checklist: readonly SpecChecklistItem[];
  readonly hard_constraints: readonly string[];
  readonly evidence: VerifyGitEvidence;
  readonly audit_markdown: string;
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isFencedCodeDelimiter(trimmedLine: string): "`" | "~" | null {
  if (trimmedLine.startsWith("```")) {
    return "`";
  }
  if (trimmedLine.startsWith("~~~")) {
    return "~";
  }
  return null;
}

/**
 * Extracts Markdown checklist items (`- [ ]` / `- [x]`) and lines under `## 2. Hard Constraints`
 * while ignoring fenced code blocks.
 */
export function parseSpecMarkdown(markdown: string): ParsedSpecSummary {
  const checklist: SpecChecklistItem[] = [];
  const hardConstraints: string[] = [];

  const lines = markdown.split(/\r?\n/);
  let activeFence: "`" | "~" | null = null;
  let inHardConstraints = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    const fence = isFencedCodeDelimiter(trimmed);
    if (fence !== null) {
      if (activeFence === null) {
        activeFence = fence;
      } else if (activeFence === fence) {
        activeFence = null;
      }
      continue;
    }

    if (activeFence !== null) {
      continue;
    }

    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch !== null) {
      const level = headingMatch[1]?.length ?? 0;
      const title = headingMatch[2] ?? "";
      if (/^(?:2\.\s+)?hard\s+constraints\b/i.test(title)) {
        inHardConstraints = true;
        continue;
      }
      if (inHardConstraints && level <= 2) {
        inHardConstraints = false;
      }
    }

    const checklistMatch = rawLine.match(/^\s*[-*]\s+\[([ xX])\]\s+(.+?)\s*$/);
    if (checklistMatch !== null) {
      const marker = checklistMatch[1] ?? " ";
      const itemText = checklistMatch[2] ?? "";
      if (itemText.length > 0) {
        checklist.push({
          index: checklist.length + 1,
          checked: marker.toLowerCase() === "x",
          text: itemText,
        });
      }
    }

    if (inHardConstraints && trimmed.length > 0 && headingMatch === null) {
      const cleaned = trimmed.replace(/^[-*]\s+/, "").trim();
      if (cleaned.length > 0) {
        hardConstraints.push(cleaned);
      }
    }
  }

  return {
    checklist,
    hard_constraints: hardConstraints,
  };
}

function isExcludedEvidencePath(relPath: string, isGitBinary = false): boolean {
  if (isGitBinary) {
    return true;
  }

  const normalized = relPath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return true;
  }

  for (const segment of segments) {
    if (isForbiddenFileName(segment)) {
      return true;
    }
  }

  const baseName = segments[segments.length - 1];
  if (baseName === undefined) {
    return true;
  }

  const baseLower = baseName.toLowerCase();
  if (LOCKFILE_NAMES.has(baseLower)) {
    return true;
  }

  const ext = path.extname(baseLower);
  return ext.length > 0 && BINARY_EXTENSIONS.has(ext);
}

async function execGit(
  cwd: string,
  args: readonly string[],
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const result = await execFileAsync("git", ["-c", "core.safecrlf=false", ...args], {
    cwd,
    timeout: GIT_COMMAND_TIMEOUT_MS,
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    windowsHide: true,
    encoding: "utf8",
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function stripRepoPrefix(repoRelPath: string, prefix: string): string {
  const normalizedPath = repoRelPath.replace(/\\/g, "/");
  if (prefix.length > 0 && normalizedPath.startsWith(prefix)) {
    return normalizedPath.slice(prefix.length);
  }
  return normalizedPath;
}

function stripBinaryDiffSections(rawDiff: string): string {
  if (rawDiff.trim().length === 0) {
    return "";
  }
  const chunks = rawDiff.split(/(?=^diff --git )/m);
  const kept = chunks.filter((chunk) => {
    const trimmed = chunk.trim();
    if (trimmed.length === 0) {
      return false;
    }
    return (
      !/^Binary files .+ differ$/m.test(chunk) &&
      !/^GIT binary patch$/m.test(chunk)
    );
  });
  return kept.join("").trimEnd();
}

function truncateUtf8ToBytes(text: string, maxBytes: number): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { text, truncated: false };
  }

  const marker = "\n... [diff truncated at 24 KB safety cap]";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  const targetBytes = Math.max(0, maxBytes - markerBytes);

  const buf = Buffer.from(text, "utf8");
  let end = Math.min(buf.length, targetBytes);
  // Step back from UTF-8 continuation bytes (0b10xxxxxx) to avoid splitting a multibyte code point.
  while (end > 0 && (buf[end] ?? 0) >= 0x80 && (buf[end] ?? 0) < 0xc0) {
    end -= 1;
  }

  const sliced = buf.subarray(0, end).toString("utf8").trimEnd();
  return {
    text: `${sliced}${marker}`,
    truncated: true,
  };
}

async function buildUntrackedUnifiedDiff(
  workspaceRoot: string,
  realWorkspaceRoot: string,
  relPath: string,
): Promise<string | null> {
  const fullPath = path.resolve(workspaceRoot, relPath);
  if (!isContainedWithin(workspaceRoot, fullPath)) {
    return null;
  }

  let stat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    stat = await fs.lstat(fullPath);
  } catch {
    return null;
  }

  if (stat.isSymbolicLink() || !stat.isFile()) {
    return null;
  }

  let realPath: string;
  try {
    realPath = await fs.realpath(fullPath);
  } catch {
    return null;
  }
  if (!isContainedWithin(realWorkspaceRoot, realPath)) {
    return null;
  }

  const handle = await fs.open(fullPath, "r");
  let contentBuffer: Buffer;
  try {
    const readSize = Math.min(stat.size, MAX_UNTRACKED_PREVIEW_BYTES);
    contentBuffer = Buffer.alloc(readSize);
    const { bytesRead } = await handle.read(contentBuffer, 0, readSize, 0);
    contentBuffer = contentBuffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }

  if (contentBuffer.includes(0)) {
    return null;
  }

  const text = contentBuffer.toString("utf8");
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }

  const header = [
    `diff --git a/${relPath} b/${relPath}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
  ];

  const body = lines.map((line) => `+${line}`);
  const truncatedNote =
    stat.size > MAX_UNTRACKED_PREVIEW_BYTES
      ? ["\\ Truncated large untracked file preview"]
      : [];

  return [...header, ...body, ...truncatedNote].join("\n");
}

function renderSafeCodeBlock(content: string, preferredLang = ""): string {
  const fenceMatches = content.match(/`{3,}/g) ?? [];
  const maxFenceLen = fenceMatches.reduce((max, seq) => Math.max(max, seq.length), 2);
  const fence = "`".repeat(maxFenceLen + 1);
  return `${fence}${preferredLang}\n${content}\n${fence}`;
}

async function collectGitEvidence(params: {
  readonly workspaceRoot: string;
  readonly realWorkspaceRoot: string;
  readonly gitRef: string | undefined;
  readonly includeDiffExcerpt: boolean;
}): Promise<VerifyGitEvidence> {
  let topLevelRaw: string;
  try {
    const topRes = await execGit(params.workspaceRoot, ["rev-parse", "--show-toplevel"]);
    topLevelRaw = topRes.stdout.trim();
  } catch {
    return {
      git_available: false,
      git_ref: null,
      status_summary: "Git repository unavailable in workspace.",
      changed_files: [],
      untracked_files: [],
      excluded_paths_count: 0,
      diff_stat: "Git diff unavailable.",
      diff_excerpt: null,
    };
  }

  const normalizedTop = normalizePathForCompare(topLevelRaw);
  const normalizedHome = normalizePathForCompare(os.homedir());
  const normalizedTmp = normalizePathForCompare(os.tmpdir());
  if (normalizedTop === normalizedHome || normalizedTop === normalizedTmp) {
    return {
      git_available: false,
      git_ref: null,
      status_summary: "Git repository root is outside an isolated project directory.",
      changed_files: [],
      untracked_files: [],
      excluded_paths_count: 0,
      diff_stat: "Git diff unavailable.",
      diff_excerpt: null,
    };
  }

  let repoPrefix: string;
  try {
    const prefixRes = await execGit(params.workspaceRoot, ["rev-parse", "--show-prefix"]);
    repoPrefix = prefixRes.stdout.trim().replace(/\\/g, "/");
  } catch {
    repoPrefix = "";
  }

  let effectiveRef: string | null;
  let hasHead: boolean;
  if (params.gitRef !== undefined) {
    try {
      await execGit(params.workspaceRoot, [
        "rev-parse",
        "--verify",
        "--quiet",
        `${params.gitRef}^{commit}`,
      ]);
      effectiveRef = params.gitRef;
      hasHead = true;
    } catch (error) {
      throw new Error(
        `Unable to resolve git_ref '${params.gitRef}' in repository '${params.workspaceRoot}'.`,
        { cause: error },
      );
    }
  } else {
    try {
      await execGit(params.workspaceRoot, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
      effectiveRef = "HEAD";
      hasHead = true;
    } catch {
      effectiveRef = null;
      hasHead = false;
    }
  }

  const statusRes = await execGit(params.workspaceRoot, [
    "status",
    "--porcelain=v1",
    "-z",
    "-uall",
    "--no-renames",
    "--",
    ".",
  ]);

  const binaryPaths = new Set<string>();
  const numstatPaths = new Set<string>();

  if (effectiveRef !== null) {
    const numstatRes = await execGit(params.workspaceRoot, [
      "diff",
      "--numstat",
      "-z",
      "--no-renames",
      "--relative",
      effectiveRef,
      "--",
      ".",
    ]);
    for (const token of numstatRes.stdout.split("\0")) {
      if (token.length === 0) {
        continue;
      }
      const parts = token.split("\t");
      if (parts.length < 3) {
        continue;
      }
      const added = parts[0];
      const deleted = parts[1];
      const filePath = parts.slice(2).join("\t").replace(/\\/g, "/");
      if (filePath.length === 0) {
        continue;
      }
      numstatPaths.add(filePath);
      if (added === "-" && deleted === "-") {
        binaryPaths.add(filePath);
      }
    }
  }

  const includedStatusLines: string[] = [];
  const changedTrackedSet = new Set<string>();
  const untrackedSet = new Set<string>();
  const excludedPathSet = new Set<string>();

  for (const token of statusRes.stdout.split("\0")) {
    if (token.length < 4) {
      continue;
    }
    const xy = token.slice(0, 2);
    const rawEntryPath = token.slice(3);
    const relPath = stripRepoPrefix(rawEntryPath, repoPrefix);
    if (relPath.length === 0 || relPath.endsWith("/")) {
      continue;
    }

    if (isExcludedEvidencePath(relPath, binaryPaths.has(relPath))) {
      excludedPathSet.add(relPath);
      continue;
    }

    includedStatusLines.push(`${xy} ${relPath}`);
    if (xy === "??") {
      untrackedSet.add(relPath);
    } else {
      changedTrackedSet.add(relPath);
    }
  }

  for (const relPath of numstatPaths) {
    if (isExcludedEvidencePath(relPath, binaryPaths.has(relPath))) {
      excludedPathSet.add(relPath);
      continue;
    }
    changedTrackedSet.add(relPath);
  }

  const changedFiles = [...changedTrackedSet].sort();
  const untrackedFiles = [...untrackedSet].sort();
  const excludedCount = excludedPathSet.size;

  const statusLinesOut = [...includedStatusLines];
  if (excludedCount > 0) {
    statusLinesOut.push(
      `(${excludedCount} excluded sensitive, lockfile, or binary path(s) omitted)`,
    );
  }
  const statusSummary =
    statusLinesOut.length > 0 ? statusLinesOut.join("\n") : "Working tree clean.";

  let diffStat = "No tracked file differences.";
  const pathspecs = changedFiles.slice(0, MAX_PATHSPEC_ARGS);
  if (pathspecs.length > 0) {
    const diffStatArgs =
      effectiveRef !== null
        ? ["diff", "--stat", "--no-color", "--no-ext-diff", "--relative", effectiveRef, "--", ...pathspecs]
        : hasHead
          ? []
          : ["diff", "--stat", "--cached", "--no-color", "--no-ext-diff", "--relative", "--", ...pathspecs];

    if (diffStatArgs.length > 0) {
      const statRes = await execGit(params.workspaceRoot, diffStatArgs);
      if (statRes.stdout.trim().length > 0) {
        diffStat = statRes.stdout.trimEnd();
      }
    }
  }

  let diffExcerpt: string | null = null;
  if (params.includeDiffExcerpt) {
    const diffChunks: string[] = [];
    if (pathspecs.length > 0) {
      const diffArgs =
        effectiveRef !== null
          ? [
              "diff",
              "--no-color",
              "--no-ext-diff",
              "--unified=3",
              "--relative",
              effectiveRef,
              "--",
              ...pathspecs,
            ]
          : hasHead
            ? []
            : [
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--unified=3",
                "--relative",
                "--",
                ...pathspecs,
              ];

      if (diffArgs.length > 0) {
        const diffRes = await execGit(params.workspaceRoot, diffArgs);
        const sanitizedTracked = stripBinaryDiffSections(diffRes.stdout);
        if (sanitizedTracked.length > 0) {
          diffChunks.push(sanitizedTracked);
        }
      }
    }

    let currentBytes = Buffer.byteLength(diffChunks.join("\n\n"), "utf8");
    for (const untrackedPath of untrackedFiles) {
      if (currentBytes >= MAX_DIFF_EXCERPT_BYTES) {
        break;
      }
      const patch = await buildUntrackedUnifiedDiff(
        params.workspaceRoot,
        params.realWorkspaceRoot,
        untrackedPath,
      );
      if (patch !== null && patch.length > 0) {
        diffChunks.push(patch);
        currentBytes += Buffer.byteLength(patch, "utf8") + 2;
      }
    }

    const joined = diffChunks.join("\n\n").trim();
    if (joined.length > 0) {
      diffExcerpt = truncateUtf8ToBytes(joined, MAX_DIFF_EXCERPT_BYTES).text;
    }
  }

  return {
    git_available: true,
    git_ref: effectiveRef,
    status_summary: statusSummary,
    changed_files: changedFiles,
    untracked_files: untrackedFiles,
    excluded_paths_count: excludedCount,
    diff_stat: diffStat,
    diff_excerpt: diffExcerpt,
  };
}

function buildAuditMarkdown(params: {
  readonly workspaceRoot: string;
  readonly specRelativePath: string;
  readonly specBytes: number;
  readonly parsed: ParsedSpecSummary;
  readonly evidence: VerifyGitEvidence;
  readonly includeDiffExcerpt: boolean;
}): string {
  const { workspaceRoot, specRelativePath, specBytes, parsed, evidence, includeDiffExcerpt } =
    params;

  const lines: string[] = [
    "# Hone Verification Audit Package",
    "",
    "## 1. Audit Context & Workspace Summary",
    `- **Workspace Path:** \`${workspaceRoot}\``,
    `- **Specification Path:** \`${specRelativePath}\` (${specBytes} bytes)`,
    `- **Git Available:** \`${String(evidence.git_available)}\``,
  ];

  if (evidence.git_available) {
    lines.push(`- **Git Ref Compared:** \`${evidence.git_ref ?? "unborn-HEAD"}\``);
    lines.push(
      `- **Changed Tracked Files (${evidence.changed_files.length}):** ${
        evidence.changed_files.length > 0
          ? evidence.changed_files.map((file) => `\`${file}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(
      `- **Untracked Files (${evidence.untracked_files.length}):** ${
        evidence.untracked_files.length > 0
          ? evidence.untracked_files.map((file) => `\`${file}\``).join(", ")
          : "none"
      }`,
    );
    lines.push(`- **Excluded Sensitive/Lockfile/Binary Paths:** ${evidence.excluded_paths_count}`);
    lines.push("");
    lines.push("### Git Status Summary");
    lines.push(renderSafeCodeBlock(evidence.status_summary, "text"));
    lines.push("");
    lines.push("### Git Diff Stat");
    lines.push(renderSafeCodeBlock(evidence.diff_stat, "text"));
  } else {
    lines.push(`- **Git Notice:** ${evidence.status_summary}`);
  }

  lines.push("");
  lines.push("## 2. Extracted Hard Constraints");
  if (parsed.hard_constraints.length > 0) {
    for (const constraint of parsed.hard_constraints) {
      lines.push(`- ${constraint}`);
    }
  } else {
    lines.push("- No `## 2. Hard Constraints` section items detected in specification.");
  }

  lines.push("");
  lines.push("## 3. Numbered Verification Checklist");
  if (parsed.checklist.length > 0) {
    for (const item of parsed.checklist) {
      const box = item.checked ? "[x]" : "[ ]";
      lines.push(`${item.index}. ${box} ${item.text}`);
    }
  } else {
    lines.push("1. [ ] No Markdown checklist items found in specification; audit against Hard Constraints and scope manually.");
  }

  if (includeDiffExcerpt) {
    lines.push("");
    lines.push("## 4. Implementation Diff Excerpt");
    if (evidence.diff_excerpt !== null && evidence.diff_excerpt.length > 0) {
      lines.push(renderSafeCodeBlock(evidence.diff_excerpt, "diff"));
    } else {
      lines.push("No non-excluded diff excerpt available.");
    }
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Validates workspace and specification containment, parses checklist items and Hard Constraints,
 * collects safe Git evidence (excluding secrets, lockfiles, and binaries), and formats an
 * audit package for host LLM verification.
 */
export async function verifyAgainstSpec(
  input: VerifyAgainstSpecInput,
): Promise<VerifyAgainstSpecResult> {
  if (input.git_ref !== undefined && !GIT_REF_REGEX.test(input.git_ref)) {
    throw new Error(
      "git_ref must match /^[a-zA-Z0-9._/~^-]{1,100}$/ and must not start with '-'.",
    );
  }

  const workspaceRoot = await validateSafeWorkspaceRoot(
    input.workspace_path,
    "verify against specification",
  );
  const { realWorkspaceRoot, normalizedRelativePath, targetPath } =
    await resolveContainedMarkdownPath({
      workspaceRoot,
      rawRelativePath: input.spec_path,
      fieldName: "spec_path",
    });

  let targetStat: Awaited<ReturnType<typeof fs.lstat>>;
  try {
    targetStat = await fs.lstat(targetPath);
  } catch (error) {
    const errCode =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { readonly code?: unknown }).code
        : undefined;
    if (errCode === "ENOENT") {
      throw new Error(
        `Specification file '${normalizedRelativePath}' does not exist in workspace '${workspaceRoot}'.`,
        { cause: error },
      );
    }
    throw error;
  }

  if (targetStat.isSymbolicLink()) {
    throw new Error(
      `spec_path '${input.spec_path}' targets a symbolic link and cannot be read.`,
    );
  }
  if (!targetStat.isFile()) {
    throw new Error(`spec_path '${input.spec_path}' must target a regular Markdown file.`);
  }
  if (targetStat.size > MAX_SPEC_FILE_BYTES) {
    throw new Error(
      `spec_path '${input.spec_path}' exceeds maximum allowed size of ${MAX_SPEC_FILE_BYTES} bytes.`,
    );
  }

  const realTargetPath = await fs.realpath(targetPath);
  if (!isContainedWithin(realWorkspaceRoot, realTargetPath)) {
    throw new Error(
      `spec_path '${input.spec_path}' follows a symlink outside the workspace boundary.`,
    );
  }

  const specMarkdown = await fs.readFile(targetPath, "utf8");
  const specBytes = Buffer.byteLength(specMarkdown, "utf8");
  if (specBytes > MAX_SPEC_FILE_BYTES) {
    throw new Error(
      `spec_path '${input.spec_path}' exceeds maximum allowed size of ${MAX_SPEC_FILE_BYTES} bytes.`,
    );
  }

  const parsed = parseSpecMarkdown(specMarkdown);
  const evidence = await collectGitEvidence({
    workspaceRoot,
    realWorkspaceRoot,
    gitRef: input.git_ref,
    includeDiffExcerpt: input.include_diff_excerpt,
  });

  const auditMarkdown = buildAuditMarkdown({
    workspaceRoot,
    specRelativePath: normalizedRelativePath,
    specBytes,
    parsed,
    evidence,
    includeDiffExcerpt: input.include_diff_excerpt,
  });

  return {
    status: "verified_package",
    workspace_path: workspaceRoot,
    spec_path: normalizedRelativePath,
    spec_bytes: specBytes,
    checklist: parsed.checklist,
    hard_constraints: parsed.hard_constraints,
    evidence,
    audit_markdown: auditMarkdown,
  };
}

/**
 * Registers the `verify_against_spec` MCP tool to audit workspace changes against `SPEC.md`.
 */
export function registerVerifyAgainstSpecTool(server: McpServer): void {
  server.registerTool(
    "verify_against_spec",
    {
      title: "Verify Against Specification",
      description:
        "Inspect a workspace specification (default SPEC.md) and safe Git evidence (status, diff stat, and bounded diff excerpt excluding secrets, lockfiles, and binaries) to produce a structured verification audit package.",
      inputSchema: VerifyAgainstSpecInputSchema,
    },
    async (input) => {
      try {
        const result = await verifyAgainstSpec(input);
        return {
          content: [
            {
              type: "text",
              text: result.audit_markdown,
              annotations: {
                audience: ["user", "assistant"],
                priority: 1,
              },
            },
            {
              type: "text",
              text: HOST_VERIFICATION_DIRECTIVE,
              annotations: {
                audience: ["assistant"],
                priority: 0.9,
              },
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
