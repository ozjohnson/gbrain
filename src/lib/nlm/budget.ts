import type { BrainEngine } from '../../core/engine.ts';
import { BudgetLedger } from '../../core/enrichment/budget.ts';

export type BudgetPool = 'user-interactive' | 'scheduled-refresh' | 'studio-adhoc' | 'reserve' | 'poll';

export const NLM_BUDGET_POOLS: Record<BudgetPool, number> = {
  'user-interactive': 20,
  'scheduled-refresh': 20,
  'studio-adhoc': 5,
  'reserve': 5,
  'poll': 1000, // High ceiling for cheap polls
};

export const NLM_DAILY_CEILING = 50;

/**
 * Reserves a unit from the specified pool.
 * Returns a reservation ID (token) on success, null on failure.
 */
export async function reserveBudget(engine: BrainEngine, pool: BudgetPool, units: number = 1): Promise<string | null> {
  const ledger = new BudgetLedger(engine);
  const cap = NLM_BUDGET_POOLS[pool];
  
  const res = await ledger.reserve({
    scope: 'notebooklm',
    resolverId: pool,
    estimateUsd: units, // 1 unit = $1.00 for tracking
    capUsd: cap,
    ttlSeconds: 300, // 5 minutes TTL
  });

  if (res.kind === 'held') {
    return res.reservationId;
  }
  
  console.warn(`[NLM Budget] ${pool} exhausted: ${res.reason}`);
  return null;
}

/**
 * Commits the reserved budget after successful dispatch.
 */
export async function commitBudget(engine: BrainEngine, reservationId: string, units: number = 1): Promise<void> {
  const ledger = new BudgetLedger(engine);
  await ledger.commit(reservationId, units);
}

/**
 * Refunds the reserved budget if dispatch fails.
 */
export async function refundBudget(engine: BrainEngine, reservationId: string): Promise<void> {
  const ledger = new BudgetLedger(engine);
  await ledger.rollback(reservationId);
}
