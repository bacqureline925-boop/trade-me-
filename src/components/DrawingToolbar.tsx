import React, { useEffect, useRef, useState } from 'react';
import { ChevronRight, Trash2 } from 'lucide-react';
import type { DrawingToolType } from '../types/trading';

interface ToolOption {
  id: DrawingToolType;
  label: string;
  shortcut?: string;
  icon: React.ReactNode;
}

interface ToolGroup {
  id: string;
  defaultTool: DrawingToolType;
  options: ToolOption[];
}

interface DrawingToolbarProps {
  activeTool: DrawingToolType;
  onSelectTool: (tool: DrawingToolType) => void;
  magnetMode: boolean;
  onToggleMagnet: () => void;
  stayInDrawingMode: boolean;
  onToggleStayInDrawingMode: () => void;
  drawingsLocked: boolean;
  onToggleLockDrawings: () => void;
  drawingsHidden: boolean;
  onToggleHideDrawings: () => void;
  drawingsCount: number;
  onClearDrawings: () => void;
  darkMode: boolean;
}

/* Thin-stroke TradingView-faithful SVG icons (1.35px stroke, 24x24 viewBox) */
const iconProps = {
  width: 20,
  height: 20,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.35,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
};

const CrosshairSvg = () => (
  <svg {...iconProps}>
    <line x1="12" y1="3" x2="12" y2="9" />
    <line x1="12" y1="15" x2="12" y2="21" />
    <line x1="3" y1="12" x2="9" y2="12" />
    <line x1="15" y1="12" x2="21" y2="12" />
  </svg>
);

const TrendlineSvg = () => (
  <svg {...iconProps}>
    <line x1="6.5" y1="17.5" x2="17.5" y2="6.5" />
    <circle cx="5" cy="19" r="2" />
    <circle cx="19" cy="5" r="2" />
  </svg>
);

const RaySvg = () => (
  <svg {...iconProps}>
    <line x1="6.5" y1="17.5" x2="20" y2="4" />
    <circle cx="5" cy="19" r="2" />
    <circle cx="12" cy="12" r="1.7" />
  </svg>
);

const ExtendedSvg = () => (
  <svg {...iconProps}>
    <line x1="3" y1="21" x2="21" y2="3" />
    <circle cx="8" cy="16" r="1.8" />
    <circle cx="16" cy="8" r="1.8" />
  </svg>
);

const HorizontalSvg = () => (
  <svg {...iconProps}>
    <line x1="3" y1="12" x2="10" y2="12" />
    <line x1="14" y1="12" x2="21" y2="12" />
    <circle cx="12" cy="12" r="2" />
  </svg>
);

const HorizontalRaySvg = () => (
  <svg {...iconProps}>
    <line x1="7" y1="12" x2="21" y2="12" />
    <circle cx="5" cy="12" r="2" />
  </svg>
);

const VerticalSvg = () => (
  <svg {...iconProps}>
    <line x1="12" y1="3" x2="12" y2="10" />
    <line x1="12" y1="14" x2="12" y2="21" />
    <circle cx="12" cy="12" r="2" />
  </svg>
);

const ChannelSvg = () => (
  <svg {...iconProps}>
    <line x1="4" y1="14" x2="18" y2="5" />
    <line x1="6" y1="19" x2="20" y2="10" />
    <circle cx="6" cy="19" r="1.4" />
    <circle cx="18" cy="5" r="1.4" />
  </svg>
);

const FibSvg = () => (
  <svg {...iconProps}>
    <line x1="3" y1="6" x2="17" y2="6" />
    <line x1="3" y1="10" x2="21" y2="10" />
    <line x1="3" y1="14" x2="21" y2="14" />
    <line x1="7" y1="18" x2="21" y2="18" />
    <circle cx="19" cy="6" r="1.8" />
    <circle cx="5" cy="18" r="1.8" />
  </svg>
);

const FibExtSvg = () => (
  <svg {...iconProps}>
    <line x1="3" y1="6" x2="21" y2="6" strokeDasharray="2 2" />
    <line x1="3" y1="12" x2="21" y2="12" />
    <line x1="3" y1="18" x2="21" y2="18" />
    <path d="M5 17L11 7L16 14" />
  </svg>
);

const PatternSvg = () => (
  <svg {...iconProps}>
    <polyline points="5,18 9,7 14,13 19,6" />
    <polyline points="5,18 14,13 19,18" strokeDasharray="2 2" />
    <circle cx="5" cy="18" r="1.7" />
    <circle cx="9" cy="7" r="1.7" />
    <circle cx="14" cy="13" r="1.7" />
    <circle cx="19" cy="6" r="1.7" />
    <circle cx="19" cy="18" r="1.7" />
  </svg>
);

const LongPosSvg = () => (
  <svg {...iconProps}>
    <line x1="6.5" y1="6.5" x2="19.5" y2="6.5" />
    <line x1="6.5" y1="17.5" x2="19.5" y2="17.5" />
    <circle cx="4.8" cy="6.5" r="1.6" />
    <circle cx="4.8" cy="17.5" r="1.6" />
    <line x1="3.5" y1="12" x2="8.5" y2="12" strokeDasharray="1.8 1.8" />
    <line x1="15.5" y1="12" x2="20.5" y2="12" strokeDasharray="1.8 1.8" />
    <text
      x="12"
      y="14.2"
      textAnchor="middle"
      fontSize="7.4"
      fontWeight="600"
      fontFamily="Inter, system-ui, sans-serif"
      fill="currentColor"
      stroke="none"
    >
      L
    </text>
  </svg>
);

const ShortPosSvg = () => (
  <svg {...iconProps}>
    <line x1="6.5" y1="6.5" x2="19.5" y2="6.5" />
    <line x1="6.5" y1="17.5" x2="19.5" y2="17.5" />
    <circle cx="4.8" cy="6.5" r="1.6" />
    <circle cx="4.8" cy="17.5" r="1.6" />
    <line x1="3.5" y1="12" x2="8.5" y2="12" strokeDasharray="1.8 1.8" />
    <line x1="15.5" y1="12" x2="20.5" y2="12" strokeDasharray="1.8 1.8" />
    <text
      x="12"
      y="14.2"
      textAnchor="middle"
      fontSize="7.4"
      fontWeight="600"
      fontFamily="Inter, system-ui, sans-serif"
      fill="currentColor"
      stroke="none"
    >
      S
    </text>
  </svg>
);

const DateRangeSvg = () => (
  <svg {...iconProps}>
    <line x1="4" y1="5" x2="4" y2="19" />
    <line x1="20" y1="5" x2="20" y2="19" />
    <line x1="6" y1="12" x2="18" y2="12" />
    <polyline points="9,9 6,12 9,15" />
    <polyline points="15,9 18,12 15,15" />
  </svg>
);

const PriceRangeSvg = () => (
  <svg {...iconProps}>
    <line x1="5" y1="4" x2="19" y2="4" />
    <line x1="5" y1="20" x2="19" y2="20" />
    <line x1="12" y1="6" x2="12" y2="18" />
    <polyline points="9,9 12,6 15,9" />
    <polyline points="9,15 12,18 15,15" />
  </svg>
);

const PathSvg = () => (
  <svg {...iconProps}>
    <line x1="3" y1="11" x2="21" y2="11" strokeDasharray="2.5 2.5" />
    <path d="M4 17h6l6.5-10" />
  </svg>
);

const BrushSvg = () => (
  <svg {...iconProps}>
    <path d="M18.5 4.5a2 2 0 0 1 2.5 2.5l-4 4-2.5-2.5 4-4z" />
    <path d="M13 10.5c-2.8-1-5.2.8-5.7 3.6-.3 1.7-1.6 2.9-3.3 3.4 2.5 1.1 6.5.9 8.8-1.4 1.6-1.6 1.7-4.1.2-5.6z" />
  </svg>
);

const RectSvg = () => (
  <svg {...iconProps}>
    <rect x="4" y="6" width="16" height="12" rx="1" />
    <circle cx="4" cy="6" r="1.4" />
    <circle cx="20" cy="18" r="1.4" />
  </svg>
);

const CircleSvg = () => (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="7.5" />
    <circle cx="12" cy="12" r="1.2" />
  </svg>
);

const TextSvg = () => (
  <svg {...iconProps}>
    <path d="M6 6.5V5h12v1.5" />
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="9" y1="19" x2="15" y2="19" />
  </svg>
);

const MarkerSvg = () => (
  <svg {...iconProps}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="9.5" cy="10" r="0.8" fill="currentColor" stroke="none" />
    <circle cx="14.5" cy="10" r="0.8" fill="currentColor" stroke="none" />
    <path d="M8.8 14.3a4 4 0 0 0 6.4 0" />
  </svg>
);

const ForecastSvg = () => (
  <svg {...iconProps}>
    <line x1="5" y1="5" x2="5" y2="19" />
    <line x1="19" y1="5" x2="19" y2="19" />
    <path d="M12 7.5l1.2 3.3 3.3 1.2-3.3 1.2L12 16.5l-1.2-3.3L7.5 12l3.3-1.2L12 7.5z" />
  </svg>
);

const RulerSvg = () => (
  <svg {...iconProps}>
    <rect x="3" y="8.5" width="18" height="7" rx="1" transform="rotate(-45 12 12)" />
    <line x1="8.8" y1="12" x2="10.4" y2="13.6" />
    <line x1="11.4" y1="9.4" x2="12.7" y2="10.7" />
    <line x1="14" y1="6.8" x2="15.6" y2="8.4" />
  </svg>
);

const ZoomSvg = () => (
  <svg {...iconProps}>
    <circle cx="10.5" cy="10.5" r="6" />
    <line x1="15" y1="15" x2="20" y2="20" />
    <line x1="10.5" y1="8" x2="10.5" y2="13" />
    <line x1="8" y1="10.5" x2="13" y2="10.5" />
  </svg>
);

const MagnetSvg = () => (
  <svg {...iconProps}>
    <path d="M7 5v7a5 5 0 0 0 10 0V5" />
    <line x1="7" y1="5" x2="10" y2="5" />
    <line x1="14" y1="5" x2="17" y2="5" />
    <line x1="10" y1="5" x2="10" y2="12" />
    <line x1="14" y1="5" x2="14" y2="12" />
    <path d="M10 12a2 2 0 0 0 4 0" />
    <line x1="7" y1="8.5" x2="10" y2="8.5" />
    <line x1="14" y1="8.5" x2="17" y2="8.5" />
  </svg>
);

const StayDrawingSvg = () => (
  <svg {...iconProps}>
    <path d="M13.5 4.2l3.3 3.3L7.6 16.7H4.3v-3.3L13.5 4.2z" />
    <line x1="11.6" y1="6.1" x2="14.9" y2="9.4" />
    <rect x="13" y="14.5" width="7" height="5.5" rx="1" />
    <path d="M14.7 14.5v-1.3a1.9 1.9 0 0 1 3.7-.7" />
    <circle cx="16.5" cy="17.3" r="0.7" fill="currentColor" stroke="none" />
  </svg>
);

const LockAllSvg = ({ locked }: { locked: boolean }) => (
  <svg {...iconProps}>
    <rect x="5" y="11" width="14" height="9" rx="1.8" />
    {locked ? (
      <path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3" />
    ) : (
      <path d="M8.5 11V8a3.5 3.5 0 0 1 6.7-1.4" />
    )}
    <circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

const EyeSvg = ({ hidden }: { hidden: boolean }) => (
  <svg {...iconProps}>
    <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
    <circle cx="12" cy="12" r="2.7" />
    {hidden && <line x1="4" y1="20" x2="20" y2="4" />}
  </svg>
);

const TOOL_GROUPS: ToolGroup[] = [
  {
    id: 'cursors',
    defaultTool: 'cursor',
    options: [{ id: 'cursor', label: 'Crosshair', icon: <CrosshairSvg /> }],
  },
  {
    id: 'trendlines',
    defaultTool: 'trendline',
    options: [
      { id: 'trendline', label: 'Trend Line', shortcut: 'Alt+T', icon: <TrendlineSvg /> },
      { id: 'ray', label: 'Ray', icon: <RaySvg /> },
      { id: 'extended', label: 'Extended Line', icon: <ExtendedSvg /> },
      { id: 'horizontal', label: 'Horizontal Line', shortcut: 'Alt+H', icon: <HorizontalSvg /> },
      { id: 'horizontal_ray', label: 'Horizontal Ray', icon: <HorizontalRaySvg /> },
      { id: 'vertical', label: 'Vertical Line', shortcut: 'Alt+V', icon: <VerticalSvg /> },
      { id: 'channel', label: 'Parallel Channel', icon: <ChannelSvg /> },
    ],
  },
  {
    id: 'fib',
    defaultTool: 'fib',
    options: [
      { id: 'fib', label: 'Fib Retracement', shortcut: 'Alt+F', icon: <FibSvg /> },
      { id: 'fib_ext', label: 'Fib Extension', icon: <FibExtSvg /> },
    ],
  },
  {
    id: 'patterns',
    defaultTool: 'pattern',
    options: [{ id: 'pattern', label: 'XABCD Pattern', icon: <PatternSvg /> }],
  },
  {
    id: 'prediction',
    defaultTool: 'long_pos',
    options: [
      { id: 'long_pos', label: 'Long Position', icon: <LongPosSvg /> },
      { id: 'short_pos', label: 'Short Position', icon: <ShortPosSvg /> },
      { id: 'date_range', label: 'Date Range', icon: <DateRangeSvg /> },
      { id: 'price_range', label: 'Price Range', icon: <PriceRangeSvg /> },
    ],
  },
  {
    id: 'path',
    defaultTool: 'path',
    options: [{ id: 'path', label: 'Path / Step Line', icon: <PathSvg /> }],
  },
  {
    id: 'brush',
    defaultTool: 'brush',
    options: [
      { id: 'brush', label: 'Brush', icon: <BrushSvg /> },
      { id: 'rect', label: 'Rectangle', icon: <RectSvg /> },
      { id: 'circle', label: 'Circle / Zone', icon: <CircleSvg /> },
    ],
  },
  {
    id: 'text',
    defaultTool: 'text',
    options: [{ id: 'text', label: 'Text Annotation', icon: <TextSvg /> }],
  },
  {
    id: 'icons',
    defaultTool: 'marker',
    options: [{ id: 'marker', label: 'Marker / Icon', icon: <MarkerSvg /> }],
  },
];

export const DrawingToolbar: React.FC<DrawingToolbarProps> = ({
  activeTool,
  onSelectTool,
  magnetMode,
  onToggleMagnet,
  stayInDrawingMode,
  onToggleStayInDrawingMode,
  drawingsLocked,
  onToggleLockDrawings,
  drawingsHidden,
  onToggleHideDrawings,
  drawingsCount,
  onClearDrawings,
  darkMode,
}) => {
  const [selectedByGroup, setSelectedByGroup] = useState<Record<string, DrawingToolType>>(() =>
    Object.fromEntries(TOOL_GROUPS.map((g) => [g.id, g.defaultTool])),
  );
  const [openMenu, setOpenMenu] = useState<{ groupId: string; top: number; left: number } | null>(null);
  const asideRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const matched = TOOL_GROUPS.find((g) => g.options.some((o) => o.id === activeTool));
    if (matched) {
      setSelectedByGroup((prev) => ({ ...prev, [matched.id]: activeTool }));
    }
  }, [activeTool]);

  useEffect(() => {
    if (!openMenu) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (asideRef.current && !asideRef.current.contains(target)) {
        setOpenMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenu]);

  const btnBase = (isActive: boolean) =>
    `relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${
      isActive
        ? darkMode
          ? 'bg-[#2A2E39] text-[#2962FF]'
          : 'bg-[#F0F3FA] text-[#131722]'
        : darkMode
          ? 'text-[#B2B5BE] hover:bg-[#2A2E39] hover:text-white'
          : 'text-[#131722] hover:bg-[#F0F3FA]'
    }`;

  const dividerClass = `my-1 h-px w-5 shrink-0 ${darkMode ? 'bg-[#2A2E39]' : 'bg-[#E0E3EB]'}`;

  const activeGroup = openMenu ? TOOL_GROUPS.find((g) => g.id === openMenu.groupId) : null;

  return (
    <aside
      ref={asideRef}
      aria-label="Drawing Tools"
      className={`relative z-30 flex h-full w-11 shrink-0 flex-col items-center border-r py-1 select-none ${
        darkMode ? 'border-[#2A2E39] bg-[#131722]' : 'border-[#E0E3EB] bg-white'
      }`}
    >
      {/* Scrollable icon rail — compact vertical rhythm so all 17 icons stay visible */}
      <div className="flex w-full flex-1 flex-col items-center gap-0.5 overflow-y-auto overflow-x-hidden pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TOOL_GROUPS.map((group) => {
          const currentToolId = selectedByGroup[group.id] ?? group.defaultTool;
          const currentOption = group.options.find((o) => o.id === currentToolId) ?? group.options[0];
          const isGroupActive = group.options.some((o) => o.id === activeTool);
          const hasFlyout = group.options.length > 1;

          return (
            <div key={group.id} className="group relative flex items-center justify-center">
              <button
                type="button"
                title={currentOption.label}
                aria-label={currentOption.label}
                onClick={() => {
                  onSelectTool(currentOption.id);
                  if (hasFlyout && openMenu?.groupId === group.id) {
                    setOpenMenu(null);
                  }
                }}
                className={btnBase(isGroupActive)}
              >
                {currentOption.icon}
              </button>
              {hasFlyout && (
                <button
                  type="button"
                  aria-label={`More ${currentOption.label} tools`}
                  title="More tools"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    setOpenMenu((prev) =>
                      prev?.groupId === group.id
                        ? null
                        : { groupId: group.id, top: Math.min(rect.top - 12, window.innerHeight - 280), left: rect.right + 6 },
                    );
                  }}
                  className={`absolute -right-[3px] bottom-[2px] flex h-3 w-3 items-center justify-center rounded-sm transition-opacity ${
                    openMenu?.groupId === group.id || isGroupActive
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100'
                  } ${darkMode ? 'text-[#787B86] hover:text-white' : 'text-[#787B86] hover:text-[#131722]'}`}
                >
                  <ChevronRight className="h-2.5 w-2.5 stroke-[2]" />
                </button>
              )}
            </div>
          );
        })}

        <div className={dividerClass} />

        {/* Utility / Measurement section */}
        <button
          type="button"
          title="Forecast / Range Marker"
          aria-label="Forecast Range Marker"
          onClick={() => onSelectTool('date_range')}
          className={btnBase(activeTool === 'date_range')}
        >
          <ForecastSvg />
        </button>
        <button
          type="button"
          title="Measure (Ruler)"
          aria-label="Measure (Ruler)"
          onClick={() => onSelectTool('ruler')}
          className={btnBase(activeTool === 'ruler')}
        >
          <RulerSvg />
        </button>
        <button
          type="button"
          title="Zoom In (click chart to zoom, right-click or click again to reset)"
          aria-label="Zoom In"
          onClick={() => onSelectTool(activeTool === 'zoom' ? 'cursor' : 'zoom')}
          className={btnBase(activeTool === 'zoom')}
        >
          <ZoomSvg />
        </button>

        <div className={dividerClass} />

        {/* Mode toggles: Magnet, Stay in Drawing Mode, Lock All, Hide All (Eye), Remove */}
        <button
          type="button"
          title={magnetMode ? 'Magnet Mode: On (snaps to OHLC)' : 'Magnet Mode: Off'}
          aria-label="Magnet Mode"
          onClick={onToggleMagnet}
          className={btnBase(magnetMode)}
        >
          <MagnetSvg />
        </button>
        <button
          type="button"
          title={stayInDrawingMode ? 'Stay in Drawing Mode: On' : 'Stay in Drawing Mode: Off'}
          aria-label="Stay in Drawing Mode"
          onClick={onToggleStayInDrawingMode}
          className={btnBase(stayInDrawingMode)}
        >
          <StayDrawingSvg />
        </button>
        <button
          type="button"
          title={drawingsLocked ? 'Unlock All Drawings' : 'Lock All Drawings'}
          aria-label={drawingsLocked ? 'Unlock All Drawings' : 'Lock All Drawings'}
          onClick={onToggleLockDrawings}
          className={btnBase(drawingsLocked)}
        >
          <LockAllSvg locked={drawingsLocked} />
        </button>
        <button
          type="button"
          title={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
          aria-label={drawingsHidden ? 'Show All Drawings' : 'Hide All Drawings'}
          onClick={onToggleHideDrawings}
          className={btnBase(drawingsHidden)}
        >
          <EyeSvg hidden={drawingsHidden} />
        </button>
        <button
          type="button"
          title={drawingsCount > 0 ? `Remove All Drawings (${drawingsCount})` : 'Remove All Drawings'}
          aria-label="Remove All Drawings"
          disabled={drawingsCount === 0}
          onClick={onClearDrawings}
          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md transition-colors ${
            drawingsCount === 0
              ? darkMode
                ? 'cursor-not-allowed text-[#434651]'
                : 'cursor-not-allowed text-[#B2B5BE]'
              : darkMode
                ? 'text-[#B2B5BE] hover:bg-[#F23645]/15 hover:text-[#F23645]'
                : 'text-[#131722] hover:bg-[#F23645]/10 hover:text-[#F23645]'
          }`}
        >
          <Trash2 className="h-[16px] w-[16px] stroke-[1.45]" />
        </button>
      </div>

      {/* Flyout submenu rendered with fixed coordinates so it never clips inside scroll container */}
      {openMenu && activeGroup && (
        <div
          style={{ top: openMenu.top, left: openMenu.left }}
          className={`fixed z-50 min-w-[204px] rounded-md border py-1.5 shadow-lg ${
            darkMode
              ? 'border-[#2A2E39] bg-[#1E222D] text-[#D1D4DC]'
              : 'border-[#E0E3EB] bg-white text-[#131722]'
          }`}
        >
          {activeGroup.options.map((opt) => {
            const isSel = opt.id === activeTool;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setSelectedByGroup((prev) => ({ ...prev, [activeGroup.id]: opt.id }));
                  onSelectTool(opt.id);
                  setOpenMenu(null);
                }}
                className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-[13px] transition-colors ${
                  isSel
                    ? darkMode
                      ? 'bg-[#2962FF]/20 text-white'
                      : 'bg-[#F0F3FA] text-[#2962FF]'
                    : darkMode
                      ? 'hover:bg-[#2A2E39]'
                      : 'hover:bg-[#F0F3FA]'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <span className="flex h-5 w-5 items-center justify-center">{opt.icon}</span>
                  <span>{opt.label}</span>
                </span>
                {opt.shortcut && (
                  <span className="font-mono text-[10px] text-[#787B86]">{opt.shortcut}</span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </aside>
  );
};
