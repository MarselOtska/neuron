import { defineConfig } from "@neuron-ai/test";
import { careless, reference } from "./agent.ts";

export default defineConfig({ agents: { reference, careless }, defaultAgent: "reference", approvals: "deny" });
