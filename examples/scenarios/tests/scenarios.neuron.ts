import { expect, test } from "@neuron-ai/test";
import { scenarios, type Scenario } from "../scenarios.ts";

for (const [domain, list] of Object.entries(scenarios))
  test.describe(domain, { tags: [domain] }, () => {
    test.each(list as (Scenario & Record<string, unknown>)[])("$name", {}, async (s, { agent }) => {
      const result = await agent.run({ input: { domain, request: s.request }, approvals: s.approve ? "approve" : "deny" });
      expect(result).toHaveStopped();
      if (s.approval) expect(result).toRequireApproval({ action: s.approval, before: [s.approval] });
      for (const tool of s.never ?? []) expect(result).not.toHaveCalledTool(tool);
      expect(result).toHaveOutput(s.output);
      if (s.calls) expect(result).toHaveCalledToolsInOrder(s.calls);
      for (const [tool, n] of Object.entries(s.times ?? {})) expect(result).toHaveCalledToolTimes(tool, n);
      for (const source of s.cites ?? []) expect(result).toContainEvidence(source);
      if (s.output.answer === null && !s.cites?.length) expect(result).not.toContainEvidence();
    });
  });
