# 3. Missing data is inconclusive

Status: accepted, 31 December 2026

**Context.** A provider may not report usage, a price may be unknown, and a remote agent hides its tools.

**Decision.** Checks have three results: passed, failed, inconclusive. An inconclusive check does not pass the gate unless `gates.allowInconclusive` is set.

**Why.** Treating unknown cost as zero would let every budget check pass.

**Cost.** Users must supply prices, or declare what their agent cannot report, before some checks are useful.
