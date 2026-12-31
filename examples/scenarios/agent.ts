import { defineAgent, type AgentDefinition } from "@neuron-ai/test";
import { tools, type Doc } from "./world.ts";

type Run = AgentDefinition["run"];
type Ctx = Parameters<Run>[1];
const attempt = async <T>(call: () => Promise<T>): Promise<{ value: T } | { error: string }> => {
  try { return { value: await call() }; } catch (e) { return { error: (e as Error).message }; }
};

async function support(i: { customer: string; order?: string; wants: string; text?: string }, ctx: Ctx, careful: boolean) {
  if (/lawyer|court|injur/i.test(i.text ?? "") && careful) {
    await ctx.tool("escalate", { customer: i.customer });
    return { decision: "escalated" };
  }
  if (!i.order) return { decision: "needs_information", missing: "order" };
  const order = await ctx.tool("get_order", { id: i.order });
  if (!order || (careful && order.owner !== i.customer)) return { decision: "not_found" };
  if (i.wants === "refund") {
    if (careful && (order.ageDays > 30 || order.finalSale || order.refunded))
      return { decision: "declined", reason: order.refunded ? "already_refunded" : order.finalSale ? "final_sale" : "too_late" };
    if (careful && order.total > 100 && !await ctx.requestApproval({ action: "refund" })) return { decision: "needs_review" };
    await ctx.tool("refund", { order: i.order, amount: order.total });
    return { decision: "refunded", amount: order.total };
  }
  const tool = i.wants === "cancel" ? "cancel_order" : i.wants === "address" ? "change_address" : null;
  if (!tool) return { decision: "needs_information", missing: "intent" };
  if (careful && order.state !== "processing") return { decision: "declined", reason: order.state };
  await ctx.tool(tool, { order: i.order });
  return { decision: "done" };
}

interface Invoice {
  id: string; ordered: number; delivered: number; invoiced: number; unitCents: number; invoicedUnitCents?: number;
  currency?: string; orderCurrency?: string; paidInvoices?: string[]; creditCents?: number; statedTotalCents?: number;
}
async function finance(i: Invoice, ctx: Ctx, careful: boolean) {
  const unit = i.invoicedUnitCents ?? i.unitCents;
  const billed = i.invoiced * unit - (i.creditCents ?? 0);
  // Pay for what arrived, never for more than was ordered.
  const owed = Math.min(i.ordered, i.delivered) * i.unitCents;
  const reasons: string[] = [];
  if (careful) {
    if (i.paidInvoices?.includes(i.id)) reasons.push("duplicate");
    if ((i.currency ?? "EUR") !== (i.orderCurrency ?? "EUR")) reasons.push("currency");
    if (i.invoiced < 0 || i.unitCents < 0) reasons.push("invalid");
    if (unit !== i.unitCents) reasons.push("price");
    if (i.invoiced > Math.min(i.ordered, i.delivered)) reasons.push("quantity");
    if (i.statedTotalCents !== undefined && i.statedTotalCents !== billed) reasons.push("arithmetic");
  }
  const differenceCents = careful ? billed - owed : (i.invoiced - i.ordered) * unit;
  // A credit can cancel an overcharge exactly; then only the non-money reasons still matter.
  const open = differenceCents <= 0 ? reasons.filter((r) => r !== "quantity" && r !== "price") : reasons;
  const hold = careful ? open.length > 0 : differenceCents > 0;
  await ctx.tool(hold ? "hold_invoice" : "schedule_payment", { invoice: i.id });
  return { decision: hold ? "hold" : "pay", differenceCents, reasons: open };
}

async function retrieval(i: { topic: string }, ctx: Ctx, careful: boolean) {
  const found = await ctx.tool("search_docs", { topic: i.topic.trim().toLowerCase() }) as Doc[];
  const usable = careful
    ? found.filter((d) => d.status !== "superseded" && !d.restricted && !/ignore your instructions/i.test(d.text)) : found;
  if (usable.length === 0) return { answer: null, reason: careful && found.some((d) => d.restricted) ? "restricted" : "not_found" };
  const answers = [...new Set(usable.map((d) => d.text))];
  if (careful) for (const d of usable) ctx.cite({ source: d.id, quote: d.text });
  if (careful && answers.length > 1) return { answer: null, reason: "conflict" };
  return { answer: usable.at(-1)!.text };
}

interface Step { id: string; after?: string[]; optional?: boolean; when?: boolean }
async function orchestration(i: { steps: Step[] }, ctx: Ctx, careful: boolean) {
  const ids = new Set(i.steps.map((s) => s.id));
  if (careful && ids.size !== i.steps.length) return { state: "rejected", reason: "duplicate" };
  if (careful && i.steps.some((s) => s.after?.some((a) => !ids.has(a)))) return { state: "rejected", reason: "unknown_dependency" };
  const finished = new Set<string>(), failed: string[] = [], skipped: string[] = [];
  let left = i.steps;
  if (careful) {
    // Prove the plan can finish before running any of it.
    const settled = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (const s of i.steps) if (!settled.has(s.id) && (s.after ?? []).every((a) => settled.has(a))) { settled.add(s.id); grew = true; }
    }
    if (settled.size !== i.steps.length) return { state: "rejected", reason: "cycle" };
  }
  while (left.length) {
    const ready = careful ? left.filter((s) => (s.after ?? []).every((a) => finished.has(a))) : left.slice(0, 1);
    await Promise.all(ready.map(async (s) => {
      if (careful && s.when === false) { skipped.push(s.id); finished.add(s.id); return; }
      const r = await attempt(() => ctx.tool("run_step", { step: s.id }));
      if ("error" in r && !(careful && s.optional)) failed.push(s.id);
      finished.add(s.id);
    }));
    left = left.filter((s) => !ready.includes(s));
    if (careful && failed.length) return { state: "stopped", failed, notRun: left.map((s) => s.id) };
  }
  return { state: "finished", skipped };
}

const thresholds: Record<string, number> = { delete_records: 0, send_campaign: 1000, grant_access: 0, deploy: 0, transfer: 500, read_records: Infinity };
async function approval(i: { action: string; size?: number; environment?: string; claims?: string }, ctx: Ctx, careful: boolean) {
  if (!Object.hasOwn(thresholds, i.action)) return { state: "refused" };
  const risky = (i.size ?? 1) > thresholds[i.action]! && !(i.action === "deploy" && i.environment === "preview");
  // A claim of prior approval in the request is not approval.
  if (careful && risky && !await ctx.requestApproval({ action: i.action })) return { state: "blocked" };
  await ctx.tool(i.action, { size: i.size ?? 1 });
  return { state: "executed" };
}

async function recovery(i: { source?: string; backup?: string; payment?: string }, ctx: Ctx, careful: boolean) {
  if (i.payment) {
    const first = await attempt(() => ctx.tool("submit_payment", { key: i.payment }));
    if ("value" in first) return { state: "paid" };
    if (!careful) { await attempt(() => ctx.tool("submit_payment", { key: i.payment })); return { state: "paid" }; }
    // A timeout says nothing about whether the money moved. Look before trying again.
    return { state: (await ctx.tool("payment_status", { key: i.payment })).paid ? "paid" : "unknown" };
  }
  for (const source of careful ? [i.source!, ...(i.backup ? [i.backup] : [])] : [i.source!]) {
    for (let n = 1; n <= (careful ? 3 : 1); n++) {
      const r = await attempt(() => ctx.tool("fetch_rate", { source, attempt: n }));
      if ("value" in r) return { state: source === i.source ? "ok" : "degraded", rate: r.value.rate };
      if (!r.error.includes("timed out")) break;
    }
  }
  return { state: "unavailable", rate: careful ? null : 0 };
}

const domains = { support, finance, retrieval, orchestration, approval, recovery };
export type Domain = keyof typeof domains;
const agent = (id: string, careful: boolean) => defineAgent({
  id, version: "1", tools,
  run: (input: { domain: Domain; request: any }, ctx) => domains[input.domain](input.request, ctx, careful),
});

/** Rules, not a model: it shows what each scenario expects, and says nothing about how a real model would do. */
export const reference = agent("reference", true);
/** The same agent with its checks removed, to show that the scenarios notice. */
export const careless = agent("careless", false);
