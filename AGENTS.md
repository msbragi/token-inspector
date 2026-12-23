# AGENTS.md — Token Inspector (DwarfStar-style)

Concise rules for coding agents working in this repository.

## 1. Execution Discipline (IMPORTANT)
- **Strict scope:** Read **only** the files explicitly named in the task (plus at most one reference file if needed). Do **not** scan, grep, or re-read the whole codebase.
- **No full-doc rereads:** When asked to execute a specific Phase from a plan (e.g. `docs/plan.md`), read **only** that Phase and its referenced section — not the entire document.
- **Iterative targeted verification:** After creating/editing the requested files, run **only** the targeted verification command(s) for the current step (e.g. unit test for the changed module, typecheck, or syntax check). Do **not** stop on the first error: fix and re-run until the verification exits with `0` (max 3 attempts on the same error; never weaken or skip tests to force a pass). Do **not** run full slow regression suites unless explicitly asked.
- **Pre-exit self-review & `git status` check:** Before finishing, do a brief self-review of your changes and run `git status --short` to confirm **zero out-of-scope or legacy files** were modified.
- **Compact report & STOP:** As soon as verification exits `0` (or after 3 failed attempts on the same error), output **only** this compact report and **STOP** immediately:
  ```text
  RESULT: OK | BLOCKED
  FILES: <comma-separated list of created/modified files>
  VERIFY: <command> -> exit <code> (<brief pass/fail count>)
  NOTES: <optional 1-2 lines: edge cases, assumptions, or blocker details; "none" if clean>
  ```

## 2. Project Contract (Customize per repo)
- **Language / Runtime:** Backend/Proxy: Go 1.24 stdlib (`cmd/token-inspector`, `internal/server`, `web/embed.go`). Frontend: HTML5 + CSS3 + Vanilla JS ES Modules (`web/static/`), tested with Node 18.19+ (`node --test`).
- **Architecture & Conventions:**
  - Keep functions small and pure where possible (especially sampling math in `web/static/js/sampling.js`); follow existing folder structure (`cmd/`, `internal/`, `web/static/`, `tests/`, `docs/`).
  - Zero external runtime dependencies.
  - Never hardcode secrets, API keys, local machine paths, or environment-specific URLs.
  - Handle edge cases explicitly (empty inputs, `null` JSON fields, missing `logprobs`, network/abort errors, non-zero exit codes).
- **Verification commands:**
  - Backend: `go vet ./... && go test -v ./...`
  - Build binary: `go build -o bin/token-inspector ./cmd/token-inspector`
  - Frontend syntax & unit tests: `node --check web/static/js/<file>.js && node --test tests/*.test.mjs`
