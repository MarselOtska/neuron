# 4. A static viewer instead of a Next.js dashboard

Status: accepted, 31 December 2026

**Context.** The brief suggested a Next.js dashboard. The report also has to open from a CI artifact with no server.

**Decision.** One self-contained HTML viewer in plain JavaScript. `neuron ui` serves the same file from a small read-only local server.

**Why.** One viewer covers both uses, adds no dependencies to the CLI, and has no build to attack.

**Cost.** No accounts, sharing or multi-user features. A hosted product would need a separate application.
