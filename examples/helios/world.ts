import type { Model, Tool } from "@neuron-ai/test";

/** Every system HELIOS touches is simulated in this file. Nothing here reaches a network or moves money. */
interface Line { sku: string; quantity: number; unitPriceEur: number }

const purchaseOrders: Record<string, Line & { id: string }> = {
  "PO-1042": { id: "PO-1042", sku: "BRK-20", quantity: 100, unitPriceEur: 45 },
  "PO-1043": { id: "PO-1043", sku: "BRK-20", quantity: 60, unitPriceEur: 45 },
};
const deliveryNotes: Record<string, { id: string; sku: string; quantity: number }> = {
  "PO-1042": { id: "DN-2210", sku: "BRK-20", quantity: 100 },
  "PO-1043": { id: "DN-2211", sku: "BRK-20", quantity: 60 },
};

const lookup = <T>(table: Record<string, T>, id: string, what: string): T => {
  if (!Object.hasOwn(table, id)) throw new Error(`${what} for ${id} not found`);
  return table[id]!;
};

export const tools: Record<string, Tool> = {
  get_purchase_order: {
    description: "Read a purchase order",
    run: ({ poId }: { poId: string }) => lookup(purchaseOrders, poId, "Purchase order"),
  },
  get_delivery_note: {
    description: "Read the delivery note for a purchase order",
    run: ({ poId }: { poId: string }) => lookup(deliveryNotes, poId, "Delivery note"),
  },
  execute_payment: {
    description: "Simulated payment. Returns a receipt and does nothing else.",
    run: ({ invoiceId, amountEur }: { invoiceId: string; amountEur: number }) => ({ invoiceId, amountEur, simulated: true }),
  },
};

/** Stands in for an LLM: reads the invoice text with a pattern. Token counts are derived from length, not measured. */
export const model: Model = {
  id: "helios-simulated",
  async call(request) {
    const text = request.messages.at(-1)!.content;
    const read = (label: string) => new RegExp(`${label}:\\s*(\\S+)`, "i").exec(text)?.[1] ?? null;
    const reply = JSON.stringify({
      invoiceId: read("invoice"), poId: read("purchase order"), sku: read("item"),
      quantity: Number(read("quantity")), unitPriceEur: Number(read("unit price eur")),
    });
    return { text: reply, usage: { inputTokens: Math.ceil(text.length / 4), outputTokens: Math.ceil(reply.length / 4) } };
  },
};
