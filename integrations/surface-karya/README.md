# GhostSearch + Surface Karya Integration

Together, `ghostsearch` and `surface-karya` index and search agent UI artifacts locally, verify matched hits through `surface_karya.cli`, and repair mechanical payload defects before escalation (`5/12` unverified GhostSearch baseline -> `12/12` verified/repaired/escalated).

```bash
npm run build && SURFACE_KARYA_REPO_PATH=/path/to/surface-karya node integrations/surface-karya/example.mjs
```

**Limits:** Invokes `python3 -m surface_karya.cli` as a synchronous child process over temporary JSON payloads; live interactive UI streaming and distributed multi-node caching remain out of scope.
