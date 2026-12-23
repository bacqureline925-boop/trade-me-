import type {
  BacktestResult,
  BehaviorObservation,
  BehaviorProposal,
  TradeRecord,
  TraderBehaviorProfile,
  TraderBehaviorReport,
  TradingSessionId,
  TradingSettings,
  TradingStrategy,
} from '../src/types/trading';

export function analyzeTraderBehavior(input: {
  trades: TradeRecord[];
  backtests: BacktestResult[];
  settings: TradingSettings;
  activeStrategy: TradingStrategy | null;
  profile: TraderBehaviorProfile;
}): TraderBehaviorReport {
  const { trades, settings, activeStrategy, profile } = input;
  const dismissed = new Set(profile.dismissedKeys || []);

  if (!profile.retentionEnabled) {
    return {
      retentionEnabled: false,
      totalAnalyzedTrades: 0,
      detectedStyle: 'Adaptive Learning Paused by User',
      trendAlignmentRatePct: 0,
      avgPlannedRr: 0,
      prematureExitRatePct: 0,
      overtradingDaysCount: 0,
      sessionWinRates: {
        asian: { trades: 0, winRate: 0, pnl: 0 },
        london: { trades: 0, winRate: 0, pnl: 0 },
        new_york: { trades: 0, winRate: 0, pnl: 0 },
        off_hours: { trades: 0, winRate: 0, pnl: 0 },
      },
      observations: [],
      recommendedAdjustments: [],
    };
  }

  const total = trades.length;
  const closed = trades.filter((t) => t.status === 'CLOSED');

  // 1. Trend Alignment
  let trendAlignedCount = 0;
  let counterTrendLosses = 0;
  let counterTrendCount = 0;
  for (const t of trades) {
    const trendTxt = (t.rationale?.prevailingTrend || '').toLowerCase();
    const isUp = trendTxt.includes('uptrend') || trendTxt.includes('bullish');
    const isDown = trendTxt.includes('downtrend') || trendTxt.includes('bearish');
    const aligned = (t.side === 'LONG' && isUp) || (t.side === 'SHORT' && isDown);
    const counter = (t.side === 'LONG' && isDown) || (t.side === 'SHORT' && isUp);
    if (aligned) trendAlignedCount++;
    if (counter) {
      counterTrendCount++;
      if (t.status === 'CLOSED' && t.pnl < 0) counterTrendLosses++;
    }
  }
  const trendAlignmentRatePct = total > 0 ? Number(((trendAlignedCount / total) * 100).toFixed(1)) : 100;

  // 2. Planned R:R & Premature Exit Rate
  const plannedRrs: number[] = [];
  let prematureWins = 0;
  let closedWins = 0;
  for (const t of trades) {
    const risk = Math.abs(t.entryPrice - t.stopLoss);
    const reward = Math.abs(t.takeProfit - t.entryPrice);
    if (risk > 0 && reward > 0) {
      plannedRrs.push(reward / risk);
    }
    if (t.status === 'CLOSED' && t.pnl > 0) {
      closedWins++;
      const realizedReward = Math.abs(t.exitPrice - t.entryPrice);
      if (reward > 0 && realizedReward < reward * 0.45) {
        prematureWins++;
      }
    }
  }
  const avgPlannedRr =
    plannedRrs.length > 0
      ? Number((plannedRrs.reduce((a, b) => a + b, 0) / plannedRrs.length).toFixed(2))
      : activeStrategy?.params.takeProfitRr ?? 2.0;
  const prematureExitRatePct =
    closedWins > 0 ? Number(((prematureWins / closedWins) * 100).toFixed(1)) : 0;

  // 3. Daily frequency & overtrading days
  const byDay = new Map<string, TradeRecord[]>();
  for (const t of trades) {
    const list = byDay.get(t.tradeDate) || [];
    list.push(t);
    byDay.set(t.tradeDate, list);
  }
  let overtradingDaysCount = 0;
  for (const [, dayTrades] of byDay) {
    if (dayTrades.length > settings.maxTradesPerDay) overtradingDaysCount++;
  }

  // 4. Session breakdown
  const calcSession = (sid: TradingSessionId | 'off_hours') => {
    const sub = closed.filter((t) => t.session === sid);
    const allSub = trades.filter((t) => t.session === sid);
    const wins = sub.filter((t) => t.pnl > 0).length;
    const pnl = Number(sub.reduce((s, t) => s + t.pnl, 0).toFixed(2));
    return {
      trades: allSub.length,
      winRate: sub.length > 0 ? Number(((wins / sub.length) * 100).toFixed(1)) : 0,
      pnl,
    };
  };

  const sessionWinRates = {
    asian: calcSession('asian'),
    london: calcSession('london'),
    new_york: calcSession('new_york'),
    off_hours: calcSession('off_hours'),
  };

  // 5. Build observations distinguishing genuine patterns vs short-term fluctuations
  const observations: BehaviorObservation[] = [];
  const recommendedAdjustments: Array<Omit<BehaviorProposal, 'id' | 'ownerId' | 'status' | 'createdAt'>> = [];

  if (total === 0) {
    observations.push({
      key: 'baseline_calibration',
      category: 'habit',
      maturity: 'short_term_observation',
      title: 'Baseline Profile Initialized',
      detail: `Calibrated to your ${settings.tradingFrequency} cadence (max ${settings.maxTradesPerDay}/day, ${settings.riskPerTradePct}% risk, ${settings.activeSessions.join('/')} sessions). Execute or close trades to unlock behavioral pattern tracking.`,
      sampleSize: 0,
      metricValue: `${settings.maxTradesPerDay}/day cap`,
    });
  } else {
    // Trend alignment check
    if (counterTrendCount >= 2 && counterTrendLosses >= Math.ceil(counterTrendCount * 0.5)) {
      const obs: BehaviorObservation = {
        key: 'counter_trend_entries',
        category: 'weakness',
        maturity: counterTrendCount >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: 'Counter-Trend Entry Friction',
        detail: `${counterTrendCount} of ${total} trades entered against the prevailing 2-month trend (${counterTrendLosses} closed at a loss).`,
        sampleSize: counterTrendCount,
        metricValue: `${trendAlignmentRatePct}% aligned`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);

      if (activeStrategy && activeStrategy.params.rsiOverbought > 68) {
        recommendedAdjustments.push({
          agentRole: 'performance_coach',
          title: 'Tighten Trend-Confirmation Threshold',
          rationale: `Performance Coach detected repeated counter-trend entries (${counterTrendCount} instances). Tightening RSI exhaustion bounds and requiring trend alignment reduces counter-trend drawdowns.`,
          targetScope: 'strategy_params',
          patch: {
            rsiOverbought: 68,
            rsiOversold: 32,
          },
        });
      }
    } else if (trendAlignedCount >= 2 && trendAlignmentRatePct >= 75) {
      const obs: BehaviorObservation = {
        key: 'strong_trend_discipline',
        category: 'strength',
        maturity: total >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: 'High Trend-Alignment Discipline',
        detail: `${trendAlignmentRatePct}% of your trades aligned with the primary 2-month trend structure.`,
        sampleSize: total,
        metricValue: `${trendAlignmentRatePct}% aligned`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);
    }

    // Premature exit habit
    if (prematureWins >= 2 && prematureExitRatePct >= 40) {
      const obs: BehaviorObservation = {
        key: 'premature_profit_taking',
        category: 'weakness',
        maturity: closedWins >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: 'Early Winner Exits (<45% of Planned TP)',
        detail: `${prematureWins} of ${closedWins} winning trades were closed before reaching half of their planned take-profit target, capping expectancy.`,
        sampleSize: closedWins,
        metricValue: `${prematureExitRatePct}% early exits`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);

      if (activeStrategy && activeStrategy.params.takeProfitRr > 1.8) {
        recommendedAdjustments.push({
          agentRole: 'risk_manager',
          title: 'Adjust Target to Realistic 1.8R Scale-Out',
          rationale: `Because ${prematureExitRatePct}% of winners are exited early, locking in a 1.8R primary target matches your actual holding behavior while protecting expectancy.`,
          targetScope: 'strategy_params',
          patch: {
            takeProfitRr: 1.8,
          },
        });
      }
    }

    // Overtrading / daily cap adherence
    if (overtradingDaysCount > 0) {
      const obs: BehaviorObservation = {
        key: 'daily_cap_breach',
        category: 'weakness',
        maturity: overtradingDaysCount >= 2 ? 'confirmed_pattern' : 'short_term_observation',
        title: 'Overtrading Beyond Daily Cap',
        detail: `Exceeded your ${settings.maxTradesPerDay} trades/day target on ${overtradingDaysCount} trading day(s).`,
        sampleSize: overtradingDaysCount,
        metricValue: `${overtradingDaysCount} day(s)`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);
    }

    // Session edge comparison
    const bestSession = (['asian', 'london', 'new_york'] as TradingSessionId[])
      .map((s) => ({ id: s, ...sessionWinRates[s] }))
      .filter((s) => s.trades >= 2)
      .sort((a, b) => b.pnl - a.pnl)[0];
    const worstSession = (['asian', 'london', 'new_york'] as TradingSessionId[])
      .map((s) => ({ id: s, ...sessionWinRates[s] }))
      .filter((s) => s.trades >= 2 && s.pnl < 0)
      .sort((a, b) => a.pnl - b.pnl)[0];

    if (bestSession && bestSession.pnl > 0) {
      const obs: BehaviorObservation = {
        key: `session_strength_${bestSession.id}`,
        category: 'strength',
        maturity: bestSession.trades >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: `Strong Edge in ${bestSession.id.replace('_', ' ').toUpperCase()} Session`,
        detail: `${bestSession.winRate}% win rate and +$${bestSession.pnl} realized PnL across ${bestSession.trades} trades in this window.`,
        sampleSize: bestSession.trades,
        metricValue: `${bestSession.winRate}% WR`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);
    }

    if (worstSession && settings.activeSessions.includes(worstSession.id) && settings.activeSessions.length > 1) {
      const obs: BehaviorObservation = {
        key: `session_drag_${worstSession.id}`,
        category: 'weakness',
        maturity: worstSession.trades >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: `Negative Expectancy in ${worstSession.id.replace('_', ' ').toUpperCase()} Session`,
        detail: `-$${Math.abs(worstSession.pnl)} realized loss across ${worstSession.trades} trades (${worstSession.winRate}% win rate).`,
        sampleSize: worstSession.trades,
        metricValue: `-$${Math.abs(worstSession.pnl)}`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);

      recommendedAdjustments.push({
        agentRole: 'market_researcher',
        title: `Pause ${worstSession.id.replace('_', ' ').toUpperCase()} Session Executions`,
        rationale: `Your historical execution edge is negative in ${worstSession.id.replace('_', ' ')} (${worstSession.winRate}% win rate). Removing it from active sessions focuses capital on your higher-performing hours.`,
        targetScope: 'trading_settings',
        patch: {
          activeSessions: settings.activeSessions.filter((s) => s !== worstSession.id),
          enforceSessionSchedule: true,
        },
      });
    }

    // Risk-reward discipline
    if (avgPlannedRr >= 1.8) {
      const obs: BehaviorObservation = {
        key: 'rr_structure_strength',
        category: 'strength',
        maturity: total >= 4 ? 'confirmed_pattern' : 'short_term_observation',
        title: 'Positive Asymmetric Risk-Reward Framing',
        detail: `Average planned R:R across entries is ${avgPlannedRr}:1, maintaining strong upside asymmetry.`,
        sampleSize: total,
        metricValue: `${avgPlannedRr}:1 R:R`,
      };
      if (!dismissed.has(obs.key)) observations.push(obs);
    }
  }

  let detectedStyle = `${settings.tradingFrequency.toUpperCase()} Trader`;
  if (total >= 3) {
    detectedStyle =
      trendAlignmentRatePct >= 70
        ? `Trend-Aligned ${settings.tradingFrequency} Trader`
        : prematureExitRatePct >= 45
          ? `Active Early-Exit ${settings.tradingFrequency} Trader`
          : `Adaptive ${settings.tradingFrequency} Trader`;
  }

  return {
    retentionEnabled: true,
    totalAnalyzedTrades: total,
    detectedStyle,
    trendAlignmentRatePct,
    avgPlannedRr,
    prematureExitRatePct,
    overtradingDaysCount,
    sessionWinRates,
    observations,
    recommendedAdjustments,
  };
}
