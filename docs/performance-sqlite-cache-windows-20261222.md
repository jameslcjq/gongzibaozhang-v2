# Windows synthetic SQLite cache matrix (phase 6)

240,000 synthetic rows, 62,627,840 bytes. Each config has an independent database copy and connection. Cold means first read for that connection, not OS cache eviction. Warm is median of five mixed queries; write is median of five 5,000-row transactions. All twelve read and write checksums match, rollback and reopen integrity checks pass.

| Cache MiB | mmap MiB | first read ms | warm median ms | write median ms | process RSS MiB |
|---:|---:|---:|---:|---:|---:|
| 8 | 0 | 108.1 | 110.4 | 1559.2 | 52.2 |
| 8 | 128 | 73.6 | 64.5 | 1364.5 | 103.3 |
| 8 | 256 | 80.7 | 62.6 | 1173.6 | 103.4 |
| 16 | 0 | 112.4 | 105.6 | 1450.6 | 61.4 |
| 16 | 128 | 84.1 | 64.6 | 1485.9 | 103.3 |
| 16 | 256 | 85.6 | 62.8 | 1188.4 | 106.1 |
| 32 | 0 | 116.1 | 101.9 | 1355.8 | 79.2 |
| 32 | 128 | 83.2 | 63.4 | 1062.0 | 103.4 |
| 32 | 256 | 88.5 | 63.8 | 1177.0 | 103.4 |
| 64 | 0 | 118.9 | 57.3 | 1384.7 | 112.2 |
| 64 | 128 | 115.5 | 66.8 | 1144.6 | 103.4 |
| 64 | 256 | 82.8 | 60.3 | 1186.7 | 106.1 |

Decision: keep mmap off. The [SQLite manual](https://sqlite.org/mmap.html) documents Windows truncation and mapped I/O failure tradeoffs. 64 MiB without mmap is the fastest warm-read configuration in this run (57.3 ms vs 110.4 ms, ~48% reduction), with a first-read increase (118.9 vs 108.1 ms) and RSS increase (~60 MiB). The first independent read-only matrix also showed 66.0 vs 106.8 ms (~38% reduction). Use 64 MiB only for database files >=48 MiB and systems with >=8 GiB RAM; retain legacy 8000 KiB otherwise, no fixed memory-mapping. This is a bounded per-connection cap, not a claim about whole-app RAM or real page latency.

No production data was read or changed. Do not claim all ordinary page targets are measured from this synthetic workload.
