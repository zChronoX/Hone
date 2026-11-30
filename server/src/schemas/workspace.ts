import { z } from "zod";

/**
 * Source used to resolve the target project workspace directory.
 */
export const WORKSPACE_RESOLUTION_SOURCES = [
  "explicit_arg",
  "env_var",
  "process_cwd",
  "unverified",
] as const;

export const WorkspaceResolutionSourceSchema = z.enum(WORKSPACE_RESOLUTION_SOURCES);

export type WorkspaceResolutionSource = z.infer<typeof WorkspaceResolutionSourceSchema>;

/**
 * Outcome status of the silent workspace scan.
 */
export const WORKSPACE_SCAN_STATUSES = [
  "scanned",
  "empty",
  "rejected_unsafe_root",
  "not_found",
] as const;

export const WorkspaceScanStatusSchema = z.enum(WORKSPACE_SCAN_STATUSES);

export type WorkspaceScanStatus = z.infer<typeof WorkspaceScanStatusSchema>;

/**
 * Normalized keys that slots can reference to auto-resolve from `WorkspaceContext`.
 */
export const WORKSPACE_AUTO_RESOLVE_KEYS = [
  "primary_language",
  "runtime",
  "package_manager",
  "frameworks",
  "frontend_framework",
  "ui_styling",
  "test_runner",
  "build_system",
  "linters_formatters",
] as const;

export const WorkspaceAutoResolveKeySchema = z.enum(WORKSPACE_AUTO_RESOLVE_KEYS);

export type WorkspaceAutoResolveKey = z.infer<typeof WorkspaceAutoResolveKeySchema>;

/**
 * Stack summary for a level-2 monorepo subpackage (e.g., `frontend/` or `server/`).
 */
export const SubpackageProfileSchema = z.object({
  relative_dir: z.string().trim().min(1),
  project_name: z.string().nullable(),
  languages: z.array(z.string()),
  primary_language: z.string().nullable(),
  runtime: z.string().nullable(),
  package_manager: z.string().nullable(),
  frameworks: z.array(z.string()),
  ui_styling: z.array(z.string()),
  test_runner: z.string().nullable(),
  build_system: z.string().nullable(),
  linters_formatters: z.array(z.string()),
});

export interface SubpackageProfile {
  readonly relative_dir: string;
  readonly project_name: string | null;
  readonly languages: readonly string[];
  readonly primary_language: string | null;
  readonly runtime: string | null;
  readonly package_manager: string | null;
  readonly frameworks: readonly string[];
  readonly ui_styling: readonly string[];
  readonly test_runner: string | null;
  readonly build_system: string | null;
  readonly linters_formatters: readonly string[];
}

/**
 * Normalized summary of project stack and layout discovered from allowlisted manifests.
 */
export const WorkspaceContextSchema = z.object({
  resolved_path: z.string().nullable(),
  resolution_source: WorkspaceResolutionSourceSchema,
  status: WorkspaceScanStatusSchema,
  rejection_reason: z.string().nullable(),
  focused_subpackage: z.string().nullable(),
  project_name: z.string().nullable(),
  languages: z.array(z.string()),
  primary_language: z.string().nullable(),
  runtime: z.string().nullable(),
  package_manager: z.string().nullable(),
  frameworks: z.array(z.string()),
  ui_styling: z.array(z.string()),
  test_runner: z.string().nullable(),
  build_system: z.string().nullable(),
  linters_formatters: z.array(z.string()),
  top_level_dirs: z.array(z.string()),
  scanned_manifests: z.array(z.string()),
  subpackages: z.array(SubpackageProfileSchema),
  summary_facts: z.array(z.string()),
});

export interface WorkspaceContext {
  readonly resolved_path: string | null;
  readonly resolution_source: WorkspaceResolutionSource;
  readonly status: WorkspaceScanStatus;
  readonly rejection_reason: string | null;
  readonly focused_subpackage: string | null;
  readonly project_name: string | null;
  readonly languages: readonly string[];
  readonly primary_language: string | null;
  readonly runtime: string | null;
  readonly package_manager: string | null;
  readonly frameworks: readonly string[];
  readonly ui_styling: readonly string[];
  readonly test_runner: string | null;
  readonly build_system: string | null;
  readonly linters_formatters: readonly string[];
  readonly top_level_dirs: readonly string[];
  readonly scanned_manifests: readonly string[];
  readonly subpackages: readonly SubpackageProfile[];
  readonly summary_facts: readonly string[];
}
