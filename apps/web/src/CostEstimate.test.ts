import { describe, expect, it } from "vitest";
import type { Estimate } from "./api.ts";
import { costText, modelsText } from "./CostEstimate.tsx";

const est = (costUsd: [number, number] | null, unpriced: string[] = []): Estimate => ({
  tokens: [11_000, 65_000],
  costUsd,
  unpriced,
  calibrated: false,
  models: { tutor: "anthropic/claude-haiku-5-5" },
});

describe("estimate text", () => {
  it("shows the cost when there is one, with tokens and the model on hover", () => {
    const e = est([0.04, 0.22]);
    expect(costText(e, "a session")).toBe("≈ $0.04–0.22 a session");
    expect(modelsText(e)).toBe("~11k–65k tokens with anthropic/claude-haiku-5-5");
  });

  it("shows tokens only for models on this computer or without a price", () => {
    const local = { ...est([0, 0]), models: { tutor: "ollama/qwen3-vl:8b" } };
    expect(costText(local)).toBe("~11k–65k tokens");
    expect(modelsText(local)).toBe("With ollama/qwen3-vl:8b");
    expect(costText(est(null, ["custom/model"]))).toBe("~11k–65k tokens (no price for custom/model)");
  });
});
