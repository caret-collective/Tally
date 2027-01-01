import { getLocale } from '@i18n/index.ts';
import { $lintChunkMap } from '@stores/state.ts';
import {
	$lintingRegion,
	$option,
	$persistedLintingRegion,
} from '@stores/options.ts';
import { createJobRunner } from '@utils/job-runner.ts';
import { Dialect, WorkerLinter, binary } from 'harper.js';
import type { LintChunkMap, RangeIndices } from '@type/linting.ts';
import {
	LINTING,
	type LintingLanguageId,
	type LintingRegionId,
} from '@config/linting.ts';
import {
	computeChunkStartIndices,
	doesLocaleSupportLinting,
	getBestMatchingLintingRegion,
} from './utils.ts';
import { logElapsedTime } from '../utils.ts';

/**
 * Keys identifying the different lint chunk groups.
 */
type LintChunkKey = keyof LintChunkMap;

/**
 * Resolve and return the corresponding linting dialect for a given locale and region.
 *
 * @param localeId - Linting language ID.
 * @param regionId - Selected linting region or `auto`.
 */
function resolveDialect<T extends LintingLanguageId>(
	localeId: T,
	regionId: LintingRegionId<T>,
): Dialect {
	const resolvedRegionId =
		regionId === 'auto' ? getBestMatchingLintingRegion(localeId) : regionId;
	const lintingLocaleConfig = LINTING.locale.map[localeId];

	return lintingLocaleConfig.map[
		resolvedRegionId as keyof typeof lintingLocaleConfig.map
	];
}

/** Resolve auto before comparing results from different sessions. */
export function getLintingDialect() {
	const region = $lintingRegion.get();

	if (!localeSupportsLinting || !region || !$option.enableLinting.get()) return;

	return resolveDialect(currentLocaleId, region);
}

export function updateLintingRegion(region: (typeof $lintingRegion)['value']) {
	if (region && localeSupportsLinting) {
		$persistedLintingRegion[currentLocaleId].set(region);
	}
}

/**
 * Clears all lint chunks from the current lint state.
 */
export function clearLintChunks() {
	$lintChunkMap.set({
		visible: undefined,
		trailing: undefined,
		leading: undefined,
	});
}

/**
 * Enqueues linting jobs for text chunks.
 *
 * Splits the text into leading, visible, and trailing chunks,
 * prioritizes the visible chunk, and schedules linting work.
 *
 * @param text - Full input text to lint.
 * @param visibleRangeIndices - Indices of the visible text range.
 * @param dialect - The resolved dialect for this analysis.
 * @param isCurrent - Whether the results still belong to the current input and settings.
 */
export async function lintText(
	text: string,
	visibleRangeIndices: RangeIndices,
	dialect: Dialect,
	isCurrent: () => boolean,
) {
	const chunkStartIndices = computeChunkStartIndices(
		[...visibleRangeIndices, text.length],
		MIN_CHARS_PER_CHUNK,
	);
	const jobsArgs = chunkStartIndices.map(
		(start, i) =>
			({
				key: CHUNK_KEYS[i]!,
				start,
				subStr: text.slice(start, chunkStartIndices[i + 1]),
			}) as const,
	);

	// Shift items one position to the left so that the chunks are in the following order: visible, trailing, then leading
	jobsArgs.push(jobsArgs.shift()!);
	await Promise.all(
		jobsArgs.map(({ key, subStr, start }) => {
			if (start === undefined) return;

			return lintJobRunner.addJob(key, [
				key,
				start,
				subStr,
				dialect,
				isCurrent,
			]);
		}),
	);
}

/**
 * Minimum number of characters required for a chunk
 * before it is kept separate from the visible chunk.
 */
const MIN_CHARS_PER_CHUNK = 1000 as const;
const CHUNK_KEYS: readonly [LintChunkKey, LintChunkKey, LintChunkKey] = [
	'leading',
	'visible',
	'trailing',
];

const currentLocaleId = getLocale();
const localeSupportsLinting = doesLocaleSupportLinting(currentLocaleId);
let linter: WorkerLinter | undefined;
let activeDialect: Dialect | undefined;

const lintJobRunner = createJobRunner(
	async (
		key: keyof LintChunkMap,
		start: number,
		text: string,
		dialect: Dialect,
		isCurrent: () => boolean,
	) => {
		if (!isCurrent()) return;

		const startTs = performance.now();

		// Wait for a cache miss before starting the worker.
		if (!linter) {
			linter = new WorkerLinter({ binary, dialect });
		} else if (activeDialect !== dialect) {
			await linter.setDialect(dialect);
		}
		activeDialect = dialect;

		if (!isCurrent()) return;

		const lints = await linter.lint(text);

		if (!isCurrent()) return;

		$lintChunkMap.setKey(key, { start, lints });
		logElapsedTime(`Linted ${key} text chunk`, startTs);
	},
);
