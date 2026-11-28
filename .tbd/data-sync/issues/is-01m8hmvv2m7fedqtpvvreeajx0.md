---
type: is
id: is-01m8hmvv2m7fedqtpvvreeajx0
title: Scan collections through a bounded reader interface
kind: feature
status: closed
priority: 1
version: 3
spec_path: docs/softschema-collection-design.md
delegate: codex@spud10.local
labels: []
dependencies: []
hold: null
hold_until: null
created_at: 2026-11-28T17:57:19.058Z
updated_at: 2026-11-28T18:15:05.664Z
started_at: 2026-11-28T17:57:52.131Z
closed_at: 2026-11-28T18:15:05.663Z
close_reason: "Implemented and locally committed as eedf84c3f5ba5ddc2809adf94bd5047a529985af on codex/collection-reader. Matching Python and TypeScript synchronous reader APIs share the filesystem engine; contract documents bounded listings and bytes, opaque revision identity, incomplete binding, and host-owned cancellation. Independent review fixes for multi-leading-dot suffix parity and bounded listing diagnostics covered in both runtimes. Validation: 643 fast Python tests passed (1 skipped, 21 slow deselected), 99 focused pure-YAML tests passed, 18 TypeScript collection tests passed, tsc/Biome/BasedPyright/Ruff/docs formatting/codespell passed; all configured pre-commit hooks passed. No lock changes, build, push, PR, tag, or publish. Full release matrix and installed-package checks remain release gates."
resolution: null
duplicate_of: null
---
Add matching Python and TypeScript public reader-backed collection scans for caller-owned immutable content sources. Preserve filesystem scan behavior, bounded reads, opaque revisions, refresh membership semantics, and incomplete-discovery binding. No Git or provider implementation belongs in SoftSchema. This is the upstream prerequisite for Metabrowser mb-c0j0.
