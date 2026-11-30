import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  SubpackageProfile,
  WorkspaceContext,
  WorkspaceResolutionSource,
  WorkspaceScanStatus,
} from "../schemas/workspace.js";

export const MAX_SIGNAL_FILE_BYTES = 64 * 1024;
export const MAX_FILES_READ = 20;
export const MAX_SUBDIRS_SCANNED = 8;
export const MAX_TOP_LEVEL_DIRS = 25;
export const WORKSPACE_CACHE_TTL_MS = 20_000;
const MAX_CACHE_ENTRIES = 32;

export interface ScanWorkspaceOptions {
  readonly bypassCache?: boolean | undefined;
  readonly nowMs?: number | undefined;
}

interface CachedWorkspaceEntry {
  readonly expiresAt: number;
  readonly context: WorkspaceContext;
}

const workspaceScanCache = new Map<string, CachedWorkspaceEntry>();

/**
 * Clears the in-memory `WorkspaceContext` TTL cache. Intended primarily for deterministic tests.
 */
export function clearWorkspaceScanCache(): void {
  workspaceScanCache.clear();
}

const EXCLUDED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".turbo",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  "env",
  ".pytest_cache",
  ".ruff_cache",
  ".mypy_cache",
  ".idea",
  ".vscode",
  "vendor",
]);

const READABLE_MANIFEST_ALLOWLIST = new Map<string, string>([
  ["package.json", "package.json"],
  ["tsconfig.json", "tsconfig.json"],
  ["jsconfig.json", "jsconfig.json"],
  ["components.json", "components.json"],
  ["biome.json", "biome.json"],
  ["biome.jsonc", "biome.jsonc"],
  ["pyproject.toml", "pyproject.toml"],
  ["requirements.txt", "requirements.txt"],
  ["pytest.ini", "pytest.ini"],
  ["ruff.toml", "ruff.toml"],
  ["cargo.toml", "Cargo.toml"],
  ["cmakelists.txt", "CMakeLists.txt"],
  ["makefile", "Makefile"],
  ["meson.build", "meson.build"],
  ["go.mod", "go.mod"],
  ["readme.md", "README.md"],
]);

const EXISTENCE_ONLY_SIGNALS = new Set([
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "uv.lock",
  "poetry.lock",
  "pipfile",
  "tailwind.config.js",
  "tailwind.config.ts",
  "tailwind.config.mjs",
  "tailwind.config.cjs",
  "postcss.config.js",
  "postcss.config.mjs",
  "vite.config.ts",
  "vite.config.js",
  "vitest.config.ts",
  "vitest.config.js",
  "next.config.js",
  "next.config.mjs",
  "next.config.ts",
  "eslint.config.js",
  "eslint.config.mjs",
]);

const HOME_PROJECT_ROOT_MARKERS = new Set([
  "package.json",
  "pyproject.toml",
  "cargo.toml",
  "cmakelists.txt",
  "go.mod",
]);

const UNSAFE_SYSTEM_DIRS = new Set([
  "windows",
  "program files",
  "program files (x86)",
  "programdata",
  "etc",
  "usr",
  "bin",
  "sbin",
  "var",
  "system",
  "library",
  "proc",
  "sys",
  "dev",
]);

interface MutableSignals {
  projectName: string | null;
  languages: Set<string>;
  runtime: string | null;
  packageManager: string | null;
  frameworks: Set<string>;
  uiStyling: Set<string>;
  testRunner: string | null;
  buildSystem: string | null;
  lintersFormatters: Set<string>;
  scannedManifests: string[];
}

function createMutableSignals(): MutableSignals {
  return {
    projectName: null,
    languages: new Set<string>(),
    runtime: null,
    packageManager: null,
    frameworks: new Set<string>(),
    uiStyling: new Set<string>(),
    testRunner: null,
    buildSystem: null,
    lintersFormatters: new Set<string>(),
    scannedManifests: [],
  };
}

function buildEmptyContext(
  resolvedPath: string | null,
  resolutionSource: WorkspaceResolutionSource,
  status: WorkspaceScanStatus,
  rejectionReason: string | null,
): WorkspaceContext {
  return {
    resolved_path: resolvedPath,
    resolution_source: resolutionSource,
    status,
    rejection_reason: rejectionReason,
    focused_subpackage: null,
    project_name: null,
    languages: [],
    primary_language: null,
    runtime: null,
    package_manager: null,
    frameworks: [],
    ui_styling: [],
    test_runner: null,
    build_system: null,
    linters_formatters: [],
    top_level_dirs: [],
    scanned_manifests: [],
    subpackages: [],
    summary_facts: [],
  };
}

/**
 * Checks whether a filename is categorically forbidden from being inspected.
 */
export function isForbiddenFileName(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  if (lower === ".env" || lower.startsWith(".env.")) {
    return true;
  }
  if (
    lower.endsWith(".pem") ||
    lower.endsWith(".key") ||
    lower.endsWith(".pfx") ||
    lower.endsWith(".p12") ||
    lower.startsWith("id_rsa") ||
    lower.startsWith("id_ed25519")
  ) {
    return true;
  }
  return lower.includes("secret") || lower.includes("credential");
}

function isExcludedDirectoryName(dirName: string): boolean {
  const lower = dirName.toLowerCase();
  return dirName.startsWith(".") || EXCLUDED_DIRS.has(lower);
}

function resolveCandidateInput(explicitWorkspacePath: string | undefined): {
  readonly rawPath: string;
  readonly source: WorkspaceResolutionSource;
} {
  if (explicitWorkspacePath !== undefined && explicitWorkspacePath.trim().length > 0) {
    return { rawPath: explicitWorkspacePath.trim(), source: "explicit_arg" };
  }

  const envPath = process.env["HONE_WORKSPACE"]?.trim();
  if (envPath !== undefined && envPath.length > 0) {
    return { rawPath: envPath, source: "env_var" };
  }

  return { rawPath: process.cwd(), source: "process_cwd" };
}

function normalizePathForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isUnsafeSystemRoot(resolvedPath: string): string | null {
  const parsed = path.parse(resolvedPath);
  if (normalizePathForComparison(parsed.root) === normalizePathForComparison(resolvedPath)) {
    return "Refusing to scan filesystem root directory.";
  }

  const relativeFromRoot = resolvedPath.slice(parsed.root.length);
  const firstSegment = relativeFromRoot.split(/[\\/]+/).find((segment) => segment.length > 0);
  if (firstSegment !== undefined) {
    const restSegments = relativeFromRoot
      .split(/[\\/]+/)
      .filter((segment) => segment.length > 0);
    if (restSegments.length === 1 && UNSAFE_SYSTEM_DIRS.has(firstSegment.toLowerCase())) {
      return `Refusing to scan operating system directory '${resolvedPath}'.`;
    }
  }

  return null;
}

async function readAllowlistedFile(filePath: string): Promise<string | null> {
  const baseName = path.basename(filePath);
  if (isForbiddenFileName(baseName)) {
    return null;
  }

  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_SIGNAL_FILE_BYTES) {
      return null;
    }
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

function collectPackageDeps(pkg: Record<string, unknown>): Set<string> {
  const deps = new Set<string>();
  const depGroups = ["dependencies", "devDependencies", "peerDependencies"] as const;
  for (const group of depGroups) {
    const record = pkg[group];
    if (typeof record === "object" && record !== null && !Array.isArray(record)) {
      for (const depName of Object.keys(record)) {
        deps.add(depName.toLowerCase());
      }
    }
  }
  return deps;
}

function parsePackageManagerField(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("pnpm")) {
    return "pnpm";
  }
  if (lower.startsWith("yarn")) {
    return "yarn";
  }
  if (lower.startsWith("bun")) {
    return "bun";
  }
  if (lower.startsWith("npm")) {
    return "npm";
  }
  return null;
}

function applyPackageJsonSignals(
  content: string,
  signals: MutableSignals,
  hasTsConfig: boolean,
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return;
  }

  const pkg = parsed as Record<string, unknown>;
  if (signals.projectName === null && typeof pkg["name"] === "string") {
    const trimmed = pkg["name"].trim();
    if (trimmed.length > 0) {
      signals.projectName = trimmed;
    }
  }

  const deps = collectPackageDeps(pkg);

  if (deps.has("typescript") || hasTsConfig) {
    signals.languages.add("TypeScript");
  } else {
    signals.languages.add("JavaScript");
  }

  const engines = pkg["engines"];
  if (
    signals.runtime === null &&
    typeof engines === "object" &&
    engines !== null &&
    !Array.isArray(engines)
  ) {
    const nodeRange = (engines as Record<string, unknown>)["node"];
    if (typeof nodeRange === "string" && nodeRange.trim().length > 0) {
      signals.runtime = `Node.js (${nodeRange.trim()})`;
    }
  }

  if (signals.packageManager === null) {
    signals.packageManager = parsePackageManagerField(pkg["packageManager"]);
  }

  const frameworkMap: readonly (readonly [string, string])[] = [
    ["next", "Next.js"],
    ["react", "React"],
    ["vue", "Vue"],
    ["svelte", "Svelte"],
    ["@sveltejs/kit", "SvelteKit"],
    ["@angular/core", "Angular"],
    ["express", "Express"],
    ["fastify", "Fastify"],
    ["hono", "Hono"],
    ["@nestjs/core", "NestJS"],
    ["@modelcontextprotocol/server", "MCP Server"],
    ["@modelcontextprotocol/sdk", "MCP Server"],
  ];

  for (const [dep, label] of frameworkMap) {
    if (deps.has(dep)) {
      signals.frameworks.add(label);
    }
  }

  if (
    signals.runtime === null &&
    (deps.has("@modelcontextprotocol/server") ||
      deps.has("@modelcontextprotocol/sdk") ||
      deps.has("express") ||
      deps.has("fastify") ||
      deps.has("hono") ||
      deps.has("@nestjs/core") ||
      deps.has("@types/node"))
  ) {
    signals.runtime = "Node.js";
  }

  if (deps.has("tailwindcss") || deps.has("@tailwindcss/vite") || deps.has("@tailwindcss/postcss")) {
    signals.uiStyling.add("Tailwind CSS");
  }
  if ([...deps].some((dep) => dep.startsWith("@radix-ui/"))) {
    signals.uiStyling.add("Radix UI");
  }
  if (deps.has("@mui/material")) {
    signals.uiStyling.add("Material UI");
  }
  if (deps.has("@chakra-ui/react")) {
    signals.uiStyling.add("Chakra UI");
  }
  if (deps.has("styled-components")) {
    signals.uiStyling.add("styled-components");
  }

  if (signals.testRunner === null) {
    if (deps.has("vitest")) {
      signals.testRunner = "Vitest";
    } else if (deps.has("jest")) {
      signals.testRunner = "Jest";
    } else if (deps.has("@playwright/test")) {
      signals.testRunner = "Playwright";
    } else if (deps.has("cypress")) {
      signals.testRunner = "Cypress";
    } else if (deps.has("mocha")) {
      signals.testRunner = "Mocha";
    }
  }

  const scripts = pkg["scripts"];
  const buildScript =
    typeof scripts === "object" && scripts !== null && !Array.isArray(scripts)
      ? (scripts as Record<string, unknown>)["build"]
      : undefined;

  if (signals.buildSystem === null) {
    if (deps.has("vite")) {
      signals.buildSystem = "Vite";
    } else if (deps.has("tsup")) {
      signals.buildSystem = "tsup";
    } else if (deps.has("tsdown")) {
      signals.buildSystem = "tsdown";
    } else if (deps.has("webpack")) {
      signals.buildSystem = "Webpack";
    } else if (deps.has("esbuild")) {
      signals.buildSystem = "esbuild";
    } else if (deps.has("turbo")) {
      signals.buildSystem = "Turborepo";
    } else if (
      hasTsConfig ||
      (typeof buildScript === "string" && /\btsc\b/.test(buildScript))
    ) {
      signals.buildSystem = "tsc";
    }
  }

  if (deps.has("eslint")) {
    signals.lintersFormatters.add("ESLint");
  }
  if (deps.has("prettier")) {
    signals.lintersFormatters.add("Prettier");
  }
  if (deps.has("@biomejs/biome")) {
    signals.lintersFormatters.add("Biome");
  }
}

function applyPyprojectSignals(content: string, signals: MutableSignals): void {
  signals.languages.add("Python");

  if (signals.projectName === null) {
    const projectSectionMatch = content.match(/\[project\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m);
    const poetryNameMatch = content.match(/\[tool\.poetry\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m);
    const matchedName = projectSectionMatch?.[1] ?? poetryNameMatch?.[1];
    if (matchedName !== undefined && matchedName.trim().length > 0) {
      signals.projectName = matchedName.trim();
    }
  }

  if (signals.runtime === null) {
    const pythonVerMatch = content.match(/^\s*requires-python\s*=\s*["']([^"']+)["']/m);
    signals.runtime =
      pythonVerMatch?.[1] !== undefined
        ? `Python (${pythonVerMatch[1].trim()})`
        : "Python";
  }

  const lower = content.toLowerCase();

  if (signals.packageManager === null) {
    if (lower.includes("[tool.uv]")) {
      signals.packageManager = "uv";
    } else if (lower.includes("[tool.poetry]")) {
      signals.packageManager = "poetry";
    } else {
      signals.packageManager = "pip";
    }
  }

  if (signals.buildSystem === null) {
    if (lower.includes("hatchling")) {
      signals.buildSystem = "Hatchling";
    } else if (lower.includes("poetry-core") || lower.includes("poetry.core")) {
      signals.buildSystem = "Poetry";
    } else if (lower.includes("maturin")) {
      signals.buildSystem = "Maturin";
    } else if (lower.includes("setuptools")) {
      signals.buildSystem = "Setuptools";
    }
  }

  const pythonFrameworks: readonly (readonly [RegExp, string])[] = [
    [/\bfastapi\b/, "FastAPI"],
    [/\bdjango\b/, "Django"],
    [/\bflask\b/, "Flask"],
    [/\bstreamlit\b/, "Streamlit"],
    [/\bpydantic\b/, "Pydantic"],
    [/\bfastmcp\b|\bmcp\b/, "MCP Python SDK"],
  ];

  for (const [pattern, label] of pythonFrameworks) {
    if (pattern.test(lower)) {
      signals.frameworks.add(label);
    }
  }

  if (signals.testRunner === null && /\bpytest\b/.test(lower)) {
    signals.testRunner = "Pytest";
  }

  if (/\bruff\b/.test(lower)) {
    signals.lintersFormatters.add("Ruff");
  }
  if (/\bmypy\b/.test(lower)) {
    signals.lintersFormatters.add("Mypy");
  }
  if (/\bblack\b/.test(lower)) {
    signals.lintersFormatters.add("Black");
  }
}

function applyRequirementsSignals(content: string, signals: MutableSignals): void {
  signals.languages.add("Python");
  if (signals.runtime === null) {
    signals.runtime = "Python";
  }
  if (signals.packageManager === null) {
    signals.packageManager = "pip";
  }
  const lower = content.toLowerCase();
  if (/\bfastapi\b/.test(lower)) {
    signals.frameworks.add("FastAPI");
  }
  if (/\bdjango\b/.test(lower)) {
    signals.frameworks.add("Django");
  }
  if (/\bflask\b/.test(lower)) {
    signals.frameworks.add("Flask");
  }
  if (signals.testRunner === null && /\bpytest\b/.test(lower)) {
    signals.testRunner = "Pytest";
  }
}

function applyCMakeSignals(content: string, signals: MutableSignals): void {
  if (signals.projectName === null) {
    const projectMatch = content.match(/project\s*\(\s*([A-Za-z0-9_.-]+)/i);
    if (projectMatch?.[1] !== undefined) {
      signals.projectName = projectMatch[1].trim();
    }
  }

  const hasCxx = /\bCXX\b|CMAKE_CXX_STANDARD|target_compile_features\s*\([^)]*cxx/i.test(content);
  const hasC = /\bC\b|CMAKE_C_STANDARD/i.test(content);

  if (hasC) {
    signals.languages.add("C");
  }
  if (hasCxx) {
    signals.languages.add("C++");
  }
  if (!hasC && !hasCxx) {
    signals.languages.add("C");
    signals.languages.add("C++");
  }

  if (signals.buildSystem === null) {
    signals.buildSystem = "CMake";
  }
  if (signals.packageManager === null) {
    signals.packageManager = "cmake";
  }

  if (signals.testRunner === null) {
    if (/GTest|gtest/i.test(content)) {
      signals.testRunner = "CTest / GoogleTest";
    } else if (/Catch2/i.test(content)) {
      signals.testRunner = "CTest / Catch2";
    } else if (/enable_testing\s*\(|add_test\s*\(/i.test(content)) {
      signals.testRunner = "CTest";
    }
  }
}

function applyCargoSignals(content: string, signals: MutableSignals): void {
  signals.languages.add("Rust");
  if (signals.packageManager === null) {
    signals.packageManager = "cargo";
  }
  if (signals.buildSystem === null) {
    signals.buildSystem = "Cargo";
  }
  if (signals.testRunner === null) {
    signals.testRunner = "Cargo Test";
  }

  if (signals.projectName === null) {
    const nameMatch = content.match(/\[package\][\s\S]*?^\s*name\s*=\s*["']([^"']+)["']/m);
    if (nameMatch?.[1] !== undefined) {
      signals.projectName = nameMatch[1].trim();
    }
  }

  const lower = content.toLowerCase();
  if (/\btokio\b/.test(lower)) {
    signals.frameworks.add("Tokio");
  }
  if (/\baxum\b/.test(lower)) {
    signals.frameworks.add("Axum");
  }
  if (/\bactix-web\b/.test(lower)) {
    signals.frameworks.add("Actix Web");
  }
  if (/\bclap\b/.test(lower)) {
    signals.frameworks.add("Clap");
  }
}

function applyGoModSignals(content: string, signals: MutableSignals): void {
  signals.languages.add("Go");
  if (signals.packageManager === null) {
    signals.packageManager = "go";
  }
  if (signals.buildSystem === null) {
    signals.buildSystem = "Go Toolchain";
  }
  if (signals.testRunner === null) {
    signals.testRunner = "Go Test";
  }

  if (signals.projectName === null) {
    const moduleMatch = content.match(/^\s*module\s+(\S+)/m);
    if (moduleMatch?.[1] !== undefined) {
      signals.projectName = moduleMatch[1].trim();
    }
  }
}

function applyExistenceSignals(fileNamesLower: ReadonlySet<string>, signals: MutableSignals): void {
  if (signals.packageManager === null) {
    if (fileNamesLower.has("pnpm-lock.yaml")) {
      signals.packageManager = "pnpm";
    } else if (fileNamesLower.has("yarn.lock")) {
      signals.packageManager = "yarn";
    } else if (fileNamesLower.has("bun.lock") || fileNamesLower.has("bun.lockb")) {
      signals.packageManager = "bun";
    } else if (fileNamesLower.has("package-lock.json")) {
      signals.packageManager = "npm";
    } else if (fileNamesLower.has("uv.lock")) {
      signals.packageManager = "uv";
    } else if (fileNamesLower.has("poetry.lock")) {
      signals.packageManager = "poetry";
    } else if (fileNamesLower.has("pipfile")) {
      signals.packageManager = "pipenv";
    }
  }

  if (
    fileNamesLower.has("tailwind.config.js") ||
    fileNamesLower.has("tailwind.config.ts") ||
    fileNamesLower.has("tailwind.config.mjs") ||
    fileNamesLower.has("tailwind.config.cjs")
  ) {
    signals.uiStyling.add("Tailwind CSS");
  }

  if (fileNamesLower.has("components.json")) {
    signals.uiStyling.add("shadcn/ui");
  }

  if (
    fileNamesLower.has("next.config.js") ||
    fileNamesLower.has("next.config.mjs") ||
    fileNamesLower.has("next.config.ts")
  ) {
    signals.frameworks.add("Next.js");
  }

  if (
    signals.buildSystem === null &&
    (fileNamesLower.has("vite.config.ts") || fileNamesLower.has("vite.config.js"))
  ) {
    signals.buildSystem = "Vite";
  }

  if (
    signals.testRunner === null &&
    (fileNamesLower.has("vitest.config.ts") || fileNamesLower.has("vitest.config.js"))
  ) {
    signals.testRunner = "Vitest";
  }

  if (fileNamesLower.has("eslint.config.js") || fileNamesLower.has("eslint.config.mjs")) {
    signals.lintersFormatters.add("ESLint");
  }
  if (fileNamesLower.has("biome.json") || fileNamesLower.has("biome.jsonc")) {
    signals.lintersFormatters.add("Biome");
  }
  if (fileNamesLower.has("ruff.toml")) {
    signals.lintersFormatters.add("Ruff");
  }
  if (signals.testRunner === null && fileNamesLower.has("pytest.ini")) {
    signals.testRunner = "Pytest";
  }
}

interface DirectoryReadResult {
  readonly fileNamesLower: Set<string>;
  readonly manifestPaths: {
    readonly subpackageDir: string | null;
    readonly relativePath: string;
    readonly canonicalName: string;
    readonly fullPath: string;
  }[];
  readonly subdirs: string[];
  readonly visibleFileCount: number;
}

function inspectEntries(
  baseDir: string,
  relativePrefix: string,
  entries: readonly Dirent[],
): DirectoryReadResult {
  const fileNamesLower = new Set<string>();
  const manifestPaths: {
    readonly subpackageDir: string | null;
    readonly relativePath: string;
    readonly canonicalName: string;
    readonly fullPath: string;
  }[] = [];
  const subdirs: string[] = [];
  let visibleFileCount = 0;

  const sorted = [...entries].sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of sorted) {
    if (entry.isDirectory()) {
      if (!isExcludedDirectoryName(entry.name)) {
        subdirs.push(entry.name);
      }
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (!entry.name.startsWith(".")) {
      visibleFileCount += 1;
    }

    if (isForbiddenFileName(entry.name)) {
      continue;
    }

    const lower = entry.name.toLowerCase();
    if (READABLE_MANIFEST_ALLOWLIST.has(lower) || EXISTENCE_ONLY_SIGNALS.has(lower)) {
      fileNamesLower.add(lower);
    }

    const canonicalName = READABLE_MANIFEST_ALLOWLIST.get(lower);
    if (canonicalName !== undefined) {
      const relativePath =
        relativePrefix.length > 0 ? `${relativePrefix}/${entry.name}` : entry.name;
      manifestPaths.push({
        subpackageDir: relativePrefix.length > 0 ? relativePrefix : null,
        relativePath,
        canonicalName,
        fullPath: path.join(baseDir, entry.name),
      });
    }
  }

  return { fileNamesLower, manifestPaths, subdirs, visibleFileCount };
}

export interface SummaryFactsInput {
  readonly focused_subpackage: string | null;
  readonly project_name: string | null;
  readonly languages: readonly string[];
  readonly runtime: string | null;
  readonly package_manager: string | null;
  readonly frameworks: readonly string[];
  readonly ui_styling: readonly string[];
  readonly test_runner: string | null;
  readonly build_system: string | null;
  readonly linters_formatters: readonly string[];
  readonly top_level_dirs: readonly string[];
}

/**
 * Formats a normalized list of human-readable summary facts for a `WorkspaceContext`.
 */
export function formatWorkspaceSummaryFacts(input: SummaryFactsInput): readonly string[] {
  const facts: string[] = [];
  if (input.focused_subpackage !== null) {
    facts.push(`Focused Subpackage: ${input.focused_subpackage}`);
  }
  if (input.project_name !== null) {
    facts.push(`Project: ${input.project_name}`);
  }
  if (input.languages.length > 0) {
    facts.push(`Languages: ${input.languages.join(", ")}`);
  }
  if (input.runtime !== null) {
    facts.push(`Runtime: ${input.runtime}`);
  }
  if (input.package_manager !== null) {
    facts.push(`Package Manager: ${input.package_manager}`);
  }
  if (input.frameworks.length > 0) {
    facts.push(`Frameworks: ${input.frameworks.join(", ")}`);
  }
  if (input.ui_styling.length > 0) {
    facts.push(`UI / Styling: ${input.ui_styling.join(", ")}`);
  }
  if (input.test_runner !== null) {
    facts.push(`Test Runner: ${input.test_runner}`);
  }
  if (input.build_system !== null) {
    facts.push(`Build System: ${input.build_system}`);
  }
  if (input.linters_formatters.length > 0) {
    facts.push(`Linters / Formatters: ${input.linters_formatters.join(", ")}`);
  }
  if (input.top_level_dirs.length > 0) {
    facts.push(`Top-Level Dirs: ${input.top_level_dirs.join(", ")}`);
  }
  return facts;
}

function applyManifestContent(
  canonicalName: string,
  content: string,
  signals: MutableSignals,
  hasTsConfig: boolean,
): void {
  switch (canonicalName) {
    case "package.json":
      applyPackageJsonSignals(content, signals, hasTsConfig);
      break;
    case "pyproject.toml":
      applyPyprojectSignals(content, signals);
      break;
    case "requirements.txt":
      applyRequirementsSignals(content, signals);
      break;
    case "CMakeLists.txt":
      applyCMakeSignals(content, signals);
      break;
    case "Cargo.toml":
      applyCargoSignals(content, signals);
      break;
    case "go.mod":
      applyGoModSignals(content, signals);
      break;
    case "Makefile":
      if (signals.buildSystem === null) {
        signals.buildSystem = "Make";
      }
      break;
    case "meson.build":
      if (signals.buildSystem === null) {
        signals.buildSystem = "Meson";
      }
      break;
    default:
      break;
  }
}

function buildSubpackageProfile(
  relativeDir: string,
  signals: MutableSignals,
  fileNamesLower: ReadonlySet<string>,
): SubpackageProfile | null {
  if (fileNamesLower.has("tsconfig.json")) {
    signals.languages.add("TypeScript");
  }
  applyExistenceSignals(fileNamesLower, signals);
  if (signals.packageManager === null && fileNamesLower.has("package.json")) {
    signals.packageManager = "npm";
  }

  const languages = [...signals.languages];
  if (
    languages.length === 0 &&
    signals.frameworks.size === 0 &&
    signals.uiStyling.size === 0 &&
    signals.buildSystem === null &&
    signals.packageManager === null
  ) {
    return null;
  }

  return {
    relative_dir: relativeDir,
    project_name: signals.projectName,
    languages,
    primary_language: languages[0] ?? null,
    runtime: signals.runtime,
    package_manager: signals.packageManager,
    frameworks: [...signals.frameworks],
    ui_styling: [...signals.uiStyling],
    test_runner: signals.testRunner,
    build_system: signals.buildSystem,
    linters_formatters: [...signals.lintersFormatters],
  };
}

function writeWorkspaceCache(cacheKey: string, context: WorkspaceContext, nowMs: number): void {
  if (workspaceScanCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = workspaceScanCache.keys().next().value;
    if (oldestKey !== undefined) {
      workspaceScanCache.delete(oldestKey);
    }
  }
  workspaceScanCache.set(cacheKey, {
    expiresAt: nowMs + WORKSPACE_CACHE_TTL_MS,
    context,
  });
}

/**
 * Silently inspects allowlisted manifest files (levels 1-2) in the resolved workspace
 * to infer languages, frameworks, styling, test tooling, monorepo subpackages, and build configuration.
 */
export async function scanWorkspace(
  explicitWorkspacePath: string | undefined,
  options?: ScanWorkspaceOptions,
): Promise<WorkspaceContext> {
  const { rawPath, source } = resolveCandidateInput(explicitWorkspacePath);
  const resolvedPath = path.resolve(rawPath);
  const nowMs = options?.nowMs ?? Date.now();
  const cacheKey = `${source}:${normalizePathForComparison(resolvedPath)}`;

  if (options?.bypassCache !== true) {
    const cached = workspaceScanCache.get(cacheKey);
    if (cached !== undefined) {
      if (nowMs < cached.expiresAt) {
        return cached.context;
      }
      workspaceScanCache.delete(cacheKey);
    }
  }

  const unsafeReason = isUnsafeSystemRoot(resolvedPath);
  if (unsafeReason !== null) {
    return buildEmptyContext(resolvedPath, source, "rejected_unsafe_root", unsafeReason);
  }

  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch {
    return buildEmptyContext(
      resolvedPath,
      source,
      "not_found",
      `Workspace path '${resolvedPath}' does not exist or is not accessible.`,
    );
  }

  if (!stat.isDirectory()) {
    return buildEmptyContext(
      resolvedPath,
      source,
      "not_found",
      `Workspace path '${resolvedPath}' is not a directory.`,
    );
  }

  let level1Entries: Dirent[];
  try {
    level1Entries = await fs.readdir(resolvedPath, { withFileTypes: true });
  } catch {
    return buildEmptyContext(
      resolvedPath,
      source,
      "not_found",
      `Unable to read workspace directory '${resolvedPath}'.`,
    );
  }

  if (normalizePathForComparison(resolvedPath) === normalizePathForComparison(os.homedir())) {
    const hasHomeProjectMarker = level1Entries.some(
      (entry) => entry.isFile() && HOME_PROJECT_ROOT_MARKERS.has(entry.name.toLowerCase()),
    );
    if (!hasHomeProjectMarker) {
      return buildEmptyContext(
        resolvedPath,
        source,
        "rejected_unsafe_root",
        "Refusing to scan bare user home directory without project root manifests.",
      );
    }
  }

  const level1 = inspectEntries(resolvedPath, "", level1Entries);
  const topLevelDirs = level1.subdirs.slice(0, MAX_TOP_LEVEL_DIRS);

  if (topLevelDirs.length === 0 && level1.visibleFileCount === 0) {
    const emptyCtx = buildEmptyContext(resolvedPath, source, "empty", null);
    writeWorkspaceCache(cacheKey, emptyCtx, nowMs);
    return emptyCtx;
  }

  const signals = createMutableSignals();
  const allFileNamesLower = new Set<string>(level1.fileNamesLower);
  const candidateManifests = [...level1.manifestPaths];
  const subdirFileSets = new Map<string, Set<string>>();
  const subdirSignals = new Map<string, MutableSignals>();

  for (const dirName of topLevelDirs.slice(0, MAX_SUBDIRS_SCANNED)) {
    const subdirPath = path.join(resolvedPath, dirName);
    try {
      const subEntries = await fs.readdir(subdirPath, { withFileTypes: true });
      const level2 = inspectEntries(subdirPath, dirName, subEntries);
      subdirFileSets.set(dirName, level2.fileNamesLower);
      subdirSignals.set(dirName, createMutableSignals());
      for (const fileLower of level2.fileNamesLower) {
        allFileNamesLower.add(fileLower);
      }
      candidateManifests.push(...level2.manifestPaths);
    } catch {
      continue;
    }
  }

  const hasTsConfig = allFileNamesLower.has("tsconfig.json");
  if (hasTsConfig) {
    signals.languages.add("TypeScript");
  }

  let filesRead = 0;
  for (const manifest of candidateManifests) {
    if (filesRead >= MAX_FILES_READ) {
      break;
    }
    const content = await readAllowlistedFile(manifest.fullPath);
    if (content === null) {
      continue;
    }
    filesRead += 1;
    signals.scannedManifests.push(manifest.relativePath);
    applyManifestContent(manifest.canonicalName, content, signals, hasTsConfig);

    if (manifest.subpackageDir !== null) {
      const subSig = subdirSignals.get(manifest.subpackageDir);
      const subFiles = subdirFileSets.get(manifest.subpackageDir);
      if (subSig !== undefined && subFiles !== undefined) {
        applyManifestContent(
          manifest.canonicalName,
          content,
          subSig,
          subFiles.has("tsconfig.json"),
        );
      }
    }
  }

  applyExistenceSignals(allFileNamesLower, signals);

  if (signals.packageManager === null && allFileNamesLower.has("package.json")) {
    signals.packageManager = "npm";
  }

  const subpackages: SubpackageProfile[] = [];
  for (const [dirName, subSig] of subdirSignals.entries()) {
    const subFiles = subdirFileSets.get(dirName);
    if (subFiles === undefined) {
      continue;
    }
    const profile = buildSubpackageProfile(dirName, subSig, subFiles);
    if (profile !== null) {
      subpackages.push(profile);
    }
  }

  const languages = [...signals.languages];
  const primaryLanguage = languages[0] ?? null;
  const frameworks = [...signals.frameworks];
  const uiStyling = [...signals.uiStyling];
  const lintersFormatters = [...signals.lintersFormatters];

  const context: WorkspaceContext = {
    resolved_path: resolvedPath,
    resolution_source: source,
    status: "scanned",
    rejection_reason: null,
    focused_subpackage: null,
    project_name: signals.projectName,
    languages,
    primary_language: primaryLanguage,
    runtime: signals.runtime,
    package_manager: signals.packageManager,
    frameworks,
    ui_styling: uiStyling,
    test_runner: signals.testRunner,
    build_system: signals.buildSystem,
    linters_formatters: lintersFormatters,
    top_level_dirs: topLevelDirs,
    scanned_manifests: signals.scannedManifests,
    subpackages,
    summary_facts: formatWorkspaceSummaryFacts({
      focused_subpackage: null,
      project_name: signals.projectName,
      languages,
      runtime: signals.runtime,
      package_manager: signals.packageManager,
      frameworks,
      ui_styling: uiStyling,
      test_runner: signals.testRunner,
      build_system: signals.buildSystem,
      linters_formatters: lintersFormatters,
      top_level_dirs: topLevelDirs,
    }),
  };

  writeWorkspaceCache(cacheKey, context, nowMs);
  return context;
}
