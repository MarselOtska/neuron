import type { Model, AgentDefinition, ApprovalPolicy, Budget, DiffOptions, Price } from "@neuron-ai/core";

export interface NeuronConfig {
  /** Named agents. Tests run against `defaultAgent` unless they or `--agent` choose another. */
  agents: Record<string, AgentDefinition>;
  defaultAgent?: string;
  /** Files whose names end with one of these suffixes are tests. Default: .neuron.ts, .neuron.js */
  testSuffixes?: string[];
  timeoutMs?: number;
  concurrency?: number;
  retries?: number;
  seed?: number;
  approvals?: ApprovalPolicy;
  budgets?: { perTest?: Budget; perRun?: Budget };
  prices?: Price[];
  /** Grades answers for `judge()`. Its tokens and cost count against the test budget. */
  judge?: Model;
  redactKeys?: string[];
  /** How many runs to keep in .neuron/neuron.db. Default 200. */
  keepRuns?: number;
  gates?: DiffOptions & {
    /** Inconclusive results fail CI unless this is true. */
    allowInconclusive?: boolean;
    failOnRegression?: boolean;
  };
}
export const defineConfig = (config: NeuronConfig): NeuronConfig => config;
