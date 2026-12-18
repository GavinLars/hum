# PR Template & Merge Danger Assessment

## Summary
- **Ticket / Spec**: Link to `docs/tickets/...` or `docs/specs/...`
- **What changed**: Concise summary of behavior added or modified.

## Visual / Execution-Based Evidence
> Never merge on vibes. Include proof that the code actually runs and satisfies the spec.
- [ ] `pnpm check` passes (typecheck + Biome + Vitest)
- [ ] Screenshot / recording / API trace / curl output attached or pasted below:

```
<paste test output, trace, or link screenshot>
```

## Two-Axis (+ Security) Review Checklist
- [ ] **Spec Review**: Diff matches ticket scope (no missing requirements, no unrequested creep).
- [ ] **Standards Review**: Obeys `coding-standards.md`, `docs/glossary.md`, and deep-module boundaries.
- [ ] **Security Review**: Checked path containment, parameterized SQL, safe FFmpeg argv, and auth (if applicable).

## Merge Danger Assessment
- **Door Type**: `[ ] Two-way door (easy to revert)` / `[ ] One-way door (schema migration, data loss risk, file mutation)`
- **Blast Radius**: `[ ] Small (isolated module/UI)` / `[ ] Medium (API or shared domain)` / `[ ] Large (DB schema, auth, playback engine)`
- **Review Depth**:
  - Two-way + Small → Light human review / automated checks sufficient.
  - One-way or Large → Deep human review; actively try to break edge cases.

## Retro Candidate?
- Did any review comment or bug reveal a missing lint rule, type invariant, or standard? If yes, note it for `retro`.
