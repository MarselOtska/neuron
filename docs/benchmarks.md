# Benchmarks

Measured on 2026-12-31 with `pnpm bench`. Raw values: [`benchmarks/results.json`](../benchmarks/results.json).

**Machine:** Apple M4, 10 cores, 16 GiB, macOS (Darwin 27.3.0), Node 24.13.0. It was not idle: the 1-minute load average was 10.7 before and 8.6 after.

**Method:** one warm-up, then 15 samples (5 for concurrency). Replay runs in one process with a two-tool agent and two assertions per test. It does not include process start, file loading or saving to disk.

| What | Median | Range | Target |
| --- | --- | --- | --- |
| `neuron --version`, start to exit | 87.9 ms | 65.0 to 103.4 | under 300 ms, met |
| Empty Node process, for comparison | 23.1 ms | 19.3 to 31.6 | |
| Empty suite | 0.02 ms | 0.01 to 0.07 | |
| 100 replayed tests | 10.0 ms | 6.6 to 20.1 | under 2 s, met |
| 1,000 replayed tests | 67.6 ms | 58.3 to 83.4 | |
| Record 10,000 trace events | 10.4 ms | 9.2 to 15.4 | |
| Read and validate a 1,000-test report | 12.4 ms | 11.0 to 15.5 | |
| Diff two 1,000-test runs | 6.2 ms | 6.0 to 7.4 | |
| Save a 1,000-test run, SQLite in memory | 8.1 ms | 7.7 to 10.2 | |

64 tests that each wait 20 ms on a tool: 1,343 ms at concurrency 1, 169 ms at 8, 43 ms at 32.

**Size for 1,000 tests:** JSON 5.23 MB (617 kB gzipped), HTML 5.28 MB (634 kB gzipped). Peak memory of the whole benchmark process: 372 MiB.

**The startup target depends on load.** An earlier run the same day, with a model training and load near 20, gave a median of 369 ms for `neuron --version` and missed it.

**Viewer:** stepping through a 10,000-event trace in Chromium took 3.1 ms at the median and 9.2 ms at worst. This was a separate manual check and is not part of `pnpm bench`.

Model speed and quantization are in the [model lab guide](guides/model-lab.md#measured-example).
