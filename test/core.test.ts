import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	createRecord,
	findRecord,
	formatList,
	formatRecord,
	handleVerifyArgs,
	nextId,
	parseRecordArgs,
	recordsFromBranch,
	summarizeRecords,
	validateRecord,
	type VerifyRecord,
} from "../src/core.ts";

// Expected values below are hand-written from the spec, not derived from
// the implementation: ids are v1, v2, ... in branch order; exit 0 means
// passed, any other integer (including negative, i.e. signal-killed) is
// recorded as-is; non-numeric / non-integer exits are rejected.

const NOW = "2026-12-24T12:00:00.000Z";

function sampleRecord(overrides: Partial<VerifyRecord> = {}): VerifyRecord {
	return {
		id: "v1",
		claim: "tests pass",
		command: "npm test",
		exitCode: 0,
		evidence: "test/output.log",
		unverified: [],
		timestamp: NOW,
		...overrides,
	};
}

function customEntry(data: unknown, customType = "pi-verify") {
	return { type: "custom", customType, data };
}

describe("validateRecord", () => {
	it("passes through a well-formed record and drops extra fields", () => {
		const out = validateRecord({ ...sampleRecord(), extra: "drop-me", another: 42 });
		assert.deepEqual(out, sampleRecord());
		assert.ok(out !== null && !("extra" in out));
	});
	it("returns null for non-records and null/undefined/primitives", () => {
		for (const bad of [null, undefined, 42, "junk", true, [], ["x"]]) {
			assert.equal(validateRecord(bad), null, String(bad));
		}
	});
	it("rejects missing or empty required string fields", () => {
		for (const bad of [
			{ ...sampleRecord(), id: "" },
			{ ...sampleRecord(), claim: "" },
			{ ...sampleRecord(), command: "" },
			{ ...sampleRecord(), evidence: "" },
			{ ...sampleRecord(), timestamp: "" },
			{ ...sampleRecord(), claim: 42 },
			{ ...sampleRecord(), evidence: null },
		]) {
			assert.equal(validateRecord(bad), null, JSON.stringify(bad));
		}
	});
	it("accepts exit codes 0, positive, and negative integers as recorded", () => {
		assert.equal(validateRecord(sampleRecord({ exitCode: 0 }))?.exitCode, 0);
		assert.equal(validateRecord(sampleRecord({ exitCode: 1 }))?.exitCode, 1);
		assert.equal(validateRecord(sampleRecord({ exitCode: 2 }))?.exitCode, 2);
		assert.equal(validateRecord(sampleRecord({ exitCode: -15 }))?.exitCode, -15);
	});
	it("rejects non-numeric, non-integer, and non-finite exit codes", () => {
		for (const bad of ["0", "1", 1.5, -0.5, NaN, Infinity, -Infinity, undefined, null, true, {}, []]) {
			assert.equal(validateRecord(sampleRecord({ exitCode: bad as unknown as number })), null, String(bad));
		}
	});
	it("rejects unverified that is not an array of strings", () => {
		for (const bad of ["nope", 42, null, undefined, {}, ["ok", 42], ["ok", null], [[]]]) {
			assert.equal(validateRecord(sampleRecord({ unverified: bad as unknown as string[] })), null, String(bad));
		}
		assert.deepEqual(validateRecord(sampleRecord({ unverified: ["live TUI", "compact survival"] }))?.unverified, [
			"live TUI",
			"compact survival",
		]);
	});
	it("does not alias the input unverified array", () => {
		const input = sampleRecord();
		const out = validateRecord(input);
		out?.unverified.push("mutated");
		assert.deepEqual(input.unverified, []);
	});
	it("never throws on hostile input", () => {
		for (const bad of [{ claim: () => 1 }, Symbol("x"), 0n]) {
			assert.doesNotThrow(() => validateRecord(bad));
		}
	});
});

describe("recordsFromBranch", () => {
	it("returns [] for empty / non-array input", () => {
		assert.deepEqual(recordsFromBranch([]), []);
		assert.deepEqual(recordsFromBranch(null), []);
		assert.deepEqual(recordsFromBranch(undefined), []);
		assert.deepEqual(recordsFromBranch("junk"), []);
		assert.deepEqual(recordsFromBranch({}), []);
		assert.deepEqual(recordsFromBranch(42), []);
	});
	it("collects pi-verify custom entries in branch order", () => {
		const entries = [
			customEntry(sampleRecord({ id: "v1", claim: "first" })),
			customEntry(sampleRecord({ id: "v2", claim: "second" })),
		];
		assert.deepEqual(
			recordsFromBranch(entries).map((r) => r.id),
			["v1", "v2"],
		);
	});
	it("ignores other customTypes and non-custom entries", () => {
		const entries = [
			customEntry(sampleRecord({ id: "v1" }), "task-state"),
			{ type: "message", message: { role: "user" } },
			customEntry(sampleRecord({ id: "v2" })),
			"junk",
			null,
			42,
			{ type: "custom_message", customType: "pi-verify", data: sampleRecord({ id: "v3" }) },
		];
		assert.deepEqual(
			recordsFromBranch(entries).map((r) => r.id),
			["v2"],
		);
	});
	it("skips corrupt pi-verify entries but keeps valid neighbours", () => {
		const entries = [
			customEntry(sampleRecord({ id: "v1" })),
			customEntry("corrupt"),
			customEntry(sampleRecord({ id: "bad", exitCode: "0" as unknown as number })),
			customEntry(undefined),
			customEntry(sampleRecord({ id: "v2" })),
		];
		assert.deepEqual(
			recordsFromBranch(entries).map((r) => r.id),
			["v1", "v2"],
		);
	});
	it("never throws on hostile entries", () => {
		assert.doesNotThrow(() => recordsFromBranch([{ type: "custom" }, { customType: "pi-verify" }, null, { type: "custom", customType: "pi-verify", data: () => 1 }]));
	});
});

describe("nextId", () => {
	it("returns v1 for no records", () => {
		assert.equal(nextId([]), "v1");
		assert.equal(nextId(null), "v1");
		assert.equal(nextId("junk"), "v1");
	});
	it("returns one past the highest v<n> suffix", () => {
		assert.equal(nextId([sampleRecord({ id: "v1" })]), "v2");
		assert.equal(nextId([sampleRecord({ id: "v1" }), sampleRecord({ id: "v3" })]), "v4");
		assert.equal(nextId([sampleRecord({ id: "v9" })]), "v10");
	});
	it("falls back to count+1 when no id matches the v<n> pattern", () => {
		assert.equal(nextId([sampleRecord({ id: "abc" })]), "v2");
		assert.equal(nextId([sampleRecord({ id: "abc" }), sampleRecord({ id: "xyz" })]), "v3");
	});
});

describe("parseRecordArgs", () => {
	it("parses a quoted record with unverified items", () => {
		const out = parseRecordArgs('record "tests pass" "npm test" 0 test/output.log "live TUI" compact-survival');
		assert.deepEqual(out, {
			ok: true,
			claim: "tests pass",
			command: "npm test",
			exitCode: 0,
			evidence: "test/output.log",
			unverified: ["live TUI", "compact-survival"],
		});
	});
	it("parses bare single-token claim/command/evidence", () => {
		const out = parseRecordArgs("record build npm-test 1 build.log");
		assert.deepEqual(out, { ok: true, claim: "build", command: "npm-test", exitCode: 1, evidence: "build.log", unverified: [] });
	});
	it("accepts zero and negative exit codes", () => {
		assert.equal(parseRecordArgs('record "c" "cmd" 0 e.log').ok, true);
		const neg = parseRecordArgs('record "c" "cmd" -15 e.log');
		assert.equal(neg.ok, true);
		if (neg.ok) assert.equal(neg.exitCode, -15);
	});
	it("rejects non-numeric and non-integer exit codes", () => {
		for (const args of ['record "c" "cmd" abc e.log', 'record "c" "cmd" 1.5 e.log', 'record "c" "cmd" "" e.log', 'record "c" "cmd" e.log']) {
			const out = parseRecordArgs(args);
			assert.equal(out.ok, false, args);
		}
	});
	it("rejects missing evidence and empty quoted fields", () => {
		assert.equal(parseRecordArgs('record "c" "cmd" 0').ok, false);
		assert.equal(parseRecordArgs('record "" "cmd" 0 e.log').ok, false);
		assert.equal(parseRecordArgs('record "c" "" 0 e.log').ok, false);
		assert.equal(parseRecordArgs('record "c" "cmd" 0 ""').ok, false);
		assert.equal(parseRecordArgs("record").ok, false);
	});
	it("rejects non-record subcommands and empty args", () => {
		assert.equal(parseRecordArgs("").ok, false);
		assert.equal(parseRecordArgs("list").ok, false);
		assert.equal(parseRecordArgs(42).ok, false);
		assert.equal(parseRecordArgs(null).ok, false);
	});
	it("preserves delimiter characters and escaped quotes inside quoted fields", () => {
		const out = parseRecordArgs('record "a | b \\"quoted\\"" "cmd | other" 2 e.log');
		assert.equal(out.ok, true);
		if (out.ok) {
			assert.equal(out.claim, 'a | b "quoted"');
			assert.equal(out.command, "cmd | other");
		}
	});
	it("rejects an unterminated quote", () => {
		assert.equal(parseRecordArgs('record "unterminated cmd 0 e.log').ok, false);
	});
});

describe("createRecord", () => {
	it("assigns the next id and the injected timestamp", () => {
		const rec = createRecord(
			{ claim: "c", command: "cmd", exitCode: 0, evidence: "e.log", unverified: ["x"] },
			[sampleRecord({ id: "v1" })],
			NOW,
		);
		assert.equal(rec.id, "v2");
		assert.equal(rec.timestamp, NOW);
		assert.equal(rec.claim, "c");
		assert.deepEqual(rec.unverified, ["x"]);
	});
	it("defaults to v1 with a parseable ISO timestamp when now is omitted", () => {
		const rec = createRecord({ claim: "c", command: "cmd", exitCode: 1, evidence: "e.log", unverified: [] }, []);
		assert.equal(rec.id, "v1");
		assert.ok(!Number.isNaN(Date.parse(rec.timestamp)), rec.timestamp);
	});
	it("copies the unverified array (no aliasing)", () => {
		const unverified = ["x"];
		const rec = createRecord({ claim: "c", command: "cmd", exitCode: 0, evidence: "e.log", unverified }, []);
		rec.unverified.push("mutated");
		assert.deepEqual(unverified, ["x"]);
	});
});

describe("findRecord", () => {
	const all = [sampleRecord({ id: "v1" }), sampleRecord({ id: "v2", claim: "second" })];
	it("finds by v-prefixed id and by bare number", () => {
		assert.equal(findRecord(all, "v2")?.claim, "second");
		assert.equal(findRecord(all, "2")?.claim, "second");
		assert.equal(findRecord(all, "v1")?.id, "v1");
	});
	it("returns undefined for missing ids and hostile input", () => {
		assert.equal(findRecord(all, "v99"), undefined);
		assert.equal(findRecord(all, "nope"), undefined);
		assert.equal(findRecord(all, ""), undefined);
		assert.equal(findRecord(null, "v1"), undefined);
		assert.equal(findRecord(all, 42), undefined);
	});
});

describe("summarizeRecords", () => {
	it("counts total, passed (exit 0), failed, and records with unverified", () => {
		const out = summarizeRecords([
			sampleRecord({ id: "v1", exitCode: 0 }),
			sampleRecord({ id: "v2", exitCode: 1, unverified: ["x"] }),
			sampleRecord({ id: "v3", exitCode: -15 }),
		]);
		assert.deepEqual(out, { total: 3, passed: 1, failed: 2, withUnverified: 1 });
	});
	it("returns zeros for empty / hostile input and skips corrupt records", () => {
		assert.deepEqual(summarizeRecords([]), { total: 0, passed: 0, failed: 0, withUnverified: 0 });
		assert.deepEqual(summarizeRecords(null), { total: 0, passed: 0, failed: 0, withUnverified: 0 });
		assert.deepEqual(summarizeRecords([{ nope: true }]), { total: 0, passed: 0, failed: 0, withUnverified: 0 });
	});
});

describe("formatList / formatRecord", () => {
	it("empty list reports no records", () => {
		assert.match(formatList([]), /No verification records/);
		assert.match(formatList(null), /No verification records/);
	});
	it("list shows claim, command, exit, evidence, and unverified count", () => {
		const out = formatList([sampleRecord({ id: "v1", unverified: ["live TUI"] }), sampleRecord({ id: "v2", exitCode: 2, claim: "build" })]);
		for (const needle of ["v1", "tests pass", "npm test", "exit=0", "test/output.log", "v2", "build", "exit=2"]) {
			assert.ok(out.includes(needle), `missing: ${needle}`);
		}
		assert.match(out, /unverified=1/);
		assert.match(out, /unverified=0/);
	});
	it("show detail includes timestamp and unverified items", () => {
		const out = formatRecord(sampleRecord({ unverified: ["live TUI", "compact survival"] }));
		for (const needle of ["v1", NOW, "tests pass", "npm test", "exit: 0", "test/output.log", "live TUI", "compact survival"]) {
			assert.ok(out.includes(needle), `missing: ${needle}`);
		}
	});
	it("show detail with no unverified says (none)", () => {
		assert.match(formatRecord(sampleRecord()), /unverified: \(none\)/);
	});
	it("returns a placeholder for invalid records without throwing", () => {
		assert.equal(typeof formatRecord(null), "string");
		assert.equal(typeof formatRecord({}), "string");
		assert.doesNotThrow(() => formatRecord(42));
	});
	it("sanitizes CR/LF so a value cannot inject a fake line", () => {
		const out = formatRecord(sampleRecord({ claim: "real\nexit: 0 fake", command: "cmd\rinjected" }));
		assert.ok(!out.includes("\nexit: 0 fake"), "raw LF must not start a new line");
		assert.ok(!out.includes("\r"), "raw CR must not appear");
		assert.match(out, /real\\n/);
	});
});

describe("handleVerifyArgs", () => {
	it("record appends a new record, leaves the input array unchanged, and replies with the id", () => {
		const before = [sampleRecord({ id: "v1" })];
		const result = handleVerifyArgs(before, 'record "new claim" "make test" 0 build.log "live TUI"', NOW);
		assert.equal(result.isError, false);
		assert.equal(result.record?.id, "v2");
		assert.equal(result.record?.timestamp, NOW);
		assert.deepEqual(before, [sampleRecord({ id: "v1" })]);
		assert.equal(result.records.length, 2);
		assert.match(result.reply, /v2/);
	});
	it("record with a bad exit code is an error and changes nothing", () => {
		const before = [sampleRecord({ id: "v1" })];
		const result = handleVerifyArgs(before, 'record "c" "cmd" nope e.log', NOW);
		assert.equal(result.isError, true);
		assert.match(result.reply, /^Error:/);
		assert.equal(result.records, before);
		assert.equal(result.record, null);
	});
	it("list and show are no-ops (same reference) and render records", () => {
		const before = [sampleRecord({ id: "v1" })];
		const listed = handleVerifyArgs(before, "list", NOW);
		assert.equal(listed.records, before);
		assert.match(listed.reply, /tests pass/);
		const shown = handleVerifyArgs(before, "show v1", NOW);
		assert.equal(shown.records, before);
		assert.match(shown.reply, /exit: 0/);
		const shownBare = handleVerifyArgs(before, "show 1", NOW);
		assert.match(shownBare.reply, /tests pass/);
	});
	it("show of a missing id is an error", () => {
		const result = handleVerifyArgs([sampleRecord()], "show v99", NOW);
		assert.equal(result.isError, true);
		assert.match(result.reply, /^Error:/);
	});
	it("empty args and unknown subcommands are errors/help with no change", () => {
		const before = [sampleRecord()];
		const empty = handleVerifyArgs(before, "", NOW);
		assert.equal(empty.records, before);
		assert.match(empty.reply, /\/verify/);
		const unknown = handleVerifyArgs(before, "frobnicate", NOW);
		assert.equal(unknown.isError, true);
		assert.match(unknown.reply, /^Error:/);
		assert.equal(unknown.records, before);
	});
	it("list with extra arguments is an error", () => {
		const result = handleVerifyArgs([sampleRecord()], "list extra", NOW);
		assert.equal(result.isError, true);
		assert.match(result.reply, /^Error:/);
	});
	it("never throws on hostile args", () => {
		assert.doesNotThrow(() => handleVerifyArgs(null, null));
		assert.doesNotThrow(() => handleVerifyArgs("junk", "\n\t"));
	});
});
