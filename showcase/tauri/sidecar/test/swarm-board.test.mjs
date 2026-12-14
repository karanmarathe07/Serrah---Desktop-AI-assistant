import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOARD_TYPES, MESSAGE_CHARS, normalizeBoardPost, pickCorrectionTarget, reviewerVerdict } from '../swarm-board.mjs';

test('board post fills defaults a worker omitted', () => {
  const post = normalizeBoardPost({ content: 'five rows of pricing' });
  assert.equal(post.content, 'five rows of pricing');
  assert.equal(post.recipientId, 'all');
  assert.equal(post.type, 'finding');
  assert.deepEqual(post.artifactIds, []);
});

test('board post accepts aliases, unknown types and single artifact ids', () => {
  assert.equal(normalizeBoardPost({ message: 'to analyst', to: 'analyst' }).recipientId, 'analyst');
  assert.equal(normalizeBoardPost({ text: 'x', recipient: 'costs' }).recipientId, 'costs');
  assert.equal(normalizeBoardPost({ content: 'x', type: 'Summary' }).type, 'finding');
  assert.equal(normalizeBoardPost({ content: 'x', type: 'QUESTION' }).type, 'question');
  assert.equal(normalizeBoardPost({ content: 'x', type: 'question' }).type, 'question');
  assert.deepEqual(normalizeBoardPost({ content: 'x', artifactIds: 'a1, a2' }).artifactIds, ['a1', 'a2']);
  assert.deepEqual(normalizeBoardPost({ content: 'x', artifacts: ['a1'] }).artifactIds, ['a1']);
  assert.equal(normalizeBoardPost({ content: { rows: 5 } }).content, '{"rows":5}');
  for (const type of BOARD_TYPES) assert.equal(normalizeBoardPost({ content: 'x', type }).type, type);
});

test('board post keeps a full research finding instead of failing the call', () => {
  const finding = 'ID, context, price\n' + Array.from({ length: 80 }, (_, i) => `model-${i}, 1000000, 0.${i}`).join('\n');
  assert.ok(finding.length > 1000, 'fixture is longer than the old limit');
  assert.equal(normalizeBoardPost({ content: finding }).content.length, Math.min(finding.length, MESSAGE_CHARS));
  assert.equal(normalizeBoardPost({ content: 'x'.repeat(MESSAGE_CHARS + 500) }).content.length, MESSAGE_CHARS);
});

test('board post explains empty content instead of returning a broken message', () => {
  assert.throws(() => normalizeBoardPost({}), /needs content/);
  assert.throws(() => normalizeBoardPost({ content: '   ', recipientId: 'analyst' }), /needs content/);
  assert.throws(() => normalizeBoardPost(null), /needs content/);
});

const artifact = { name: 'Comparison.xlsx', path: '/w/Comparison.xlsx', digest: 'abc' };
const pass = { status: 'passed_with_warnings', findings: ['Rows match the source.'] };

test('reviewer verdict passes only when the coordinator can confirm coverage', () => {
  assert.deepEqual(reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'abc', status: 'passed' }], checkedArtifacts: [artifact.path], proposed: pass }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'abc', status: 'passed' }], checkedArtifacts: [], proposed: pass }).status, 'unverified');
  assert.equal(reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'changed', status: 'passed' }], checkedArtifacts: [artifact.path], proposed: pass }).status, 'unverified');
  assert.equal(reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'changed', status: 'failed', reason: 'changed since review' }], checkedArtifacts: [artifact.path], proposed: pass }).status, 'failed');
  assert.equal(reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'abc', status: 'passed' }], checkedArtifacts: [artifact.path] }).status, 'unverified');
  assert.equal(reviewerVerdict({ artifacts: [], checks: [], proposed: pass, sourceCheck: false }).status, 'unverified');
  assert.equal(reviewerVerdict({ artifacts: [], checks: [], proposed: pass, sourceCheck: true }).status, 'passed_with_warnings');
});

test('a reviewer note for the user becomes a finding instead of failing the review', () => {
  const verdict = reviewerVerdict({ artifacts: [artifact], checks: [{ digest: 'abc', status: 'passed' }], checkedArtifacts: [artifact.path], proposed: pass, needsYou: 'Confirm the Desktop copy.' });
  assert.equal(verdict.status, 'passed_with_warnings');
  assert.ok(verdict.findings.some((f) => f.includes('Confirm the Desktop copy.')));
});

test('reviewer verdict words are normalized, not rejected', () => {
  const covered = { artifacts: [artifact], checks: [{ digest: 'abc', status: 'passed' }], checkedArtifacts: [artifact.path] };
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'Passed' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'pass_with_warnings' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'OK' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'FAILED' } }).status, 'failed');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'partial' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'pass_with_minor_issues' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'mostly verified' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'verified, no issues' } }).status, 'passed_with_warnings');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'needs_user_review' } }).status, 'unverified');
  assert.equal(reviewerVerdict({ ...covered, proposed: { status: 'passed', findings: ['x'.repeat(900)] } }).findings[0].length, 300);
});

test('correction picks the maker named by defects, not a praised file', () => {
  const sheet = { id: 'sheet', result: { files: [{ name: 'Comparison.xlsx', path: '/w/Comparison.xlsx' }] } };
  const deck = { id: 'deck', result: { files: [{ name: 'Comparison.pptx', path: '/w/Comparison.pptx' }] } };
  assert.equal(pickCorrectionTarget([sheet, deck], ['Comparison.xlsx: valid OOXML, all rows match.', 'Defect (pptx slide 5): output ratio is wrong.']), deck);
  assert.equal(pickCorrectionTarget([sheet, deck], ['Comparison.xlsx has a missing source URL.']), sheet);
  assert.equal(pickCorrectionTarget([sheet, deck], ['Both files are valid.']), null);
  assert.equal(pickCorrectionTarget([sheet, deck], []), null);
});
