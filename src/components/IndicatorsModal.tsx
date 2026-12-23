import { Code2, Eye, EyeOff, Plus, SlidersHorizontal, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ChartAppearanceConfig, ChartIndicatorInstance } from '../types/trading';

interface IndicatorsModalProps {
  isOpen: boolean;
  initialTab?: 'studies' | 'appearance';
  indicators: ChartIndicatorInstance[];
  appearance: ChartAppearanceConfig;
  onClose: () => void;
  onAddIndicator: (ind: ChartIndicatorInstance) => void;
  onToggleIndicator: (id: string) => void;
  onRemoveIndicator: (id: string) => void;
  onUpdateAppearance: (next: ChartAppearanceConfig) => void;
  onOpenPineEditor: () => void;
}

const PRESET_STUDIES: Array<{
  type: ChartIndicatorInstance['type'];
  name: string;
  desc: string;
  defaultPeriod: number;
  defaultColor: string;
}> = [
  {
    type: 'ema',
    name: 'Moving Average Exponential (EMA)',
    desc: 'Weighted trend-following moving average',
    defaultPeriod: 20,
    defaultColor: '#38BDF8',
  },
  {
    type: 'sma',
    name: 'Simple Moving Average (SMA)',
    desc: 'Equal-weighted moving average benchmark',
    defaultPeriod: 50,
    defaultColor: '#F59E0B',
  },
  {
    type: 'bb',
    name: 'Bollinger Bands (BB)',
    desc: 'Volatility envelope (+/- 2 StdDev around SMA)',
    defaultPeriod: 20,
    defaultColor: '#94A3B8',
  },
  {
    type: 'rsi',
    name: 'Relative Strength Index (RSI)',
    desc: 'Momentum oscillator (tracked in lower study readout)',
    defaultPeriod: 14,
    defaultColor: '#A855F7',
  },
  {
    type: 'macd',
    name: 'MACD (12, 26, 9)',
    desc: 'Trend momentum convergence/divergence study',
    defaultPeriod: 12,
    defaultColor: '#2962FF',
  },
  {
    type: 'stoch',
    name: 'Stochastic Oscillator (%K/%D)',
    desc: 'Overbought/oversold momentum oscillator readout',
    defaultPeriod: 14,
    defaultColor: '#F97316',
  },
  {
    type: 'supertrend',
    name: 'Supertrend (ATR Trend)',
    desc: 'Volatility-adjusted trailing trend overlay',
    defaultPeriod: 10,
    defaultColor: '#089981',
  },
  {
    type: 'vwap',
    name: 'Volume Weighted Average Price (VWAP)',
    desc: 'Intraday fair-value benchmark line',
    defaultPeriod: 20,
    defaultColor: '#7C3AED',
  },
];

export function IndicatorsModal({
  isOpen,
  initialTab = 'studies',
  indicators,
  appearance,
  onClose,
  onAddIndicator,
  onToggleIndicator,
  onRemoveIndicator,
  onUpdateAppearance,
  onOpenPineEditor,
}: IndicatorsModalProps) {
  const [tab, setTab] = useState<'studies' | 'appearance'>(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab, isOpen]);
  const [customPeriod, setCustomPeriod] = useState(20);
  const [customColor, setCustomColor] = useState('#38BDF8');

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl bg-white dark:bg-[#1E222D] border border-slate-200 dark:border-[#2A2E39] rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-[#2A2E39] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#2962FF]" />
            <span className="text-sm font-semibold text-slate-900 dark:text-white">
              Indicators, Metrics & Chart Settings
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded text-slate-500 dark:text-[#787B86] hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="px-4 py-2 border-b border-slate-200 dark:border-[#2A2E39] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setTab('studies')}
              className={`px-3 py-1 text-xs font-medium rounded whitespace-nowrap ${
                tab === 'studies'
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:bg-slate-100 dark:hover:bg-[#2A2E39]'
              }`}
            >
              Technical Studies ({indicators.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('appearance')}
              className={`px-3 py-1 text-xs font-medium rounded whitespace-nowrap ${
                tab === 'appearance'
                  ? 'bg-[#2962FF] text-white'
                  : 'text-slate-600 dark:text-[#B2B5BE] hover:bg-slate-100 dark:hover:bg-[#2A2E39]'
              }`}
            >
              Chart Appearance
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenPineEditor();
            }}
            className="px-2.5 py-1 text-xs rounded border border-slate-300 dark:border-[#363A45] text-slate-700 dark:text-[#D1D4DC] hover:border-[#2962FF] hover:text-[#2962FF] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Code2 className="w-3.5 h-3.5" />
            Pine Editor Study
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {tab === 'studies' ? (
            <>
              {/* Period / Color Configurator */}
              <div className="p-3 rounded border border-slate-200 dark:border-[#2A2E39] bg-slate-50 dark:bg-[#131722] flex flex-wrap items-center gap-4 text-xs">
                <label className="flex items-center gap-2">
                  <span className="text-slate-600 dark:text-[#B2B5BE]">Length / Period:</span>
                  <input
                    type="number"
                    min={2}
                    max={200}
                    value={customPeriod}
                    onChange={(e) => setCustomPeriod(Number(e.target.value) || 20)}
                    className="w-20 px-2 py-1 rounded border border-slate-300 dark:border-[#2A2E39] bg-white dark:bg-[#1E222D] text-slate-900 dark:text-white font-mono tabular-nums"
                  />
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-slate-600 dark:text-[#B2B5BE]">Plot Color:</span>
                  <input
                    type="color"
                    value={customColor}
                    onChange={(e) => setCustomColor(e.target.value)}
                    className="w-7 h-7 rounded border border-slate-300 dark:border-[#2A2E39] cursor-pointer bg-transparent"
                  />
                </label>
              </div>

              {/* Addable Built-in Studies */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
                  Built-In Indicators
                </div>
                <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] rounded">
                  {PRESET_STUDIES.map((st) => (
                    <div
                      key={st.type}
                      className="px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-[#262B38]"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-white">
                          {st.name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-[#787B86]">
                          {st.desc}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onAddIndicator({
                            id: `ind-${st.type}-${Date.now()}`,
                            type: st.type,
                            label: `${st.type.toUpperCase()}(${customPeriod || st.defaultPeriod})`,
                            period: customPeriod || st.defaultPeriod,
                            color: customColor || st.defaultColor,
                            visible: true,
                          })
                        }
                        className="px-2.5 py-1 text-xs rounded bg-[#2962FF] hover:bg-[#1E53E5] text-white flex items-center gap-1 whitespace-nowrap shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Add
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              {/* Active Studies on Chart */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-mono uppercase text-slate-500 dark:text-[#787B86]">
                  Active Chart Studies
                </div>
                {indicators.length === 0 ? (
                  <div className="p-4 text-center text-xs text-slate-500 dark:text-[#787B86] border border-dashed border-slate-300 dark:border-[#2A2E39] rounded">
                    No custom indicators added. Active strategy overlays still plot automatically.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] rounded">
                    {indicators.map((ind) => (
                      <div
                        key={ind.id}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-3 h-3 rounded-sm shrink-0"
                            style={{ backgroundColor: ind.color }}
                          />
                          <span className="font-mono font-medium text-slate-900 dark:text-white">
                            {ind.label}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onToggleIndicator(ind.id)}
                            title={ind.visible ? 'Hide study' : 'Show study'}
                            className="p-1.5 rounded border border-slate-200 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE] hover:text-[#2962FF]"
                          >
                            {ind.visible ? (
                              <Eye className="w-3.5 h-3.5" />
                            ) : (
                              <EyeOff className="w-3.5 h-3.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveIndicator(ind.id)}
                            title="Remove study"
                            className="p-1.5 rounded border border-slate-200 dark:border-[#2A2E39] text-slate-600 dark:text-[#B2B5BE] hover:text-[#F23645]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-4">
                <label className="p-3 rounded border border-slate-200 dark:border-[#2A2E39] flex items-center justify-between">
                  <span className="font-medium text-slate-900 dark:text-white">Bullish Candle Color</span>
                  <input
                    type="color"
                    value={appearance.upColor}
                    onChange={(e) =>
                      onUpdateAppearance({ ...appearance, upColor: e.target.value })
                    }
                    className="w-8 h-7 rounded border border-slate-300 dark:border-[#2A2E39] bg-transparent cursor-pointer"
                  />
                </label>

                <label className="p-3 rounded border border-slate-200 dark:border-[#2A2E39] flex items-center justify-between">
                  <span className="font-medium text-slate-900 dark:text-white">Bearish Candle Color</span>
                  <input
                    type="color"
                    value={appearance.downColor}
                    onChange={(e) =>
                      onUpdateAppearance({ ...appearance, downColor: e.target.value })
                    }
                    className="w-8 h-7 rounded border border-slate-300 dark:border-[#2A2E39] bg-transparent cursor-pointer"
                  />
                </label>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-[#2A2E39] border border-slate-200 dark:border-[#2A2E39] rounded">
                <label className="px-3.5 py-2.5 flex items-center justify-between cursor-pointer">
                  <span className="text-slate-800 dark:text-[#D1D4DC] font-medium">
                    Show All Gridlines (Vertical + Horizontal)
                  </span>
                  <input
                    type="checkbox"
                    checked={
                      (appearance.showVertGrid ?? appearance.showGrid) &&
                      (appearance.showHorzGrid ?? appearance.showGrid)
                    }
                    onChange={(e) => {
                      const val = e.target.checked;
                      onUpdateAppearance({
                        ...appearance,
                        showGrid: val,
                        showVertGrid: val,
                        showHorzGrid: val,
                      });
                    }}
                    className="rounded border-slate-300 text-[#2962FF] focus:ring-[#2962FF]"
                  />
                </label>

                <label className="px-3.5 py-2.5 flex items-center justify-between cursor-pointer">
                  <span className="text-slate-800 dark:text-[#D1D4DC]">Show Vertical Gridlines</span>
                  <input
                    type="checkbox"
                    checked={appearance.showVertGrid ?? appearance.showGrid}
                    onChange={(e) => {
                      const nextVert = e.target.checked;
                      const nextHorz = appearance.showHorzGrid ?? appearance.showGrid;
                      onUpdateAppearance({
                        ...appearance,
                        showVertGrid: nextVert,
                        showHorzGrid: nextHorz,
                        showGrid: nextVert || nextHorz,
                      });
                    }}
                    className="rounded border-slate-300 text-[#2962FF] focus:ring-[#2962FF]"
                  />
                </label>

                <label className="px-3.5 py-2.5 flex items-center justify-between cursor-pointer">
                  <span className="text-slate-800 dark:text-[#D1D4DC]">Show Horizontal Gridlines</span>
                  <input
                    type="checkbox"
                    checked={appearance.showHorzGrid ?? appearance.showGrid}
                    onChange={(e) => {
                      const nextHorz = e.target.checked;
                      const nextVert = appearance.showVertGrid ?? appearance.showGrid;
                      onUpdateAppearance({
                        ...appearance,
                        showVertGrid: nextVert,
                        showHorzGrid: nextHorz,
                        showGrid: nextVert || nextHorz,
                      });
                    }}
                    className="rounded border-slate-300 text-[#2962FF] focus:ring-[#2962FF]"
                  />
                </label>

                {(
                  [
                    ['showVolume', 'Show Volume Histogram'],
                    ['showSessionMarkers', 'Mark Market Sessions (Asian / London / NY)'],
                    ['showWatermark', 'Show Symbol Watermark'],
                  ] as const
                ).map(([key, label]) => (
                  <label
                    key={key}
                    className="px-3.5 py-2.5 flex items-center justify-between cursor-pointer"
                  >
                    <span className="text-slate-800 dark:text-[#D1D4DC]">{label}</span>
                    <input
                      type="checkbox"
                      checked={Boolean(appearance[key])}
                      onChange={(e) =>
                        onUpdateAppearance({ ...appearance, [key]: e.target.checked })
                      }
                      className="rounded border-slate-300 text-[#2962FF] focus:ring-[#2962FF]"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
