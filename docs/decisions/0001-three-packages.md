# 1. Three npm packages instead of thirteen

Status: accepted, 31 December 2026

**Context.** The brief listed thirteen packages, among them assertions, replay, diff, reporters and trace viewer.

**Decision.** Ship three: `core` (runtime, trace, replay, diff, storage), `test` (test API and assertions) and `cli` (commands, reports, dashboard, MCP server).

**Why.** The other ten would have had one consumer each, with thirteen versions to keep in step. Each concern still has its own file, so a package can be split off when something outside needs it.

**Cost.** Someone who wants only the diff also installs the runtime.
