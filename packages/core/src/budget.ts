export interface Budget {
  maxCostUsd?: number;
  maxTokens?: number;
  maxSteps?: number;
  maxToolCalls?: number;
}

export interface Price {
  model: string;
  /** ISO date from which this price applies. */
  effectiveFrom: string;
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

export class BudgetExceededError extends Error { override name = "BudgetExceededError"; }

/** Latest price effective on `at`, or undefined. Unknown pricing is never treated as free. */
export function priceFor(prices: readonly Price[], model: string, at: Date = new Date()): Price | undefined {
  return prices
    .filter((p) => p.model === model && new Date(p.effectiveFrom) <= at)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
}

export const costOf = (price: Price, inputTokens: number, outputTokens: number): number =>
  (inputTokens * price.inputPerMillionUsd + outputTokens * price.outputPerMillionUsd) / 1e6;

/**
 * Tracks settled spend plus outstanding reservations, so concurrent requests cannot
 * each see the same remaining budget. Ledgers chain: a test ledger also charges its run ledger.
 */
export class BudgetLedger {
  costUsd = 0;
  tokens = 0;
  steps = 0;
  toolCalls = 0;
  /** Set once any settled request lacked cost or token data. */
  costUnknown = false;
  tokensUnknown = false;
  #reservedCost = 0;
  #reservedTokens = 0;
  readonly limits: Budget;
  readonly parent: BudgetLedger | undefined;

  constructor(limits: Budget = {}, parent?: BudgetLedger) {
    this.limits = limits;
    this.parent = parent;
  }

  /** Throws before the request is issued when it could exceed any limit in the chain. */
  reserve(estimate: { costUsd?: number | undefined; tokens?: number | undefined } = {}): Reservation {
    const chain: BudgetLedger[] = [];
    for (let l: BudgetLedger | undefined = this; l; l = l.parent) chain.push(l);
    for (const ledger of chain) ledger.#check(estimate);
    const cost = estimate.costUsd ?? 0;
    const tokens = estimate.tokens ?? 0;
    for (const l of chain) { l.steps++; l.#reservedCost += cost; l.#reservedTokens += tokens; }
    let open = true;
    return {
      settle: (actual) => {
        if (!open) return;
        open = false;
        for (const l of chain) {
          l.#reservedCost -= cost;
          l.#reservedTokens -= tokens;
          if (actual.costUsd == null) l.costUnknown = true; else l.costUsd += actual.costUsd;
          if (actual.tokens == null) l.tokensUnknown = true; else l.tokens += actual.tokens;
        }
      },
    };
  }

  countToolCall(): void {
    for (let l: BudgetLedger | undefined = this; l; l = l.parent)
      if (l.limits.maxToolCalls !== undefined && l.toolCalls + 1 > l.limits.maxToolCalls)
        throw new BudgetExceededError(`Tool call limit of ${l.limits.maxToolCalls} reached.`);
    for (let l: BudgetLedger | undefined = this; l; l = l.parent) l.toolCalls++;
  }

  #check(estimate: { costUsd?: number | undefined; tokens?: number | undefined }): void {
    const { maxCostUsd, maxTokens, maxSteps } = this.limits;
    if (maxSteps !== undefined && this.steps + 1 > maxSteps)
      throw new BudgetExceededError(`Step limit of ${maxSteps} reached.`);
    if (maxCostUsd !== undefined) {
      if (this.costUnknown || estimate.costUsd === undefined)
        throw new BudgetExceededError(
          "A cost limit is set but the cost of a model request is unknown. Add a price for the model or remove the limit.");
      const projected = this.costUsd + this.#reservedCost + estimate.costUsd;
      if (projected > maxCostUsd)
        throw new BudgetExceededError(`Projected cost $${projected.toFixed(6)} exceeds the $${maxCostUsd} limit.`);
    }
    if (maxTokens !== undefined) {
      const projected = this.tokens + this.#reservedTokens + (estimate.tokens ?? 0);
      if (projected > maxTokens)
        throw new BudgetExceededError(`Projected ${projected} tokens exceeds the ${maxTokens} limit.`);
    }
  }
}
export interface Reservation {
  settle(actual: { costUsd: number | null; tokens: number | null }): void;
}
