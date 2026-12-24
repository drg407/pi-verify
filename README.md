# pi-verify

Verification evidence recording for the [pi coding agent](https://pi.dev).

It records, per check, the **claim** made, the **command** that was run,
the **actual exit code**, the **evidence path** backing the claim, and
what **remains unverified** — so a later reader can see what was checked,
how, and what still isn't proven, instead of trusting a bare "tests pass".

## How it works

- **Persistence:** each record is appended with
  `pi.appendEntry("pi-verify", record)`. Records are rebuilt from
  `ctx.sessionManager.getBranch()` on `session_start` and `session_tree`
  (and freshly on each `/verify` invocation) by scanning for
  `type === "custom"` / `customType === "pi-verify"` entries, in branch
  order. Corrupt entries are skipped, never fatal. Append-only: unlike
  `pi-task-state` there is no last-wins snapshot.
- **IDs and timestamps:** ids are `v1`, `v2`, … — one past the highest
  id already on the branch — and each record is stamped with an ISO
  timestamp.
- **Exit codes:** recorded as-is. `0` means the check passed; any other
  integer means it failed (negative values, e.g. `-15`, are preserved —
  they typically mean the process was killed by a signal). Non-numeric
  or non-integer exits are rejected.
- **Display:** `ctx.ui.notify` only, guarded by `hasUI` (mutations
  persist with no UI too). No footer replacement, no tools, no
  `session_before_compact` override — a custom compaction summary would
  replace Pi's and lose its file tracking.

## Usage

```
/verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...]
/verify list
/verify show <id>
```

Example:

```
/verify record "core tests pass" "npm test" 0 test/core.test.ts "live TUI smoke"
```

- `record` quotes the claim and command (multi-word values); exit code
  is an integer; the evidence path points at the artifact backing the
  claim (log file, test output, screenshot, …). Remaining tokens are
  unverified items — quote them if they contain spaces.
- `list` shows every record on the current branch: id, exit code,
  claim, command, evidence, and unverified count, with a summary
  header.
- `show <id>` shows one record in full, including its unverified list.
  Accepts `v2` or `2`.

**Guideline — reproduce first.** When a bug is claimed fixed, prefer
recording the failing check before the fix (non-zero exit) and the
passing check after it, rather than a single "fixed" claim. This is a
guideline for using the command, not a forced ritual: `record` accepts
any exit code.

## Development

```bash
npm install
npm test          # node --experimental-strip-types test/core.test.ts
npm run typecheck # tsc --noEmit
```

Try it without installing:

```bash
pi-bolt -e ./src/index.ts -p "/verify list" --no-session --offline
```

`src/core.ts` is pure (no pi imports, defensive `unknown` inputs) and is
unit-tested in `test/core.test.ts`; `src/index.ts` is a thin adapter
(branch rebuild, `appendEntry` persistence, `/verify`).

## License

MIT — see [LICENSE](./LICENSE).
