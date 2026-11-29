import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CUSTOM_NOTES_FIELD,
  buildElicitationFormSchema,
  supportsFormElicitation,
} from "../src/core/elicitation.js";
import { selectPhase1Questions } from "../src/core/phase1-skeleton.js";
import { createHoneServer } from "../src/server.js";

interface TextContentItem {
  type: string;
  text: string;
}

function extractText(content: unknown): string {
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("Expected non-empty content array.");
  }
  const first = content[0] as TextContentItem | undefined;
  if (first === undefined || first.type !== "text") {
    throw new Error("Expected text content block.");
  }
  return first.text;
}

function extractJson(content: unknown): Record<string, unknown> {
  return JSON.parse(extractText(content)) as Record<string, unknown>;
}

describe("Dual-Path Interaction Adapter (Elicitation + Fallback)", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      if (cleanup !== undefined) {
        await cleanup();
      }
    }
  });

  async function connectPair(
    clientOptions: ConstructorParameters<typeof Client>[1],
  ): Promise<Client> {
    const server = createHoneServer();
    const client = new Client(
      { name: "hone-elicitation-test-client", version: "0.1.0" },
      clientOptions,
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    cleanups.push(async () => {
      await client.close();
      await server.close();
    });

    return client;
  }

  it("correctly evaluates form-mode elicitation capability shapes", () => {
    expect(supportsFormElicitation(undefined)).toBe(false);
    expect(supportsFormElicitation({})).toBe(false);
    expect(supportsFormElicitation({ elicitation: { url: {} } })).toBe(false);
    expect(supportsFormElicitation({ elicitation: {} })).toBe(true);
    expect(supportsFormElicitation({ elicitation: { form: {} } })).toBe(true);
    expect(supportsFormElicitation({ elicitation: { form: {}, url: {} } })).toBe(true);
  });

  it("builds flat SEP-1330 requestedSchema with optional custom_notes excluded from required", () => {
    const quickQuestions = selectPhase1Questions("quick");
    const schema = buildElicitationFormSchema(quickQuestions);

    expect(schema.type).toBe("object");
    expect(Object.keys(schema.properties)).toEqual([
      "delivery_scope",
      "architecture_posture",
      "verification_depth",
      CUSTOM_NOTES_FIELD,
    ]);
    expect(schema.required).toEqual([
      "delivery_scope",
      "architecture_posture",
      "verification_depth",
    ]);
    expect(schema.required).not.toContain(CUSTOM_NOTES_FIELD);

    const deliveryProp = schema.properties["delivery_scope"];
    expect(deliveryProp).toBeDefined();
    if (deliveryProp !== undefined && "oneOf" in deliveryProp) {
      expect(deliveryProp.oneOf.length).toBe(3);
      expect(deliveryProp.oneOf[0]?.const).toBe("production-complete");
      expect(deliveryProp.oneOf[0]?.title).toContain("Production-Complete");
      expect(deliveryProp.oneOf[0]?.title).toContain("-");
    } else {
      throw new Error("Expected TitledSingleSelectEnumSchema with oneOf.");
    }
  });

  it("never triggers elicitation in auto mode even when client supports forms", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });
    const elicitSpy = vi.fn(async () => ({
      action: "accept" as const,
      content: {},
    }));
    client.setRequestHandler("elicitation/create", elicitSpy);

    const result = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Add rate limiting middleware",
        mode: "auto",
      },
    });

    expect(elicitSpy).not.toHaveBeenCalled();
    expect(result.isError).toBeFalsy();
    expect(extractText(result.content)).toContain("`auto_mode`");
  });

  it("completes Path A native elicitation in quick and deep modes with custom_notes", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });

    const capturedModes: unknown[] = [];
    const capturedPropertyCounts: number[] = [];

    client.setRequestHandler("elicitation/create", async (request) => {
      capturedModes.push(request.params.mode);
      if (request.params.mode !== "url") {
        capturedPropertyCounts.push(Object.keys(request.params.requestedSchema.properties).length);
      }

      return {
        action: "accept",
        content: {
          delivery_scope: "production-complete",
          architecture_posture: "extensible-plugin",
          verification_depth: "unit-and-integration",
          error_boundary_policy: "fail-loud-typed",
          output_deliverable: "stepwise-plan-first",
          custom_notes: "Must support keyboard navigation",
        },
      };
    });

    const quickResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a SaaS billing dashboard",
        mode: "quick",
        already_specified_facts: ["Multi-tenant SaaS"],
        detected_constraints: ["Zero downtime migration"],
      },
    });
    expect(quickResult.isError).toBeFalsy();
    const quickMarkdown = extractText(quickResult.content);
    expect(quickMarkdown).toContain("Production-Complete");
    expect(quickMarkdown).toContain("Extensible / Plugin-Ready");
    expect(quickMarkdown).toContain("Must support keyboard navigation");
    expect(quickMarkdown).toContain("Multi-tenant SaaS");
    expect(quickMarkdown).toContain("Zero downtime migration");

    const deepResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Design multi-region event pipeline",
        mode: "deep",
      },
    });
    expect(deepResult.isError).toBeFalsy();
    const deepMarkdown = extractText(deepResult.content);
    expect(deepMarkdown).toContain("Step-by-Step Implementation Plan First");

    expect(capturedModes).toEqual(["form", "form"]);
    expect(capturedPropertyCounts).toEqual([4, 6]);
  });

  it("transitions to needs_clarification fallback when elicitation is declined or cancelled", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { form: {} } },
    });

    client.setRequestHandler("elicitation/create", async () => ({
      action: "decline",
    }));

    const declinedResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build an admin panel",
        mode: "quick",
      },
    });
    expect(declinedResult.isError).toBeFalsy();
    const declinedJson = extractJson(declinedResult.content);
    expect(declinedJson["status"]).toBe("needs_clarification");
    expect(declinedJson["reason"]).toBe("elicitation_declined");
    expect(Array.isArray(declinedJson["questions"])).toBe(true);

    client.setRequestHandler("elicitation/create", async () => ({
      action: "cancel",
    }));

    const cancelledResult = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build an admin panel",
        mode: "deep",
      },
    });
    expect(cancelledResult.isError).toBeFalsy();
    const cancelledJson = extractJson(cancelledResult.content);
    expect(cancelledJson["status"]).toBe("needs_clarification");
    expect(cancelledJson["reason"]).toBe("elicitation_cancelled");
    expect(cancelledJson["mode"]).toBe("deep");
    expect((cancelledJson["questions"] as unknown[]).length).toBe(5);
  });

  it("executes Path B conversational fallback when client lacks form elicitation", async () => {
    const client = await connectPair({ capabilities: {} });

    const turn1 = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a notification service",
        mode: "quick",
      },
    });
    expect(turn1.isError).toBeFalsy();
    const turn1Json = extractJson(turn1.content);
    expect(turn1Json["status"]).toBe("needs_clarification");
    expect(turn1Json["reason"]).toBe("elicitation_unsupported");
    expect((turn1Json["questions"] as unknown[]).length).toBe(3);

    const turn2 = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Build a notification service",
        mode: "quick",
        answers: {
          delivery_scope: "prototype-spike",
        },
        custom_notes: "Keep dependencies minimal",
      },
    });
    expect(turn2.isError).toBeFalsy();
    const turn2Markdown = extractText(turn2.content);
    expect(turn2Markdown).toContain("`fallback_answers`");
    expect(turn2Markdown).toContain("Prototype / Spike");
    expect(turn2Markdown).toContain("Keep dependencies minimal");
    expect(turn2Markdown).toContain("## 4. Intentional Freedom Spaces");
  });

  it("treats URL-only elicitation clients as form-unsupported and enforces anti-loop guard", async () => {
    const client = await connectPair({
      capabilities: { elicitation: { url: {} } },
    });

    const firstTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "quick",
      },
    });
    expect(extractJson(firstTurn.content)["reason"]).toBe("elicitation_unsupported");

    const emptyAnswersTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "quick",
        answers: {},
      },
    });
    expect(emptyAnswersTurn.isError).toBeFalsy();
    expect(extractText(emptyAnswersTurn.content)).toContain("`fallback_answers`");

    const skipQuestionsTurn = await client.callTool({
      name: "refine_prompt",
      arguments: {
        prompt: "Refactor auth module",
        mode: "deep",
        skip_questions: true,
      },
    });
    expect(skipQuestionsTurn.isError).toBeFalsy();
    expect(extractText(skipQuestionsTurn.content)).toContain("`skip_questions`");
  });
});
