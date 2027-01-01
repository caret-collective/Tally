import { OUTPUT, type OutputId } from '@config/output.ts';
import { LINT_KINDS } from '@lib/harper.ts';
import type { Lint, LintChunkMap } from '@type/linting.ts';
import type { Dialect } from 'harper.js';
import { version } from '../../../package.json';

type Counts = Record<OutputId, number>;
const fields = Object.values(OUTPUT).flatMap((group) => group.fields);

/** Bind results to the exact input without storing a second copy of it. */
export async function analysisKey(
	text: string,
	locale: string,
	dialect: Dialect,
) {
	if (!globalThis.crypto?.subtle) return;

	const input = JSON.stringify([version, locale, dialect, text]);
	try {
		const digest = await crypto.subtle.digest(
			'SHA-256',
			new TextEncoder().encode(input),
		);

		return btoa(String.fromCharCode(...new Uint8Array(digest)));
	} catch {
		return;
	}
}

/** Store absolute offsets so restoring doesn't depend on the viewport. */
export function encodeAnalysis(
	key: string,
	counts: Counts,
	chunks: LintChunkMap,
) {
	const lints = Object.values(chunks).flatMap(
		(chunk) =>
			chunk?.lints.map((lint) => {
				const { start, end } = lint.span();

				return [
					chunk.start + start,
					chunk.start + end,
					lint.lint_kind(),
					lint.lint_kind_pretty(),
					lint.message_html(),
				];
			}) ?? [],
	);

	return JSON.stringify({ key, counts, lints });
}

/** Treat invalid or outdated storage as a miss, including unexpected HTML. */
export function decodeAnalysis(data: string, key: string, length: number) {
	try {
		const cached = JSON.parse(data);
		if (cached.key !== key || !Array.isArray(cached.lints)) return;

		const counts: Counts = cached.counts;
		if (
			Object.keys(counts).length !== fields.length ||
			!fields.every((id) => Number.isSafeInteger(counts[id]) && counts[id] >= 0)
		)
			return;

		const lints: Lint[] = [];
		for (const row of cached.lints) {
			if (!Array.isArray(row) || row.length !== 5) return;
			const [start, end, kind, label, html] = row;
			// Lint cards render the message as HTML. Only accept plain formatting tags.
			if (
				!Number.isInteger(start) ||
				!Number.isInteger(end) ||
				start < 0 ||
				end < start ||
				end > length ||
				!LINT_KINDS.includes(kind) ||
				typeof label !== 'string' ||
				typeof html !== 'string' ||
				/<(?!\/?(?:p|code|em|strong|br)>)/.test(html)
			)
				return;

			lints.push({
				span: () => ({ start, end }),
				lint_kind: () => kind,
				lint_kind_pretty: () => label,
				message_html: () => html,
			});
		}

		return { counts, lints };
	} catch {
		return;
	}
}
