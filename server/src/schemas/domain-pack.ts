import { z } from "zod";
import { DomainIdSchema, type TriageSlot, TriageSlotSchema } from "./tool-inputs.js";

/**
 * Signals used by the Domain Router and monorepo subpackage disambiguator.
 */
export const WorkspaceDetectorsSchema = z.object({
  languages: z.array(z.string().trim().min(1)).optional(),
  frameworks: z.array(z.string().trim().min(1)).optional(),
  ui_styling: z.array(z.string().trim().min(1)).optional(),
  dir_hints: z.array(z.string().trim().min(1)).optional(),
});

export interface WorkspaceDetectors {
  readonly languages?: readonly string[] | undefined;
  readonly frameworks?: readonly string[] | undefined;
  readonly ui_styling?: readonly string[] | undefined;
  readonly dir_hints?: readonly string[] | undefined;
}

/**
 * Domain-specific composition guidance and review checklist rules for `synthesizer.ts`.
 */
export const DomainOutputSectionsSchema = z.object({
  objective_framing: z.string().trim().min(1),
  hard_constraint_rules: z.array(z.string().trim().min(1)).min(1),
  freedom_guidance: z.array(z.string().trim().min(1)).min(1),
  edge_cases_to_consider: z.array(z.string().trim().min(1)).min(1),
  review_checklist: z.array(z.string().trim().min(1)).min(1),
});

export type DomainOutputSections = z.infer<typeof DomainOutputSectionsSchema>;

/**
 * Validated schema for declarative YAML Domain Packs in `server/packs/*.yaml`.
 */
export const DomainPackSchema = z
  .object({
    id: DomainIdSchema,
    name: z.string().trim().min(1),
    description: z.string().trim().min(1),
    intent_keywords: z.array(z.string().trim().min(1)).optional(),
    trigger_keywords: z.array(z.string().trim().min(1)).min(1),
    workspace_detectors: WorkspaceDetectorsSchema,
    slots: z.tuple([TriageSlotSchema]).rest(TriageSlotSchema),
    output_sections: DomainOutputSectionsSchema,
  })
  .superRefine((pack, ctx) => {
    const seenIds = new Set<string>();

    pack.slots.forEach((slot, index) => {
      if (slot.id === "custom_notes") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slots", index, "id"],
          message: "Slot ID 'custom_notes' is reserved for free-text elicitation notes.",
        });
      }

      if (seenIds.has(slot.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slots", index, "id"],
          message: `Duplicate slot ID '${slot.id}' in Domain Pack '${pack.id}'.`,
        });
      }
      seenIds.add(slot.id);

      const hasMatchingDefault = slot.options.some((option) => option.value === slot.default);
      if (!hasMatchingDefault) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["slots", index, "default"],
          message: `Default value '${slot.default}' for slot '${slot.id}' does not match any option value.`,
        });
      }
    });
  });

export interface DomainPack {
  readonly id: z.infer<typeof DomainIdSchema>;
  readonly name: string;
  readonly description: string;
  readonly intent_keywords?: readonly string[] | undefined;
  readonly trigger_keywords: readonly string[];
  readonly workspace_detectors: WorkspaceDetectors;
  readonly slots: readonly [TriageSlot, ...TriageSlot[]];
  readonly output_sections: DomainOutputSections;
}
