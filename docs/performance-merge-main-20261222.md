# 2026-12-22 phase 6: reconcile archive development with performance branch

Parents: performance 8b8b3ad9e573918d003106e9c6f1952fb50c11f6 and main cd50d375e4a1b32c2f2694c2137a7f7bc49ce696. This is an isolated test branch, not a production release.

- OCR Python worker: retain JSONL persistent protocol and legacy binary stream compatibility; recovered the independently verified exact worker blob 09697dc691298cd797df2d307ab5fa6d14571e22. Host uses only the manifest-gated persistent protocol, with one-shot fallback for an older executable; preserve main's name normalization and orientation logic.
- Archive matching: reuse teacher and by-name indexes per query, and retain the main branch business-year metadata, row filters, page-type filters and person-record grouping.
- Date index: invalidate on connection total_changes and external data_version, rather than max(rowid), so same-row edits and external updates cannot serve stale metadata.
- Archive UI: retain main's 60-row paging and year/type filtering; keep local-first loading, scoped request invalidation, background status checks, bounded preview and explicit image loading. A working batch updates counts and preserves auto-upload; full roster refresh runs when the queue becomes idle. Scope checks protect late requests.
- Windows regression: normalize test-only line ending comparisons/slicing, preserving actual behavioral assertions. Native SQLite requires Electron ABI 146 rather than host ABI 137; rebuilt only the disposable clone.

The initial cloud merge was validated (1,732 tests passed, 5 cloud printing failures, one OCR runtime skip), but the cloud workspace was reset before push. This reconstruction was performed on ZBook from both unchanged parents, preserving the exact recovered worker. The Windows rerun is authoritative for this reconstructed tree; do not infer release readiness from earlier cloud results.

Windows rerun: host 1617/1617 tests passed, Electron 120 passed and 1 actual OCR test skipped before bundle construction; typecheck, standard build and all 26 generated script syntax checks passed. Earlier restricted-run environment failures were resolved by the isolated Electron rebuild and process-scoped Git safe-directory, without disabling any tests. OCR binary parity and installer verification are separate remaining gates.
