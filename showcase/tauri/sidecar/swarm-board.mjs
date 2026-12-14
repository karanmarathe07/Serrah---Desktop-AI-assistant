// Board message shape and normalization, shared by the worker tool and the coordinator.
// Models differ in how faithfully they fill a tool schema. Coerce the common shapes instead of
// failing the call: a rejected swarm_post used to burn a worker's whole budget and fail the task.
export const BOARD_TYPES = ['progress', 'finding', 'artifact', 'question', 'response', 'warning', 'error', 'completion'];

// Findings are often a table plus sources; 1,000 characters rejected real live research posts.
export const MESSAGE_CHARS = 4000;

const text = (p, ...keys) => keys.map((k) => p[k]).find((v) => typeof v === 'string' && v.trim()) ?? '';

/** Turn whatever the model sent into `{ content, type, recipientId, artifactIds }`, or explain what is missing. */
export function normalizeBoardPost(payload = {}) {
  const p = payload && typeof payload === 'object' ? payload : {};
  const body = typeof p.content === 'string' ? p.content : text(p, 'message', 'text', 'body', 'summary', 'finding')
    || (p.content && typeof p.content === 'object' ? JSON.stringify(p.content) : '');
  if (!body.trim()) throw new Error('swarm_post needs content: the finding text to send. Recipient is a task ID or all.');
  const type = String(text(p, 'type') || 'finding').toLowerCase();
  const rawIds = p.artifactIds ?? p.artifacts ?? [];
  const artifactIds = (Array.isArray(rawIds) ? rawIds : [rawIds])
    .flatMap((v) => (typeof v === 'string' ? v.split(',') : [])).map((v) => v.trim()).filter(Boolean).slice(0, 12);
  return {
    content: body.slice(0, MESSAGE_CHARS),
    type: BOARD_TYPES.includes(type) ? type : 'finding',
    recipientId: text(p, 'recipientId', 'to', 'recipient', 'target', 'destination') || 'all',
    artifactIds,
  };
}

/**
 * Which maker a correction pass should continue: the one whose files the reviewer complained
 * about, not the first one it merely mentioned. File names count most; a bare extension ("pptx")
 * in a defect line is a good signal; praise lines ("valid OOXML") should not win.
 */
export function pickCorrectionTarget(makers, findings = []) {
  const bad = /(defect|incorrect|wrong|false|mismatch|missing|stale|should be|should show|error|fix|broken|invalid|not true)/i;
  const lines = findings.map((f) => String(f).toLowerCase());
  let best = null, bestScore = 0;
  for (const maker of makers) {
    const names = (maker.result?.files ?? []).map((f) => String(f.name ?? '').toLowerCase()).filter(Boolean);
    let score = 0;
    for (const line of lines) {
      for (const name of names) {
        const ext = name.includes('.') ? name.split('.').pop() : '';
        if (line.includes(name)) score += bad.test(line) ? 5 : 1;
        else if (ext.length > 1 && new RegExp(`\\b${ext.replace(/[^a-z0-9]/g, '')}\\b`).test(line)) score += bad.test(line) ? 3 : 0;
      }
    }
    if (score > bestScore) { best = maker; bestScore = score; }
  }
  return best;
}

/**
 * A reviewer's verdict, from what it claims and what the coordinator can check itself.
 * A review only counts as passed when every assigned artifact is covered by a matching digest
 * (or, with no artifacts to check, when the reviewer fetched a primary source), and the reviewer
 * proposed passed or passed_with_warnings. A note for the user is a finding, never a hard failure:
 * delivery is the coordinator's job, so asking the user would otherwise fail a good review.
 */
export function reviewerVerdict({ artifacts = [], checks = [], checkedArtifacts = [], sourceCheck = false, proposed = null, needsYou = '' }) {
  const failed = checks.flatMap((check, i) => (check.status === 'failed' ? [`${artifacts[i].name}: ${check.reason}`] : []));
  const covered = artifacts.every((artifact, i) => artifact.digest && checks[i]?.digest === artifact.digest && checkedArtifacts.includes(artifact.path));
  // Different models word the verdict differently ("pass_with_minor_issues", "partial", "OK"), and a
  // verdict must never be lost to a word we did not list. Read the words, strongest signal first.
  const words = String(proposed?.status ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean);
  const has = (...list) => words.some((w) => list.includes(w));
  const verdict = has('fail', 'failed', 'failing', 'reject', 'rejected', 'blocked') ? 'failed'
    : has('unverified', 'unknown', 'none') || (has('not') && has('verified', 'checked')) ? 'unverified'
    : has('partial', 'partially', 'minor', 'warning', 'warnings', 'issue', 'issues', 'caveat', 'caveats', 'partial') ? 'passed_with_warnings'
    : has('passed', 'pass', 'ok', 'okay', 'approved', 'verified', 'complete', 'completed', 'success', 'accepted') ? 'passed'
    : 'unverified';
  const findings = [...failed, ...(Array.isArray(proposed?.findings) ? proposed.findings : []).slice(0, 8).map((f) => String(f).slice(0, 300)), ...(needsYou ? [`Reviewer note: ${needsYou}`] : [])];
  const status = failed.length || verdict === 'failed' ? 'failed'
    : !verdict || !covered || (!artifacts.length && !sourceCheck) ? 'unverified'
    : verdict === 'passed' ? 'passed_with_warnings' : verdict;
  return { status, findings: findings.length ? findings : ['Reviewer completed independent checks.'] };
}
