---
type: is
id: is-01m8hmvv2m7fedqtpvvreeajx0
title: Scan collections through a bounded reader interface
kind: feature
status: closed
priority: 1
version: 7
spec_path: docs/softschema-collection-design.md
refs:
  - kind: pr
    url: https://github.com/jlevy/softschema/pull/81
    at: 2026-11-28T18:16:17.230Z
delegate: codex@spud10.local
labels: []
dependencies: []
hold: null
hold_until: null
created_at: 2026-11-28T17:57:19.058Z
updated_at: 2026-11-30T20:07:05.146Z
started_at: 2026-11-28T17:57:52.131Z
closed_at: 2026-11-30T20:07:05.145Z
close_reason: "SoftSchema #81 merged and the bounded reader shipped as 0.11.0. Verified the published Python and TypeScript CLIs."
resolution: null
duplicate_of: null
---
Add matching Python and TypeScript public reader-backed collection scans for caller-owned immutable content sources. Preserve filesystem scan behavior, bounded reads, opaque revisions, refresh membership semantics, and incomplete-discovery binding. No Git or provider implementation belongs in SoftSchema. This is the upstream prerequisite for Metabrowser mb-c0j0.

## Notes

Reopened: Implementation is locally committed and reviewed; keep this issue in progress until published PR CI and review gates complete.
