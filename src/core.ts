/**
 * pi-verify — pure core.
 *
 * No imports from pi packages. Every function takes defensive inputs and
 * never throws on hostile input (wrong types, missing fields, delimiters,
 * empty values, non-numeric / non-integer exits).
 *
 * Record shape (one verification evidence entry):
 *   { id, claim, command, exitCode, evidence, unverified, timestamp }
 * `exitCode` is the actual process exit as recorded: 0 = passed, any
 * other integer = failed (negative values are preserved as recorded —
 * they typically mean the process was killed by a signal). `evidence`
 * is the path/artifact that backs the claim; `unverified` lists what
 * was checked NOT to hold yet. Reproduce-first is a usage guideline
 * (see README), not enforced here.
 *
 * Persistence (adapter, src/index.ts): records are appended one by one
 * via `pi.appendEntry("pi-verify", record)` and rebuilt from
 * `ctx.sessionManager.getBranch()` — ALL matching entries, in branch
 * order (append-only, unlike pi-task-state's last-wins snapshot).
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface VerifyRecord {
	id: string;
	claim: string;
	command: string;
	exitCode: number;
	evidence: string;
	unverified: string[];
	timestamp: string;
}

export interface RecordInput {
	claim: string;
	command: string;
	exitCode: number;
	evidence: string;
	unverified: string[];
}

export type ParseRecordArgsResult =
	| { ok: true; claim: string; command: string; exitCode: number; evidence: string; unverified: string[] }
	| { ok: false; error: string };

export interface VerifyCommandResult {
	records: VerifyRecord[];
	record: VerifyRecord | null;
	reply: string;
	isError: boolean;
}

export interface VerifySummary {
	total: number;
	passed: number;
	failed: number;
	withUnverified: number;
}

// ---------------------------------------------------------------------------
// Defensive helpers
// ---------------------------------------------------------------------------

export function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
	return typeof v === "string" ? v : undefined;
}

/** Escape CR/LF so a value cannot inject a fake line into a report. */
function sanitizeLine(v: string): string {
	return v.replaceAll("\r", "\\r").replaceAll("\n", "\\n");
}

function isIntegerNumber(v: unknown): v is number {
	return typeof v === "number" && Number.isInteger(v);
}

function stringArray(v: unknown): string[] | null {
	if (!Array.isArray(v)) return null;
	const out: string[] = [];
	for (const item of v) {
		if (typeof item !== "string") return null;
		out.push(item);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Validation / branch rebuild
// ---------------------------------------------------------------------------

/**
 * Coerce an unknown value into a VerifyRecord, or null when it is not a
 * well-formed record. Required string fields must be non-empty; exitCode
 * must be a finite integer (0, positive, or negative — all preserved);
 * unverified must be an array of strings. Extra fields are dropped and
 * the unverified array is copied (no aliasing). Never throws.
 */
export function validateRecord(v: unknown): VerifyRecord | null {
	if (!isRecord(v)) return null;
	const id = str(v.id);
	const claim = str(v.claim);
	const command = str(v.command);
	const evidence = str(v.evidence);
	const timestamp = str(v.timestamp);
	if (id === undefined || id.length === 0) return null;
	if (claim === undefined || claim.length === 0) return null;
	if (command === undefined || command.length === 0) return null;
	if (evidence === undefined || evidence.length === 0) return null;
	if (timestamp === undefined || timestamp.length === 0) return null;
	if (!isIntegerNumber(v.exitCode)) return null;
	const unverified = stringArray(v.unverified);
	if (unverified === null) return null;
	return { id, claim, command, exitCode: v.exitCode, evidence, unverified, timestamp };
}

/**
 * Rebuild records from session branch entries: every entry with
 * `type === "custom"` and `customType === "pi-verify"`, in branch order.
 * Corrupt/missing data is skipped; other entries are ignored. Non-array
 * input yields []. Never throws.
 */
export function recordsFromBranch(entries: unknown): VerifyRecord[] {
	if (!Array.isArray(entries)) return [];
	const out: VerifyRecord[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		if (entry.type !== "custom" || entry.customType !== "pi-verify") continue;
		const record = validateRecord(entry.data);
		if (record !== null) out.push(record);
	}
	return out;
}

/** Next id: one past the highest `v<n>` suffix seen; falls back to count+1. */
export function nextId(existing: unknown): string {
	if (!Array.isArray(existing)) return "v1";
	let max = 0;
	for (const item of existing) {
		if (!isRecord(item)) continue;
		const id = str(item.id);
		const match = id !== undefined ? /^v(\d+)$/.exec(id) : null;
		if (match !== null) max = Math.max(max, Number(match[1]));
	}
	if (max > 0) return `v${max + 1}`;
	return `v${existing.length + 1}`;
}

/** Build a record from parsed input, stamping id and timestamp. */
export function createRecord(input: RecordInput, existing: unknown, now?: string): VerifyRecord {
	const stamp = typeof now === "string" && now.length > 0 ? now : new Date().toISOString();
	return {
		id: nextId(existing),
		claim: input.claim,
		command: input.command,
		exitCode: input.exitCode,
		evidence: input.evidence,
		unverified: [...input.unverified],
		timestamp: stamp,
	};
}

/** Find a record by id, accepting "v2" or bare "2". */
export function findRecord(records: unknown, id: unknown): VerifyRecord | undefined {
	if (!Array.isArray(records) || typeof id !== "string" || id.length === 0) return undefined;
	const wanted = /^v?(\d+)$/.test(id) ? `v${id.replace(/^v/, "")}` : id;
	for (const item of records) {
		const record = validateRecord(item);
		if (record !== null && record.id === wanted) return record;
	}
	return undefined;
}

// ---------------------------------------------------------------------------
// Argument parsing: /verify record "<claim>" "<command>" <exitCode> <evidence> [unverified...]
// ---------------------------------------------------------------------------

/** Split on whitespace, respecting double quotes and \" / \\ escapes inside them. */
function tokenize(args: string): string[] | null {
	const tokens: string[] = [];
	let i = 0;
	while (i < args.length) {
		while (i < args.length && /\s/.test(args[i])) i++;
		if (i >= args.length) break;
		if (args[i] === '"') {
			i++;
			let token = "";
			let closed = false;
			while (i < args.length) {
				const ch = args[i];
				if (ch === "\\" && i + 1 < args.length && (args[i + 1] === '"' || args[i + 1] === "\\")) {
					token += args[i + 1];
					i += 2;
				} else if (ch === '"') {
					closed = true;
					i++;
					break;
				} else {
					token += ch;
					i++;
				}
			}
			if (!closed) return null;
			tokens.push(token);
		} else {
			let token = "";
			while (i < args.length && !/\s/.test(args[i])) {
				token += args[i];
				i++;
			}
			tokens.push(token);
		}
	}
	return tokens;
}

/**
 * Parse a `/verify record ...` argument string. Requires at least five
 * tokens: record, claim, command, exitCode, evidence; remaining tokens
 * (quoted or bare) are unverified items. claim/command/evidence must be
 * non-empty; exitCode must be an integer literal (`0`, `1`, `-15`...).
 * Never throws.
 */
export function parseRecordArgs(args: unknown): ParseRecordArgsResult {
	if (typeof args !== "string") return { ok: false, error: "record requires arguments" };
	const tokens = tokenize(args.trim());
	if (tokens === null) return { ok: false, error: "unterminated quote" };
	if (tokens.length === 0 || tokens[0].toLowerCase() !== "record") {
		return { ok: false, error: 'usage: /verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...]' };
	}
	if (tokens.length < 5) {
		return { ok: false, error: 'usage: /verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...]' };
	}
	const [, claim, command, exitRaw, evidence, ...unverified] = tokens;
	if (claim.length === 0) return { ok: false, error: "claim must not be empty" };
	if (command.length === 0) return { ok: false, error: "command must not be empty" };
	if (!/^-?\d+$/.test(exitRaw)) return { ok: false, error: `exit code "${exitRaw}" is not an integer` };
	if (evidence.length === 0) return { ok: false, error: "evidence path must not be empty" };
	for (const item of unverified) {
		if (item.length === 0) return { ok: false, error: "unverified items must not be empty" };
	}
	return { ok: true, claim, command, exitCode: Number(exitRaw), evidence, unverified };
}

// ---------------------------------------------------------------------------
// Summarize / format
// ---------------------------------------------------------------------------

/** Counts over the valid records only; corrupt entries are ignored. */
export function summarizeRecords(records: unknown): VerifySummary {
	const valid = Array.isArray(records) ? records.map(validateRecord).filter((r): r is VerifyRecord => r !== null) : [];
	let passed = 0;
	let withUnverified = 0;
	for (const record of valid) {
		if (record.exitCode === 0) passed++;
		if (record.unverified.length > 0) withUnverified++;
	}
	return { total: valid.length, passed, failed: valid.length - passed, withUnverified };
}

/** One-line summary for `/verify list`. */
function summarizeLine(record: VerifyRecord): string {
	return `${record.id} exit=${record.exitCode} claim=${sanitizeLine(record.claim)} command=${sanitizeLine(record.command)} evidence=${sanitizeLine(record.evidence)} unverified=${record.unverified.length}`;
}

/** Full detail for `/verify show <id>`. Invalid input yields a placeholder. */
export function formatRecord(record: unknown): string {
	const valid = validateRecord(record);
	if (valid === null) return "Invalid record.";
	const lines: string[] = [];
	lines.push(`${valid.id} (${sanitizeLine(valid.timestamp)})`);
	lines.push(`claim: ${sanitizeLine(valid.claim)}`);
	lines.push(`command: ${sanitizeLine(valid.command)}`);
	lines.push(`exit: ${valid.exitCode}`);
	lines.push(`evidence: ${sanitizeLine(valid.evidence)}`);
	if (valid.unverified.length === 0) {
		lines.push("unverified: (none)");
	} else {
		lines.push("unverified:");
		for (const item of valid.unverified) lines.push(`  - ${sanitizeLine(item)}`);
	}
	return lines.join("\n");
}

/** Listing for `/verify list`, with a summary header. */
export function formatList(records: unknown): string {
	const valid = Array.isArray(records) ? records.map(validateRecord).filter((r): r is VerifyRecord => r !== null) : [];
	if (valid.length === 0) {
		return 'No verification records. Use: /verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...]';
	}
	const summary = summarizeRecords(valid);
	const lines: string[] = [
		`/verify — ${summary.total} record(s) (${summary.passed} passed, ${summary.failed} failed, ${summary.withUnverified} with unverified)`,
	];
	for (const record of valid) lines.push(`  ${summarizeLine(record)}`);
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// /verify command dispatch
// ---------------------------------------------------------------------------

export const HELP =
	'Usage: /verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...] | /verify list | /verify show <id>';

function errorResult(records: VerifyRecord[], message: string): VerifyCommandResult {
	return { records, record: null, reply: `Error: ${message}`, isError: true };
}

/**
 * Apply a `/verify` argument string to the current records. Pure: the
 * input array is never mutated. Read-only commands (help, list, show)
 * and all errors return the input array by reference; a successful
 * `record` returns a fresh array plus the new record for the adapter to
 * persist via `pi.appendEntry("pi-verify", record)`.
 */
export function handleVerifyArgs(records: unknown, args: unknown, now?: string): VerifyCommandResult {
	const input: VerifyRecord[] = Array.isArray(records) ? records : [];
	const raw = typeof args === "string" ? args.trim() : "";
	if (raw.length === 0) return { records: input, record: null, reply: HELP, isError: false };
	const firstSpace = raw.search(/\s/);
	const subcommand = (firstSpace === -1 ? raw : raw.slice(0, firstSpace)).toLowerCase();
	const rest = firstSpace === -1 ? "" : raw.slice(firstSpace).trim();
	switch (subcommand) {
		case "record": {
			const parsed = parseRecordArgs(raw);
			if (!parsed.ok) return errorResult(input, parsed.error);
			const record = createRecord(
				{ claim: parsed.claim, command: parsed.command, exitCode: parsed.exitCode, evidence: parsed.evidence, unverified: parsed.unverified },
				input,
				now,
			);
			return {
				records: [...input, record],
				record,
				reply: `Recorded ${record.id} (exit ${record.exitCode}): ${sanitizeLine(record.claim)}`,
				isError: false,
			};
		}
		case "list": {
			if (rest.length > 0) return errorResult(input, "list takes no arguments");
			return { records: input, record: null, reply: formatList(input), isError: false };
		}
		case "show": {
			const found = findRecord(input, rest);
			if (found === undefined) return errorResult(input, `no record with id "${rest}"`);
			return { records: input, record: null, reply: formatRecord(found), isError: false };
		}
		default:
			return errorResult(input, `unknown /verify command "${subcommand}"`);
	}
}
