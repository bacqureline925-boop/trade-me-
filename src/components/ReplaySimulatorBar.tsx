import {
  BarChart3,
  CheckCircle2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  X,
} from 'lucide-react';
import type { OHLCVBar, ReplayTrade } from '../types/trading';

interface ReplaySimulatorBarProps {
  mode: 'idle' | 'selecting' | 'playing';
  isPlaying: boolean;
  speed: number;
  currentBar: OHLCVBar | null;
  currentIndex: number;
  totalBars: number;
  replayTrades: ReplayTrade[];
  replayEquity: number;
  startingCapital: number;
  timeframeLabel?: string;
  onChangeStartingCapital: (amount: number) => void;
  onJumpPreset: (barsFromEnd: number) => void;
  onScrubIndex?: (index: number) => void;
  onTogglePlay: () => void;
  onStepForward: () => void;
  onChangeSpeed: (speed: number) => void;
  onCloseOpenReplayTrade: () => void;
  onResetReplay: () => void;
  onFinishReplay: () => void;
  onExitReplay: () => void;
  onOpenTradePanel: () => void;
  aiStatusText?: string | null;
  aiFocusedControl?: 'period_selector' | 'step_btn' | null;
  onStopAiReplay?: () => void;
}

const QUICK_BALANCES = [50, 100, 200, 500, 1000, 10000];

export function ReplaySimulatorBar({
  mode,
  isPlaying,
  speed,
  currentBar,
  currentIndex,
  totalBars,
  replayTrades,
  replayEquity,
  startingCapital,
  timeframeLabel,
  onChangeStartingCapital,
  onJumpPreset,
  onScrubIndex,
  onTogglePlay,
  onStepForward,
  onChangeSpeed,
  onCloseOpenReplayTrade,
  onResetReplay,
  onFinishReplay,
  onExitReplay,
  onOpenTradePanel,
  aiStatusText = null,
  aiFocusedControl = null,
  onStopAiReplay,
}: ReplaySimulatorBarProps) {
  if (mode === 'idle') return null;

  const openTrade = replayTrades.find((t) => t.status === 'OPEN') ?? null;
  const closedTrades = replayTrades.filter((t) => t.status === 'CLOSED');
  const unrealizedPnl =
    openTrade && currentBar
      ? Number(
          (
            (openTrade.side === 'LONG'
              ? currentBar.close - openTrade.entryPrice
              : openTrade.entryPrice - currentBar.close) * openTrade.quantity
          ).toFixed(2),
        )
      : 0;

  if (mode === 'selecting') {
    return (
      <div className="pointer-events-auto absolute top-11 left-1/2 -translate-x-1/2 z-40 w-[95%] sm:w-auto max-w-[96%] bg-white/95 dark:bg-[#1E222D]/95 backdrop-blur border border-[#E0E3EB] dark:border-[#2A2E39] shadow-lg rounded-lg px-3 py-2 flex flex-col gap-2 text-xs">
        {aiStatusText && (
          <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#2962FF]/10 border border-[#2962FF]/30 text-[11px] font-medium text-[#2962FF]">
            <span>{aiStatusText}</span>
            {onStopAiReplay && (
              <button
                type="button"
                onClick={onStopAiReplay}
                className="text-[10.5px] font-semibold underline hover:text-[#1E53E5] whitespace-nowrap"
              >
                Stop AI
              </button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          <span className="font-medium text-[#131722] dark:text-white whitespace-nowrap">
            Click a candle to start replay
          </span>
          <div
            className={`flex items-center gap-1 sm:border-l sm:border-[#E0E3EB] dark:sm:border-[#2A2E39] sm:pl-2.5 rounded transition-all ${
              aiFocusedControl === 'period_selector' ? 'ring-2 ring-[#2962FF] bg-[#2962FF]/10 px-1 py-0.5' : ''
            }`}
          >
            {[
              ['1W', 168],
              ['2W', 336],
              ['1M', 720],
              ['2M', Math.max(20, totalBars - 20)],
            ].map(([label, offset]) => (
              <button
                key={String(label)}
                type="button"
                onClick={() => onJumpPreset(Number(offset))}
                className="px-2 py-1 rounded text-[11px] font-medium bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#131722] dark:text-white hover:bg-[#2962FF] hover:text-white transition-colors whitespace-nowrap"
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onExitReplay}
            title="Exit Replay"
            className="ml-auto p-1 rounded text-[#787B86] hover:text-[#F23645]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Starting Fictional Practice Balance Picker */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[#E0E3EB] dark:border-[#2A2E39] pt-1.5">
          <span className="text-[11px] text-[#787B86] whitespace-nowrap">Starting Balance:</span>
          {QUICK_BALANCES.map((amt) => (
            <button
              key={amt}
              type="button"
              onClick={() => onChangeStartingCapital(amt)}
              className={`px-2 py-0.5 rounded font-mono text-[11px] transition-colors ${
                startingCapital === amt
                  ? 'bg-[#2962FF] text-white font-semibold'
                  : 'bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#131722] dark:text-[#D1D4DC] hover:bg-[#E0E3EB] dark:hover:bg-[#363A45]'
              }`}
            >
              ${amt >= 1000 ? `${amt / 1000}k` : amt}
            </button>
          ))}
          <div className="flex items-center gap-1">
            <span className="text-[11px] text-[#787B86] font-mono">$</span>
            <input
              type="number"
              min={10}
              step="10"
              aria-label="Custom fictional starting balance"
              value={startingCapital}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 10) onChangeStartingCapital(v);
              }}
              className="w-20 h-6 px-1.5 rounded border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#131722] font-mono tabular-nums text-[11px] text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
            />
          </div>
        </div>
      </div>
    );
  }

  const netLiveEquity = replayEquity + unrealizedPnl;
  const totalNetPnl = netLiveEquity - startingCapital;
  const barDateLabel = currentBar
    ? new Date(currentBar.time * 1000).toISOString().slice(5, 16).replace('T', ' ')
    : '';

  return (
    <div className="pointer-events-auto absolute bottom-10 left-1/2 -translate-x-1/2 z-40 w-[95%] sm:w-auto max-w-[96%] bg-white/95 dark:bg-[#1E222D]/95 backdrop-blur border border-[#E0E3EB] dark:border-[#2A2E39] shadow-xl rounded-lg px-2.5 py-2 flex flex-col gap-1.5 text-xs">
      {aiStatusText && (
        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-[#2962FF]/10 border border-[#2962FF]/30 text-[11px] font-medium text-[#2962FF]">
          <span className="truncate">{aiStatusText}</span>
          {onStopAiReplay && (
            <button
              type="button"
              onClick={onStopAiReplay}
              className="text-[10.5px] font-semibold underline hover:text-[#1E53E5] shrink-0"
            >
              Stop AI
            </button>
          )}
        </div>
      )}
      {/* Timeline Scrubber synced to active timeframe */}
      {onScrubIndex && totalBars > 2 && (
        <div className="flex items-center gap-2 px-0.5">
          <input
            type="range"
            min={Math.min(10, totalBars - 1)}
            max={Math.max(10, totalBars - 1)}
            value={Math.max(0, Math.min(totalBars - 1, currentIndex))}
            onChange={(e) => onScrubIndex(Number(e.target.value))}
            aria-label="Replay timeline scrubber"
            className="h-1 flex-1 accent-[#2962FF] cursor-pointer"
          />
          <span className="font-mono tabular-nums text-[10px] text-[#787B86] whitespace-nowrap">
            {timeframeLabel ? `${timeframeLabel.toUpperCase()} · ` : ''}
            {barDateLabel} · {currentIndex + 1}/{totalBars}
          </span>
        </div>
      )}

      {/* Playback Controls, Balance/P&L, Finish Report (No inline Buy/Sell buttons) */}
      <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onTogglePlay}
            title={isPlaying ? 'Pause' : 'Play'}
            className="w-7 h-7 rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white flex items-center justify-center shrink-0"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onStepForward}
            disabled={currentIndex >= totalBars - 1}
            title="Step forward 1 candle"
            className={`w-7 h-7 rounded border flex items-center justify-center shrink-0 transition-all disabled:opacity-40 ${
              aiFocusedControl === 'step_btn'
                ? 'border-[#2962FF] bg-[#2962FF] text-white ring-2 ring-[#2962FF]/40'
                : 'border-[#E0E3EB] dark:border-[#2A2E39] text-[#131722] dark:text-white hover:bg-[#F0F3FA] dark:hover:bg-[#2A2E39]'
            }`}
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onResetReplay}
            title="Choose new start candle"
            className="w-7 h-7 rounded border border-[#E0E3EB] dark:border-[#2A2E39] text-[#787B86] hover:text-[#131722] dark:hover:text-white flex items-center justify-center shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        <select
          aria-label="Replay pace"
          value={speed}
          onChange={(e) => onChangeSpeed(Number(e.target.value))}
          className="h-7 rounded border border-[#E0E3EB] dark:border-[#2A2E39] bg-white dark:bg-[#131722] px-1.5 font-mono text-[11px] text-[#131722] dark:text-white focus:outline-none focus:border-[#2962FF]"
        >
          {[
            { value: 0.25, label: '0.25x · 4.8s' },
            { value: 0.5, label: '0.5x · 2.4s' },
            { value: 1, label: '1x · 1.2s' },
            { value: 2, label: '2x · 0.6s' },
            { value: 4, label: '4x · 0.3s' },
            { value: 8, label: '8x · 0.15s' },
          ].map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>

        {openTrade ? (
          <button
            type="button"
            onClick={onCloseOpenReplayTrade}
            className="h-7 px-2.5 rounded bg-[#131722] dark:bg-white text-white dark:text-[#131722] font-mono text-[11px] font-medium whitespace-nowrap"
          >
            Close {openTrade.side} ({unrealizedPnl >= 0 ? '+' : ''}${unrealizedPnl.toFixed(2)})
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenTradePanel}
            className="h-7 px-2.5 rounded border border-[#E0E3EB] dark:border-[#2A2E39] text-[#131722] dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] text-[11px] font-medium whitespace-nowrap transition-colors"
          >
            Trade panel →
          </button>
        )}

        <div className="flex items-center gap-2 border-l border-[#E0E3EB] dark:border-[#2A2E39] pl-2 font-mono tabular-nums text-[11px]">
          <span className="hidden sm:inline text-[#787B86]">
            ${netLiveEquity.toFixed(0)}
          </span>
          <span className={totalNetPnl >= 0 ? 'text-[#089981] font-semibold' : 'text-[#F23645] font-semibold'}>
            {totalNetPnl >= 0 ? '+' : ''}${totalNetPnl.toFixed(2)}
          </span>
          <span className="hidden md:inline text-[#787B86]">{closedTrades.length}T</span>
          <button
            type="button"
            onClick={onFinishReplay}
            className="h-7 px-2 rounded bg-[#F0F3FA] dark:bg-[#2A2E39] text-[#2962FF] hover:bg-[#2962FF] hover:text-white font-sans font-medium flex items-center gap-1 whitespace-nowrap transition-colors"
            title="Finish session and view full results"
          >
            {closedTrades.length > 0 ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <BarChart3 className="w-3.5 h-3.5" />
            )}
            Finish
          </button>
          <button
            type="button"
            onClick={onExitReplay}
            title="Exit Replay"
            className="p-0.5 text-[#787B86] hover:text-[#F23645]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
