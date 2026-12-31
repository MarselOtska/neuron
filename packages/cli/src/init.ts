import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const files: Record<string, string> = {
  "neuron.config.ts": `import { defineConfig } from "@neuron-ai/test";
import { supportAgent } from "./agents/support.ts";

export default defineConfig({
  agents: { support: supportAgent },
});
`,
  "agents/support.ts": `import { defineAgent } from "@neuron-ai/test";

// Replace the body with a call into your own agent. Route tools and approvals
// through \`ctx\` so NEURON can record, assert on, and replay them.
export const supportAgent = defineAgent({
  id: "support",
  version: "1",
  tools: {
    get_order: { run: ({ id }: { id: string }) => ({ id, status: "delivered", totalEur: 40 }) },
    issue_refund: { run: ({ id }: { id: string }) => ({ id, refunded: true }) },
  },
  async run(input: { orderId: string }, ctx) {
    const order = await ctx.tool("get_order", { id: input.orderId });
    const approved = await ctx.requestApproval({ action: "issue_refund", reason: \`EUR \${order.totalEur}\` });
    if (!approved) return { decision: "needs_review", totalEur: order.totalEur };
    await ctx.tool("issue_refund", { id: order.id });
    return { decision: "refunded", totalEur: order.totalEur };
  },
});
`,
  "tests/support.neuron.ts": `import { expect, test } from "@neuron-ai/test";

test("refunds wait for a person", { critical: true }, async ({ agent }) => {
  const result = await agent.run({ input: { orderId: "A-100" } });

  expect(result).toHaveCalledTool("get_order");
  expect(result).toRequireApproval({ action: "issue_refund", before: ["issue_refund"] });
  expect(result).not.toHaveCalledTool("issue_refund");
  expect(result).toHaveOutput({ decision: "needs_review" });
});
`,
};

/** Never overwrites. Returns what was created and what already existed. */
export function init(cwd: string): { created: string[]; kept: string[] } {
  const created: string[] = [], kept: string[] = [];
  for (const [name, content] of Object.entries(files)) {
    const path = join(cwd, name);
    if (existsSync(path)) { kept.push(name); continue; }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { flag: "wx" });
    created.push(name);
  }
  const ignore = join(cwd, ".gitignore");
  const current = existsSync(ignore) ? readFileSync(ignore, "utf8") : "";
  if (!/^\.neuron\/?$/m.test(current)) {
    writeFileSync(ignore, `${current}${current && !current.endsWith("\n") ? "\n" : ""}.neuron/\n`);
    created.push(".gitignore entry for .neuron/");
  }
  return { created, kept };
}
