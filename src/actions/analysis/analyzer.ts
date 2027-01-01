import { getLocale } from '@i18n/index.ts';
import { $option } from '@stores/options.ts';
import {
	$lintChunkMap,
	$outputCounts,
	$persistedAnalysis,
} from '@stores/state.ts';
import type { RangeIndices } from '@type/linting.ts';
import { analysisKey, decodeAnalysis, encodeAnalysis } from './cache.ts';
import {
	clearLintChunks,
	getLintingDialect,
	lintText,
} from './linting/linter.ts';
import { clearCounts, countText } from './counter.ts';
import { doContinueAnalyzingAfterPrompt } from './utils.ts';

type Analysis = {
	text: string;
	dialect: ReturnType<typeof getLintingDialect>;
	complete: boolean;
};
let current: Analysis | undefined;

/** Save only completed checks, including when remembering is enabled after typing. */
export async function rememberAnalysis(remember: boolean) {
	if (!remember) {
		if ($persistedAnalysis.get() !== undefined)
			$persistedAnalysis.set(undefined);
		return;
	}

	const run = current;
	const counts = $outputCounts.get();

	if (!run?.complete || run.dialect === undefined || !counts) return;

	try {
		const key = await analysisKey(run.text, getLocale(), run.dialect);

		if (key && run === current && $option.rememberInputText.get()) {
			$persistedAnalysis.set(encodeAnalysis(key, counts, $lintChunkMap.get()));
		}
	} catch {
		// Storage may be full. Keep the remembered text and live results.
	}
}

/** Analyze once per input and resolved dialect, even as the editor initializes. */
export async function analyzeText(
	text: string,
	visibleRangeIndices: RangeIndices,
) {
	const dialect = getLintingDialect();

	if (current?.text === text && current.dialect === dialect) return;

	const run: Analysis = { text, dialect, complete: false };
	current = run;
	const isCurrent = () => current === run;

	clearLintChunks();
	if (!doContinueAnalyzingAfterPrompt(text.length)) {
		clearCounts();
		return;
	}

	const cached = $option.rememberInputText.get() && $persistedAnalysis.get();
	if (cached && text && dialect !== undefined) {
		const key = await analysisKey(text, getLocale(), dialect);
		if (!isCurrent()) return;

		const restored = key && decodeAnalysis(cached, key, text.length);
		if (restored && $option.rememberInputText.get()) {
			$outputCounts.set(restored.counts);
			$lintChunkMap.setKey('visible', { start: 0, lints: restored.lints });
			run.complete = true;
			return;
		}
	}

	if (cached) $persistedAnalysis.set(undefined);
	countText(text, true);
	if (!text || dialect === undefined) return;

	await lintText(text, visibleRangeIndices, dialect, isCurrent);
	if (!isCurrent()) return;

	run.complete = true;
	await rememberAnalysis($option.rememberInputText.get());
}
