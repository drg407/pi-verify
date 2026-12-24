# VERIFIED — pi-verify

Run 2026-12-24. Commands were run from
`/Users/david.guevara/Developer/pi/pi-verify` unless noted. No git init
or commit was done — files are left uncommitted for parent review.
`npm install --ignore-scripts` was run only to provide the `typescript`
7.1.2 `tsc` bin and the `@earendil-works/pi-coding-agent` types.
Sibling packages and `PLAN.md` were not modified.

API ground truth was verified against
`pi-no-poll/node_modules/@earendil-works/pi-coding-agent/dist/`
(version 1.10.0): `ExtensionAPI.appendEntry<T>(customType, data?): void`
writes a `type: "custom"` entry; `ReadonlySessionManager` includes
`getBranch(fromId?): SessionEntry[]` (active branch, in order);
`ExtensionCommandContext extends ExtensionContext` and its command
handler is `(args: string, ctx) => Promise<void>`; `ExtensionUIContext`
offers `notify(message, type?)` plus dialog/custom methods.

## 1. RED first — tests written before `src/core.ts` existed

```
$ timeout 60 npm test
Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  'file:///Users/david.guevara/Developer/pi/pi-verify/src/core.ts'
exit=1
```

`src/core.ts` was then implemented; the suite went green (see §3).
One subsequent failure was a test bug, not green-by-fiat: the
"unterminated quote" case actually contained two valid quoted tokens;
fixed to a truly unterminated quote.

## 2. Install (local dev deps only)

```
$ timeout 120 npm install --ignore-scripts
... (audit summary elided)
$ node_modules/.bin/tsc --version
Version 7.1.2
```

## 3. Unit tests

```
$ npm test
ℹ tests 44
ℹ suites 9
ℹ pass 44
ℹ fail 0
```

Covers: `validateRecord` (non-records, empty/wrong-typed required
fields, exit codes 0/1/2/-15 accepted, `"0"`/1.5/NaN/Infinity rejected,
unverified non-array/non-string rejected, no aliasing, hostile input);
`recordsFromBranch` (non-array → [], branch order, other customTypes
and non-custom entries ignored, corrupt entries skipped but neighbours
kept); `nextId` (v1, max-suffix+1, count+1 fallback); `parseRecordArgs`
(quoted/bare, zero/negative exits, non-numeric/non-integer rejected,
missing evidence, empty quoted fields, `|` and `\"` inside quotes,
unterminated quote); `createRecord` (id/timestamp, no aliasing);
`findRecord` (`v2` and `2`); `summarizeRecords`; `formatList` /
`formatRecord` (claim/command/exit/evidence/unverified, `(none)`,
CR/LF sanitization); `handleVerifyArgs` (record appends without
mutating input, bad exit → `Error:` + same reference, list/show no-ops,
missing id, unknown subcommand).

## 4. Typecheck

```
$ ./node_modules/.bin/tsc --noEmit
(no output)
tsc_exit=0
```

## 5. `pi-bolt -e` load smoke (scratch cwd `/tmp/pi-verify-smoke`)

```
$ timeout 45 pi-bolt -e /Users/david.guevara/Developer/pi/pi-verify/src/index.ts -p "/verify list" --no-session --offline
list_exit=0
$ timeout 45 pi-bolt -e .../src/index.ts -p "/verify record \"core tests pass\" \"npm test\" 0 test/core.test.ts \"live TUI smoke\"" --no-session --offline
record_exit=0
$ timeout 45 pi-bolt -e .../src/index.ts -p "say only PONG" --no-session --offline
PONG
pong_exit=0
```

No output from the `/verify` runs is expected in print mode: `hasUI`
is false, so `notify` is a no-op; `record` still calls `appendEntry`
(best-effort). The `PONG` run confirms the extension loads without
breaking a turn.

## 6. Mutation check

Deliberately replaced the exit-code integer guard
`/^-?\d+$/` with `/^.*$/` in `parseRecordArgs`:

```
ℹ tests 44
ℹ pass 42
ℹ fail 2
✖ rejects non-numeric and non-integer exit codes
✖ record with a bad exit code is an error and changes nothing
```

Restored the guard; re-ran: `ℹ pass 44 / ℹ fail 0`, `tsc_exit=0`.

Invariant check: `grep -nE "setFooter|session_before_compact|
sendMessage|registerTool|forceSystemPrompt|systemPrompt" src/index.ts
src/core.ts` matched only the header comment in `src/index.ts`
documenting their absence. No `session_before_compact` handler, no
`setFooter`, no tools, no `sendMessage`.

## Not yet verified

- Live TUI `/verify record` / `list` / `show` notify display — print-mode
  smoke only. No interactive session was exercised.
- Cross-process persistence: the smoke used `--no-session` (ephemeral),
  so a `record` followed by a `list` in a fresh process was not proven.
  Branch rebuild (`recordsFromBranch`) is unit-tested and `appendEntry`
  is the sibling-proven persistence path, but a real session-file
  round-trip remains open.
- Records surviving a forced `/compact` and `/reload` in a real session
  (PLAN Phase 2 acceptance) — not exercised interactively; the rebuild
  path is unit-tested only.
- No `index.ts` unit tests (handler needs a pi runtime mock); the adapter
  is covered by typecheck plus the load smoke above.

## Live TUI smoke (2026-12-24, post-push)

Installed copy (HEAD `11a5c34`, pushed to `drg407/pi-verify`), tmux TUI
in `.scratch/verify-smoke-20261224`, `--no-extensions -e` installed
`src/index.ts`. Project `.pi/settings.json` compaction:
`thresholdPercent: 1, reserveTokens: 1000, keepRecentTokens: 1`
(raised to 100 before the manual-compact step).

- `/verify record "smoke claim: tests pass" "npm test" 0 evidence.txt
  "live TUI smoke pending"` → `Recorded v1 (exit 0)`.
- Three turns auto-compacted (threshold 1%); after `/reload`,
  `/verify list` → `1 record(s) (1 passed, 0 failed, 1 with
  unverified)`, `v1 exit=0 … unverified=2`.
- Manual `/compact` (after raising threshold) succeeded; `/verify
  list` afterwards still showed `v1`.
- Independent check: session JSONL holds exactly 1 `pi-verify`
  custom entry (`id: v1`, exitCode 0) and 4 compaction entries.
  (The `unverified` list also captured a stray literal `Enter` from
  the driving harness's first keystroke — record otherwise intact.)
