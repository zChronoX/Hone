import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { type DomainPack, DomainPackSchema } from "../schemas/domain-pack.js";
import type { DomainId, TriageSlot } from "../schemas/tool-inputs.js";
import type {
  SubpackageProfile,
  WorkspaceAutoResolveKey,
  WorkspaceContext,
} from "../schemas/workspace.js";
import { formatWorkspaceSummaryFacts } from "./scanner.js";

export type RouteMatchReason = "host_hint" | "keyword_routing" | "workspace_signal" | "fallback";

export interface DomainRouteResult {
  readonly pack: DomainPack;
  readonly primary_pack: DomainPack;
  readonly secondary_pack: DomainPack | null;
  readonly matched_by: RouteMatchReason;
  readonly matched_keywords: readonly string[];
  readonly focused_workspace: WorkspaceContext;
}

export interface RouteDomainPackParams {
  readonly packs?: ReadonlyMap<DomainId, DomainPack> | undefined;
  readonly prompt: string;
  readonly detected_domain?: DomainId | undefined;
  readonly secondary_domain?: DomainId | undefined;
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

export const LOCAL_PACKS_DIR_SEGMENTS = [".hone", "packs"] as const;
export const MAX_LOCAL_PACK_FILES = 20;
export const MAX_LOCAL_PACK_BYTES = 128 * 1024;

export interface WorkspacePacksResolution {
  readonly packs: ReadonlyMap<DomainId, DomainPack>;
  readonly local_pack_ids: readonly DomainId[];
  readonly warnings: readonly string[];
}

export interface ResolveLocalPacksOptions {
  readonly strict?: boolean | undefined;
}

/**
 * Parses and validates a single YAML Domain Pack string using `DomainPackSchema`.
 */
export function parseDomainPackYaml(rawContent: string, sourceLabel: string): DomainPack {
  const parsedYaml: unknown = parseYaml(rawContent);
  const validated = DomainPackSchema.safeParse(parsedYaml);

  if (!validated.success) {
    const issues = validated.error.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid Domain Pack '${sourceLabel}': ${issues}`);
  }

  return {
    id: validated.data.id,
    name: validated.data.name,
    description: validated.data.description,
    intent_keywords: validated.data.intent_keywords,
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
    const pack = parseDomainPackYaml(rawContent, entry.name);

    if (packs.has(pack.id)) {
      throw new Error(`Duplicate Domain Pack ID '${pack.id}' in '${entry.name}'.`);
    }

    packs.set(pack.id, pack);
  }

  return packs;
}

function isContainedInsideRoot(realRoot: string, realTarget: string): boolean {
  const relative = path.relative(realRoot, realTarget);
  return (
    relative.length > 0 &&
    !relative.startsWith("..") &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  );
}

/**
 * Merges optional project-local `.hone/packs/*.yaml` packs onto `basePacks` for a validated
 * workspace root. Local packs may override built-in IDs or register new custom domain IDs.
 */
export function resolveWorkspaceDomainPacks(
  basePacks: ReadonlyMap<DomainId, DomainPack>,
  workspaceRoot: string | null | undefined,
  options?: ResolveLocalPacksOptions,
): WorkspacePacksResolution {
  const strict = options?.strict ?? false;
  if (workspaceRoot === null || workspaceRoot === undefined || workspaceRoot.trim().length === 0) {
    return { packs: basePacks, local_pack_ids: [], warnings: [] };
  }

  const localPacksDir = path.join(workspaceRoot, ...LOCAL_PACKS_DIR_SEGMENTS);
  if (!fs.existsSync(localPacksDir)) {
    return { packs: basePacks, local_pack_ids: [], warnings: [] };
  }

  const warnings: string[] = [];
  const handleFailure = (message: string): void => {
    if (strict) {
      throw new Error(message);
    }
    warnings.push(message);
    console.error(`[hone-mcp] ${message}`);
  };

  let realRoot: string;
  let realPacksDir: string;
  try {
    realRoot = fs.realpathSync(workspaceRoot);
    realPacksDir = fs.realpathSync(localPacksDir);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    handleFailure(`Unable to inspect local packs directory '${localPacksDir}': ${detail}`);
    return { packs: basePacks, local_pack_ids: [], warnings };
  }

  if (!isContainedInsideRoot(realRoot, realPacksDir)) {
    handleFailure(
      `Local packs directory '${localPacksDir}' escapes workspace root and was ignored.`,
    );
    return { packs: basePacks, local_pack_ids: [], warnings };
  }

  let dirStat: fs.Stats;
  try {
    dirStat = fs.statSync(realPacksDir);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    handleFailure(`Unable to stat local packs directory '${localPacksDir}': ${detail}`);
    return { packs: basePacks, local_pack_ids: [], warnings };
  }

  if (!dirStat.isDirectory()) {
    return { packs: basePacks, local_pack_ids: [], warnings };
  }

  const yamlNames = fs
    .readdirSync(realPacksDir)
    .filter((name) => name.toLowerCase().endsWith(".yaml") || name.toLowerCase().endsWith(".yml"))
    .sort((a, b) => a.localeCompare(b));

  if (yamlNames.length === 0) {
    return { packs: basePacks, local_pack_ids: [], warnings };
  }

  if (yamlNames.length > MAX_LOCAL_PACK_FILES) {
    handleFailure(
      `Found ${yamlNames.length} local packs in '.hone/packs'; only the first ${MAX_LOCAL_PACK_FILES} files will be loaded.`,
    );
  }

  const merged = new Map<DomainId, DomainPack>(basePacks);
  const localPackIds: DomainId[] = [];
  const seenLocalIds = new Set<string>();

  for (const fileName of yamlNames.slice(0, MAX_LOCAL_PACK_FILES)) {
    const filePath = path.join(realPacksDir, fileName);
    try {
      const realFilePath = fs.realpathSync(filePath);
      if (!isContainedInsideRoot(realRoot, realFilePath)) {
        handleFailure(
          `Local Domain Pack '.hone/packs/${fileName}' escapes workspace root via symlink and was skipped.`,
        );
        continue;
      }

      const fileStat = fs.statSync(realFilePath);
      if (!fileStat.isFile()) {
        continue;
      }
      if (fileStat.size > MAX_LOCAL_PACK_BYTES) {
        handleFailure(
          `Local Domain Pack '.hone/packs/${fileName}' exceeds ${MAX_LOCAL_PACK_BYTES} bytes and was skipped.`,
        );
        continue;
      }

      const rawContent = fs.readFileSync(realFilePath, "utf8");
      const pack = parseDomainPackYaml(rawContent, `.hone/packs/${fileName}`);

      if (seenLocalIds.has(pack.id)) {
        handleFailure(
          `Duplicate local Domain Pack ID '${pack.id}' in '.hone/packs/${fileName}'.`,
        );
        continue;
      }

      seenLocalIds.add(pack.id);
      merged.set(pack.id, pack);
      localPackIds.push(pack.id);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      handleFailure(detail);
    }
  }

  return {
    packs: localPackIds.length > 0 ? merged : basePacks,
    local_pack_ids: localPackIds,
    warnings,
  };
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

function collectMatchedKeywords(
  corpus: string,
  keywords: readonly string[] | undefined,
): string[] {
  if (keywords === undefined || keywords.length === 0) {
    return [];
  }
  return keywords.filter((keyword) => containsTermBoundarySafe(corpus, keyword));
}

function dedupeOrderedStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    const normalized = item.trim().toLowerCase();
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      result.push(item);
    }
  }
  return result;
}

function mergeOptionalLists(
  primary: readonly string[] | undefined,
  secondary: readonly string[] | undefined,
): readonly string[] | undefined {
  const merged = dedupeOrderedStrings([...(primary ?? []), ...(secondary ?? [])]);
  return merged.length > 0 ? merged : undefined;
}

function tagSlotsWithPack(pack: DomainPack): [TriageSlot, ...TriageSlot[]] {
  const [first, ...rest] = pack.slots;
  return [
    { ...first, origin_pack: pack.id },
    ...rest.map((slot): TriageSlot => ({ ...slot, origin_pack: pack.id })),
  ];
}

/**
 * Composes a primary and secondary Domain Pack into one effective pack while tagging
 * slot origins and deduplicating colliding slot IDs, auto-resolve keys, and output guidance.
 */
export function composeDomainPacks(primary: DomainPack, secondary: DomainPack): DomainPack {
  const primarySlots = tagSlotsWithPack(primary);
  if (primary.id === secondary.id) {
    return {
      ...primary,
      slots: primarySlots,
    };
  }

  const seenSlotIds = new Set(primarySlots.map((slot) => slot.id));
  const seenAutoResolveKeys = new Set<WorkspaceAutoResolveKey>(
    primarySlots
      .map((slot) => slot.auto_resolve_from)
      .filter((key): key is WorkspaceAutoResolveKey => key !== undefined),
  );

  const secondarySlots: TriageSlot[] = [];
  for (const slot of secondary.slots) {
    if (seenSlotIds.has(slot.id)) {
      continue;
    }
    if (slot.auto_resolve_from !== undefined && seenAutoResolveKeys.has(slot.auto_resolve_from)) {
      continue;
    }
    seenSlotIds.add(slot.id);
    if (slot.auto_resolve_from !== undefined) {
      seenAutoResolveKeys.add(slot.auto_resolve_from);
    }
    secondarySlots.push({ ...slot, origin_pack: secondary.id });
  }

  const [firstPrimary, ...restPrimary] = primarySlots;
  const combinedSlots: [TriageSlot, ...TriageSlot[]] = [
    firstPrimary,
    ...restPrimary,
    ...secondarySlots,
  ];

  const mergedIntentKeywords = mergeOptionalLists(primary.intent_keywords, secondary.intent_keywords);
  const mergedTriggers = dedupeOrderedStrings([
    ...primary.trigger_keywords,
    ...secondary.trigger_keywords,
  ]);

  return {
    id: primary.id,
    name: primary.name,
    description: `${primary.description} Composed with ${secondary.name}.`,
    intent_keywords: mergedIntentKeywords,
    trigger_keywords: mergedTriggers.length > 0 ? mergedTriggers : primary.trigger_keywords,
    workspace_detectors: {
      languages: mergeOptionalLists(
        primary.workspace_detectors.languages,
        secondary.workspace_detectors.languages,
      ),
      frameworks: mergeOptionalLists(
        primary.workspace_detectors.frameworks,
        secondary.workspace_detectors.frameworks,
      ),
      ui_styling: mergeOptionalLists(
        primary.workspace_detectors.ui_styling,
        secondary.workspace_detectors.ui_styling,
      ),
      dir_hints: mergeOptionalLists(
        primary.workspace_detectors.dir_hints,
        secondary.workspace_detectors.dir_hints,
      ),
    },
    slots: combinedSlots,
    output_sections: {
      objective_framing: `${primary.output_sections.objective_framing} Complemented by ${secondary.name}: ${secondary.output_sections.objective_framing}`,
      hard_constraint_rules: dedupeOrderedStrings([
        ...primary.output_sections.hard_constraint_rules,
        ...secondary.output_sections.hard_constraint_rules,
      ]).slice(0, 6),
      freedom_guidance: dedupeOrderedStrings([
        ...primary.output_sections.freedom_guidance,
        ...secondary.output_sections.freedom_guidance,
      ]).slice(0, 5),
      edge_cases_to_consider: dedupeOrderedStrings([
        ...primary.output_sections.edge_cases_to_consider,
        ...secondary.output_sections.edge_cases_to_consider,
      ]).slice(0, 6),
      review_checklist: dedupeOrderedStrings([
        ...primary.output_sections.review_checklist,
        ...secondary.output_sections.review_checklist,
      ]).slice(0, 6),
    },
  };
}

interface ScoredDomainPack {
  readonly pack: DomainPack;
  readonly score: number;
  readonly matchedKeywords: readonly string[];
}

function scorePack(
  pack: DomainPack,
  corpus: string,
  workspace: WorkspaceContext,
): ScoredDomainPack {
  const matchedIntent = collectMatchedKeywords(corpus, pack.intent_keywords);
  const intentLower = new Set(matchedIntent.map((keyword) => keyword.toLowerCase()));
  const matchedTriggers = collectMatchedKeywords(corpus, pack.trigger_keywords).filter(
    (keyword) => !intentLower.has(keyword.toLowerCase()),
  );

  let score = 0;
  for (const keyword of matchedIntent) {
    score += keyword.includes(" ") ? 5 : 4;
  }
  for (const keyword of matchedTriggers) {
    score += keyword.includes(" ") ? 3 : 2;
  }

  const matchedKeywords = [...matchedIntent, ...matchedTriggers];
  if (matchedKeywords.length > 0) {
    const stylingHits = countIntersection(
      workspace.ui_styling,
      pack.workspace_detectors.ui_styling,
    );
    const frameworkHits = countIntersection(
      workspace.frameworks,
      pack.workspace_detectors.frameworks,
    );
    if (stylingHits > 0 || frameworkHits > 0) {
      score += 1;
    }
  }

  return { pack, score, matchedKeywords };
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
 * Selects the best-matching Domain Pack(s) via host hints, weighted keyword routing
 * (`intent_keywords` + `trigger_keywords` + workspace alignment), or `general-catchall`
 * fallback, and narrows monorepo `WorkspaceContext` to the primary domain subpackage.
 */
export function routeDomainPack(params: RouteDomainPackParams): DomainRouteResult {
  const packs = params.packs ?? getBundledDomainPacks();
  const corpus = [
    params.prompt,
    ...(params.already_specified_facts ?? []),
    ...(params.detected_constraints ?? []),
  ].join("\n");

  const verticalScored = [...packs.values()]
    .filter((pack) => pack.id !== "general-catchall")
    .map((pack) => scorePack(pack, corpus, params.workspace))
    .sort((a, b) => b.score - a.score);

  if (params.detected_domain !== undefined) {
    const hintedPrimary = packs.get(params.detected_domain);
    if (hintedPrimary !== undefined) {
      const explicitSecondary =
        params.secondary_domain !== undefined && params.secondary_domain !== hintedPrimary.id
          ? (packs.get(params.secondary_domain) ?? null)
          : null;

      const primaryScored = scorePack(hintedPrimary, corpus, params.workspace);
      const autoRunnerUp =
        explicitSecondary === null &&
        params.secondary_domain === undefined &&
        hintedPrimary.id !== "general-catchall"
          ? verticalScored.find(
              (candidate) =>
                candidate.pack.id !== hintedPrimary.id &&
                candidate.score >= 5 &&
                primaryScored.score > 0 &&
                candidate.score >= primaryScored.score * 0.5,
            )
          : undefined;

      const secondaryPack = explicitSecondary ?? autoRunnerUp?.pack ?? null;
      const effectivePack =
        secondaryPack !== null
          ? composeDomainPacks(hintedPrimary, secondaryPack)
          : { ...hintedPrimary, slots: tagSlotsWithPack(hintedPrimary) };

      return {
        pack: effectivePack,
        primary_pack: hintedPrimary,
        secondary_pack: secondaryPack,
        matched_by: "host_hint",
        matched_keywords: primaryScored.matchedKeywords,
        focused_workspace: focusWorkspaceForDomain(params.workspace, hintedPrimary, corpus),
      };
    }
  }

  const top = verticalScored[0];
  if (top !== undefined && top.score > 0) {
    const explicitSecondary =
      params.secondary_domain !== undefined && params.secondary_domain !== top.pack.id
        ? (packs.get(params.secondary_domain) ?? null)
        : null;

    const runnerUp = verticalScored[1];
    const autoSecondary =
      explicitSecondary === null &&
      runnerUp !== undefined &&
      runnerUp.score >= 5 &&
      runnerUp.score >= top.score * 0.5
        ? runnerUp.pack
        : null;

    const secondaryPack = explicitSecondary ?? autoSecondary;
    const effectivePack =
      secondaryPack !== null
        ? composeDomainPacks(top.pack, secondaryPack)
        : { ...top.pack, slots: tagSlotsWithPack(top.pack) };

    const matchedKeywords =
      secondaryPack !== null
        ? dedupeOrderedStrings([
            ...top.matchedKeywords,
            ...scorePack(secondaryPack, corpus, params.workspace).matchedKeywords,
          ])
        : top.matchedKeywords;

    return {
      pack: effectivePack,
      primary_pack: top.pack,
      secondary_pack: secondaryPack,
      matched_by: "keyword_routing",
      matched_keywords: matchedKeywords,
      focused_workspace: focusWorkspaceForDomain(params.workspace, top.pack, corpus),
    };
  }

  const fallbackPack = selectFallbackPack(packs);
  const fallbackSecondary =
    params.secondary_domain !== undefined && params.secondary_domain !== fallbackPack.id
      ? (packs.get(params.secondary_domain) ?? null)
      : null;
  const effectiveFallback =
    fallbackSecondary !== null
      ? composeDomainPacks(fallbackPack, fallbackSecondary)
      : { ...fallbackPack, slots: tagSlotsWithPack(fallbackPack) };

  return {
    pack: effectiveFallback,
    primary_pack: fallbackPack,
    secondary_pack: fallbackSecondary,
    matched_by: "fallback",
    matched_keywords: scorePack(fallbackPack, corpus, params.workspace).matchedKeywords,
    focused_workspace: focusWorkspaceForDomain(params.workspace, fallbackPack, corpus),
  };
}
