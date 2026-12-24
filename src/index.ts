/**
 * pi-verify — thin adapter.
 *
 * Verification evidence recording: claim -> command -> evidence path,
 * with the actual exit code and what remains unverified. Records are
 * persisted one by one with `pi.appendEntry("pi-verify", record)` and
 * rebuilt from `ctx.sessionManager.getBranch()` on `session_start` /
 * `session_tree` (all matching entries, branch order) and freshly on
 * each `/verify` invocation, so a `record` is visible to the next
 * `list`/`show` in the same session.
 *
 * Display is `ctx.ui.notify` only (guarded by `hasUI`, like the
 * sibling extensions): command results are plain text, and the richer
 * UI methods (`custom`, `select`, ...) are either TUI-only or, for
 * `setFooter`, owned by pi-token-footer. This extension never
 * overrides `session_before_compact`, registers no tools, sends no
 * messages, and touches no footer. All pure logic lives in ./core.ts.
 */

import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { handleVerifyArgs, recordsFromBranch, type VerifyRecord } from "./core.ts";

function safeGetBranch(ctx: ExtensionContext): unknown[] {
	try {
		const sm = ctx.sessionManager as unknown as Record<string, unknown> | undefined;
		if (typeof sm?.getBranch === "function") {
			const branch = (sm.getBranch as () => unknown)();
			if (Array.isArray(branch)) return branch;
		}
	} catch {
		/* fall through to empty branch */
	}
	return [];
}

export default function (pi: ExtensionAPI): void {
	let records: VerifyRecord[] = [];

	const rebuild = (ctx: ExtensionContext): void => {
		records = recordsFromBranch(safeGetBranch(ctx));
	};

	pi.on("session_start", (_event, ctx) => {
		rebuild(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		rebuild(ctx);
	});

	pi.registerCommand("verify", {
		description:
			'Record verification evidence: /verify record "<claim>" "<command>" <exitCode> <evidencePath> [unverified...] | /verify list | /verify show <id>',
		handler: async (args: string, ctx: ExtensionCommandContext) => {
			rebuild(ctx);
			const result = handleVerifyArgs(records, args);
			if (result.record !== null) {
				try {
					pi.appendEntry("pi-verify", result.record);
				} catch {
					/* persistence failure must not break the command; reply still reports the record */
				}
				records = result.records;
			}
			if (ctx.hasUI) {
				try {
					ctx.ui?.notify?.(result.reply, result.isError ? "error" : "info");
				} catch {
					/* display is best-effort */
				}
			}
			// No UI: persistence above still happened; notify is a no-op.
		},
	});
}
