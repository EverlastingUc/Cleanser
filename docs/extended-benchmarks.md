# Extended benchmarks

Run `npm run benchmark:extended` for local scan, analysis, composite pipeline
and incremental comparison measurements on generated projects. The default
workload can take time. For a smaller run, set `CLEANSER_BENCH_FILES`,
`CLEANSER_BENCH_RUNS` and `CLEANSER_BENCH_LINES` to positive integers.
Use `node bench/run.js --json report.json` to save a report.

The runner creates and removes temporary projects. Results depend on the host
and should be compared on the same machine. RSS sampling can miss brief peaks.
The benchmark does not enable a persistent analysis cache.

## Cached incremental and workspace scale

Run `node bench/scale.js` for 25-file and 250-file deterministic fixtures
(graph cold, graph cached, changed-file analysis) and three 25-file npm
workspaces analyzed using their local configurations. This intentionally
enables the reference cache for the graph/changed-analysis stages. It samples
RSS at 10 ms intervals and cleans temporary projects. Measurements are local
observations, not performance guarantees.
