import { defineConfig } from "@neuron-ai/test";
import { v1, v2, v3 } from "./agent.ts";

export default defineConfig({
  agents: { v1, v2, v3 },
  defaultAgent: "v1",
  approvals: "deny",
  budgets: { perTest: { maxCostUsd: 0.01, maxSteps: 3 }, perRun: { maxCostUsd: 0.1 } },
  // Invented numbers for a simulated model. They exist to exercise cost gates and match no real price list.
  prices: [{ model: "helios-simulated", effectiveFrom: "2026-01-01", inputPerMillionUsd: 1, outputPerMillionUsd: 2 }],
});
