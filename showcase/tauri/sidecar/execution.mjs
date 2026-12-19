// Adaptive execution controller (P2.5): a thin budget/no-progress layer over the machinery that already
// exists — loopguard.mjs stops duplicate/no-change tool calls mid-request, recoveryJournal checkpoints, and
// gg-agent enforces maxTurns. This controller owns the *justified expansion* decision (when a task that is
// still making progress may spend past its initial budget) and completion verification, so no second loop
// guard or recovery system is created. Deterministic, no model calls.
import { LOOP_LIMIT } from './loopguard.mjs';
import { executionBudget } from './tokenbudget.mjs';

/**
 * @param {{complexity?: string, categories?: number, multiStep?: boolean, toolsPlanned?: number}} route
 * @returns controller with initial budget, recent tool outcomes and an extension decision
 */
export function createExecutionController(route = {}) {
  let budget = executionBudget(route.complexity ?? 'standard', route);
  let calls = 0, noProgress = 0, errors = 0, expanded = 0;
  let recent = [];
  return {
    budget: () => budget,
    calls: () => calls,
    /**
     * Record one finished toolcall. `changed` is the loopguard signal (result differs from that tool's last);
     * same/no-progress runs counter toward LOOP_LIMIT. The library calls shouldExpand when its
     * model-call budget is exhausted; tool outcomes are evidence, not model-call counts.
     */
    noteOutcome({ ok = true, changed = null, same = 1 } = {}) {
      calls++;
      if (!ok) errors++;
      noProgress = (!ok || changed === false || same >= LOOP_LIMIT) ? noProgress + 1 : 0;
      recent.push({ ok, changed, same });
      recent = recent.slice(-6);
      return noProgress >= LOOP_LIMIT ? 'stop_no_progress' : 'continue';
    },
    /** Expand the budget only when work is still progressing: errors not dominating and no no-progress run. */
    shouldExpand(progressing = true) {
      if (!progressing || noProgress >= LOOP_LIMIT || !recent.length) return false;
      // Require recent successful, non-repeating tool outcomes; failures and unchanged inspections alone
      // are not evidence that spending another model-call budget will help.
      const successes = recent.filter((o) => o.ok && o.changed !== false && o.same < LOOP_LIMIT).length;
      if (successes < 2 || successes <= recent.length / 2 || expanded >= 2) return false;
      expanded++;
      budget += executionBudget(route.complexity ?? 'standard', route);
      recent = [];
      return true;
    },
    /**
     * Completion verification against expected evidence: names of tools that must have succeeded.
     * `outcomes` is [{name, ok}]. Returns { complete, missing } — a claim of completion with missing
     * evidence is unverified, mirroring the swarm reviewer's rule.
     */
    verify({ expected = [], outcomes = [] } = {}) {
      const done = new Set(outcomes.filter((o) => o.ok).map((o) => o.name));
      const missing = expected.filter((n) => !done.has(n));
      return { complete: missing.length === 0, missing };
    },
    state: () => ({ budget, calls, noProgress, errors, expanded }),
  };
}

/** Batching hint (P2.5): independent read-only calls in one model turn cost one call, not many. */
export const batchable = (names = []) => {
  const READ_ONLY = new Set(['read_file', 'list_files', 'search_files', 'browser_snapshot', 'browser_get', 'list_windows', 'read_window']);
  return names.filter((n) => READ_ONLY.has(n)).length >= 2;
};
