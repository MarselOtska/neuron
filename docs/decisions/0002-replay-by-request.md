# 2. Replay matches requests, not positions

Status: accepted, 31 December 2026

**Context.** Agents call tools in parallel, so the order of calls changes between runs.

**Decision.** A recording is found by kind, name and a hash of its redacted arguments. Each recording is used once. A miss is fatal and cannot be caught by agent code.

**Why.** Matching by position breaks on harmless reordering. Falling back to the real tool could cause a side effect.

**Cost.** Any change to a prompt or an argument needs a new live recording. Arguments that contain a time or a random value never match, so pass those in as input or use `ctx.random()`. Two requests that differ only in a redacted field share a key.
