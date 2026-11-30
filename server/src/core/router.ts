import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { type DomainPack, DomainPackSchema } from "../schemas/domain-pack.js";
import type { DomainId } from "../schemas/tool-inputs.js";
import type { SubpackageProfile, WorkspaceContext } from "../schemas/workspace.js";
import { formatWorkspaceSummaryFacts } from "./scanner.js";

export type RouteMatchReason = "host_hint" | "keyword_routing" | "workspace_signal" | "fallback";

export interface DomainRouteResult {
  readonly pack: DomainPack;
  readonly matched_by: RouteMatchReason;
  readonly matched_keywords: readonly string[];
  readonly focused_workspace: WorkspaceContext;
}

export interface RouteDomainPackParams {
  readonly packs?: ReadonlyMap<DomainId, DomainPack> | undefined;
  readonly prompt: string;
  readonly detected_domain?: DomainId | undefined;
  readonly already_specified_facts?: readonly string[] | undefined;
  readonly detected_constraints?: readonly string[] | undefined;
  readonly workspace: WorkspaceContext;
}

let cachedBundledPacks: ReadonlyMap<DomainId, DomainPack> | null = null;

/**
 * Resolves the bundled `server/packs` directory relative to this module so it works
 * identically from TypeScript source (`src/core/`) and compiled builds (`dist/core/`).
 */
export function resolveBundledPacksDir(): string {
  return fileURLToPath(new URL("../../packs", import.meta.url));
}

/**
 * Clears the cached bundled Domain Packs map. Intended for deterministic tests.
 */
export function clearDomainPackCache(): void {
  cachedBundledPacks = null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function containsTermBoundarySafe(corpus: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length === 0) {
    return false;
  }
  const escaped = escapeRegExp(trimmed);
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
  return pattern.test(corpus);
}

/**
 * Loads and validates all YAML Domain Packs in the specified directory using `DomainPackSchema`.
 */
export function loadDomainPacksFromDir(
  packsDir: string = resolveBundledPacksDir(),
): ReadonlyMap<DomainId, DomainPack> {
  const entries = fs
    .readdirSync(packsDir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        (entry.name.toLowerCase().endsWith(".yaml") || entry.name.toLowerCase().endsWith(".yml")),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  if (entries.length === 0) {
    throw new Error(`No YAML Domain Packs found in '${packsDir}'.`);
  }

  const packs = new Map<DomainId, DomainPack>();

  for (const entry of entries) {
    const filePath = path.join(packsDir, entry.name);
    const rawContent = fs.readFileSync(filePath, "utf8");
    const parsedYaml: unknown = parseYaml(rawContent);
    const validated = DomainPackSchema.safeParse(parsedYaml);

    if (!validated.success) {
      const issues = validated.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Invalid Domain Pack '${entry.name}': ${issues}`);
    }

    const pack: DomainPack = {
      id: validated.data.id,
      name: validated.data.name,
      description: validated.data.description,
      trigger_keywords: validated.data.trigger_keywords,
      workspace_detectors: {
        languages: validated.data.workspace_detectors.languages,
        frameworks: validated.data.workspace_detectors.frameworks,
        ui_styling: validated.data.workspace_detectors.ui_styling,
        dir_hints: validated.data.workspace_detectors.dir_hints,
      },
      slots: validated.data.slots,
      output_sections: validated.data.output_sections,
    };

    if (packs.has(pack.id)) {
      throw new Error(`Duplicate Domain Pack ID '${pack.id}' in '${entry.name}'.`);
    }

    packs.set(pack.id, pack);
  }

  return packs;
}

/**
 * Returns the cached bundled Domain Packs map, loading and validating all YAML files on first access.
 */
export function getBundledDomainPacks(): ReadonlyMap<DomainId, DomainPack> {
  if (cachedBundledPacks === null) {
    cachedBundledPacks = loadDomainPacksFromDir();
  }
  return cachedBundledPacks;
}

function countIntersection(
  actual: readonly string[],
  expected: readonly string[] | undefined,
): number {
  if (expected === undefined || expected.length === 0 || actual.length === 0) {
    return 0;
  }
  const expectedLower = new Set(expected.map((item) => item.toLowerCase()));
  let matches = 0;
  for (const value of actual) {
    if (expectedLower.has(value.toLowerCase())) {
      matches += 1;
    }
  }
  return matches;
}

function scoreSubpackageForPack(
  subpackage: SubpackageProfile,
  pack: DomainPack,
  promptCorpus: string,
): number {
  let score = 0;

  if (containsTermBoundarySafe(promptCorpus, subpackage.relative_dir)) {
    score += 6;
  }

  score += countIntersection(subpackage.frameworks, pack.workspace_detectors.frameworks) * 3;
  score += countIntersection(subpackage.ui_styling, pack.workspace_detectors.ui_styling) * 3;
  score += countIntersection(subpackage.languages, pack.workspace_detectors.languages) * 2;

  const dirHints = pack.workspace_detectors.dir_hints;
  if (
    dirHints !== undefined &&
    dirHints.some((hint) => hint.toLowerCase() === subpackage.relative_dir.toLowerCase())
  ) {
    score += 2;
  }

  return score;
}

/**
 * In monorepos with multiple subpackages (`frontend/` vs `backend/`), focuses `WorkspaceContext`
 * onto the subpackage best aligned with the selected Domain Pack and prompt mentions.
 */
export function focusWorkspaceForDomain(
  workspace: WorkspaceContext,
  pack: DomainPack,
  promptCorpus: string,
): WorkspaceContext {
  if (workspace.subpackages.length <= 1) {
    return workspace;
  }

  const scored = workspace.subpackages
    .map((subpackage) => ({
      subpackage,
      score: scoreSubpackageForPack(subpackage, pack, promptCorpus),
    }))
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  if (top === undefined || top.score <= 0) {
    return workspace;
  }

  const runnerUp = scored[1];
  if (runnerUp !== undefined && runnerUp.score === top.score) {
    return workspace;
  }

  const winner = top.subpackage;
  const projectName = winner.project_name ?? workspace.project_name;

  return {
    ...workspace,
    focused_subpackage: winner.relative_dir,
    project_name: projectName,
    languages: winner.languages,
    primary_language: winner.primary_language,
    runtime: winner.runtime,
    package_manager: winner.package_manager,
    frameworks: winner.frameworks,
    ui_styling: winner.ui_styling,
    test_runner: winner.test_runner,
    build_system: winner.build_system,
    linters_formatters: winner.linters_formatters,
    summary_facts: formatWorkspaceSummaryFacts({
      focused_subpackage: winner.relative_dir,
      project_name: projectName,
      languages: winner.languages,
      runtime: winner.runtime,
      package_manager: winner.package_manager,
      frameworks: winner.frameworks,
      ui_styling: winner.ui_styling,
      test_runner: winner.test_runner,
      build_system: winner.build_system,
      linters_formatters: winner.linters_formatters,
      top_level_dirs: workspace.top_level_dirs,
    }),
  };
}

function collectMatchedKeywords(corpus: string, keywords: readonly string[]): string[] {
  return keywords.filter((keyword) => containsTermBoundarySafe(corpus, keyword));
}

function selectFallbackPack(packs: ReadonlyMap<DomainId, DomainPack>): DomainPack {
  const catchall = packs.get("general-catchall");
  if (catchall !== undefined) {
    return catchall;
  }
  const coding = packs.get("coding-architecture");
  if (coding !== undefined) {
    return coding;
  }
  const first = packs.values().next().value;
  if (first === undefined) {
    throw new Error("Domain Pack registry is empty.");
  }
  return first;
}

/**
 * Selects the best-matching Domain Pack from host hints, trigger keywords, and workspace signals,
 * and narrows monorepo `WorkspaceContext` to the subpackage aligned with that domain.
 */
export function routeDomainPack(params: RouteDomainPackParams): DomainRouteResult {
  const packs = params.packs ?? getBundledDomainPacks();
  const corpus = [
    params.prompt,
    ...(params.already_specified_facts ?? []),
    ...(params.detected_constraints ?? []),
  ].join("\n");

  if (params.detected_domain !== undefined) {
    const hintedPack = packs.get(params.detected_domain);
    if (hintedPack !== undefined) {
      return {
        pack: hintedPack,
        matched_by: "host_hint",
        matched_keywords: collectMatchedKeywords(corpus, hintedPack.trigger_keywords),
        focused_workspace: focusWorkspaceForDomain(params.workspace, hintedPack, corpus),
      };
    }
  }

  let bestPack: DomainPack | null = null;
  let bestScore = 0;
  let bestKeywords: string[] = [];

  for (const pack of packs.values()) {
    const matchedKeywords = collectMatchedKeywords(corpus, pack.trigger_keywords);
    let score = 0;
    for (const keyword of matchedKeywords) {
      score += keyword.includes(" ") ? 3 : 2;
    }

    if (matchedKeywords.length > 0) {
      const stylingHits = countIntersection(
        params.workspace.ui_styling,
        pack.workspace_detectors.ui_styling,
      );
      const frameworkHits = countIntersection(
        params.workspace.frameworks,
        pack.workspace_detectors.frameworks,
      );
      if (stylingHits > 0 || frameworkHits > 0) {
        score += 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestPack = pack;
      bestKeywords = matchedKeywords;
    }
  }

  if (bestPack !== null && bestScore > 0) {
    return {
      pack: bestPack,
      matched_by: "keyword_routing",
      matched_keywords: bestKeywords,
      focused_workspace: focusWorkspaceForDomain(params.workspace, bestPack, corpus),
    };
  }

  const fallbackPack = selectFallbackPack(packs);
  return {
    pack: fallbackPack,
    matched_by: "fallback",
    matched_keywords: [],
    focused_workspace: focusWorkspaceForDomain(params.workspace, fallbackPack, corpus),
  };
}
