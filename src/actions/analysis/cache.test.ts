import { expect, test } from 'bun:test';
import { analysisKey, decodeAnalysis, encodeAnalysis } from './cache.ts';

const counts = {
	characters: 16,
	words: 3,
	sentences: 1,
	paragraphs: 1,
	lines: 1,
	spaces: 2,
	letters: 13,
	digits: 0,
	punctuation: 1,
	symbols: 0,
};
const lint = {
	span: () => ({ start: 0, end: 4 }),
	lint_kind: () => 'Spelling',
	lint_kind_pretty: () => 'Spelling',
	message_html: () => '<p>Check <code>Helo</code>.</p>',
};
const data = encodeAnalysis('key', counts, {
	leading: { start: 0, lints: [lint] },
	visible: { start: 5, lints: [] },
	trailing: { start: 11, lints: [lint] },
});

test('keys distinguish equal-length edits, locales and dialects', async () => {
	const key = await analysisKey('Helo', 'en', 0);
	expect(key).toBeDefined();
	expect(await analysisKey('Help', 'en', 0)).not.toBe(key);
	expect(await analysisKey('Helo', 'es', 0)).not.toBe(key);
	expect(await analysisKey('Helo', 'en', 1)).not.toBe(key);
});

test('round trips counts and popovers with absolute offsets across chunks', () => {
	const restored = decodeAnalysis(data, 'key', 16);
	expect(restored?.counts).toEqual(counts);
	expect(restored?.lints.map((l) => l.span())).toEqual([
		{ start: 0, end: 4 },
		{ start: 11, end: 15 },
	]);
	const last = restored?.lints.at(-1);
	expect(last?.lint_kind()).toBe(lint.lint_kind());
	expect(last?.lint_kind_pretty()).toBe(lint.lint_kind_pretty());
	expect(last?.message_html()).toBe(lint.message_html());
});

test('a completed check with no lints is a hit', () => {
	const clean = encodeAnalysis('key', counts, {
		visible: { start: 0, lints: [] },
		leading: undefined,
		trailing: undefined,
	});
	expect(decodeAnalysis(clean, 'key', 16)?.lints).toEqual([]);
});

test('ignores stale, malformed and unsafe cache entries', () => {
	expect(decodeAnalysis(data, 'old', 16)).toBeUndefined();
	expect(decodeAnalysis(data, 'key', 12)).toBeUndefined();
	for (const bad of [
		'{',
		'null',
		'{}',
		data.replace('"words"', '"missing"'),
		data.replace('Spelling', 'unknown'),
		data.replace('<p>', '<p onclick=bad>'),
		data.replace('"words":3', '"words":-1'),
		data.replace('"words":3', '"words":3,"extra":1'),
		data.replace('<code>', '<img src=x>'),
	]) {
		expect(decodeAnalysis(bad, 'key', 16)).toBeUndefined();
	}
});
