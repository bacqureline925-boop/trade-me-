import type { OHLCVBar, TradingStrategy } from '../types/trading';
import {
  evaluateStrategyOnVisibleBars,
  type EvaluatedStrategySignal,
  type SignalEvaluationResult,
} from './strategyExecutor';

export type LiveReplaySignal = EvaluatedStrategySignal;

/**
 * Strictly causal strategy evaluator for live Bar Replay.
 * Delegates directly to the shared isomorphic rule executor so replay
 * executes the EXACT same rules extracted from the uploaded document/video
 * as the backtesting engine — zero generic rule substitution, zero lookahead bias.
 */
export function evaluateCausalReplaySignal(
  visibleBars: OHLCVBar[],
  strategy: TradingStrategy | null,
): SignalEvaluationResult {
  return evaluateStrategyOnVisibleBars(visibleBars, strategy);
}
