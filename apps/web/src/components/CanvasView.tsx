import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEventHandler,
  type PointerEventHandler,
  type WheelEventHandler,
} from 'react';
import { Download, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import clsx from 'clsx';
import type { CanvasViewAnalysis, CanvasViewCard, CanvasViewEdge } from '@wgs/shared';

type CanvasViewProps = {
  analysis: CanvasViewAnalysis | null;
  loading: boolean;
  error: string | null;
  onExport: () => void;
  buildProgress?: {
    progress: number;
    phase: string;
    message: string;
    cached?: boolean;
  } | null;
};

type PositionedCard = CanvasViewCard & {
  displayX: number;
  displayY: number;
};

type CanvasCardStyle = CSSProperties & {
  '--canvas-card-tint': string;
};

const MIN_ZOOM = 0.55;
const MAX_ZOOM = 1.9;
const DEFAULT_ZOOM = 1;
const DEFAULT_PAN = { x: 84, y: 68 };

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function formatProgressMessage(
  buildProgress: CanvasViewProps['buildProgress'],
  loading: boolean,
) {
  if (buildProgress?.message) {
    return buildProgress.message;
  }

  if (loading) {
    return 'Preparing canvas analysis…';
  }

  return 'Building canvas view…';
}

function blendPosition(from: number, to: number, amount: number) {
  return from + (to - from) * amount;
}

function cardHeight(card: CanvasViewCard) {
  return Math.max(card.height || 144, 132);
}

function normalizeCards(analysis: CanvasViewAnalysis | null) {
  return (analysis?.cards ?? []).map((card, index) => ({
    ...card,
    x: typeof card.x === 'number' ? card.x : (index % 4) * 320,
    y: typeof card.y === 'number' ? card.y : Math.floor(index / 4) * 220,
    width: typeof card.width === 'number' ? card.width : 260,
    height: cardHeight(card),
  }));
}

function normalizeEdges(analysis: CanvasViewAnalysis | null): CanvasViewEdge[] {
  return (analysis?.edges ?? []).filter((edge) => edge.sourceCardId && edge.targetCardId);
}

function joinList(items: string[], limit = 3) {
  return items.filter(Boolean).slice(0, limit);
}

export default function CanvasView({
  analysis,
  loading,
  error,
  onExport,
  buildProgress,
}: CanvasViewProps) {
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    originX: number;
    originY: number;
    startX: number;
    startY: number;
  } | null>(null);

  const [zoom, setZoom] = useState(DEFAULT_ZOOM);
  const [pan, setPan] = useState(DEFAULT_PAN);
  const [isDragging, setIsDragging] = useState(false);
  const [focusedCardId, setFocusedCardId] = useState<string | null>(null);
  const [displayedProgress, setDisplayedProgress] = useState(0);

  const cards = useMemo(() => normalizeCards(analysis), [analysis]);
  const edges = useMemo(() => normalizeEdges(analysis), [analysis]);

  const cardLookup = useMemo(() => {
    const lookup = new Map<string, CanvasViewCard>();

    for (const card of cards) {
      lookup.set(card.id, card);
    }

    return lookup;
  }, [cards]);

  const adjacency = useMemo(() => {
    const neighbors = new Map<string, Set<string>>();

    for (const card of cards) {
      neighbors.set(card.id, new Set());
    }

    for (const edge of edges) {
      neighbors.get(edge.sourceCardId)?.add(edge.targetCardId);
      neighbors.get(edge.targetCardId)?.add(edge.sourceCardId);
    }

    return neighbors;
  }, [cards, edges]);

  useEffect(() => {
    if (!focusedCardId) {
      return;
    }

    if (!cardLookup.has(focusedCardId)) {
      setFocusedCardId(null);
    }
  }, [cardLookup, focusedCardId]);

  const focusGroup = useMemo(() => {
    if (!focusedCardId) {
      return new Set<string>();
    }

    const related = adjacency.get(focusedCardId) ?? new Set<string>();
    return new Set([focusedCardId, ...related]);
  }, [adjacency, focusedCardId]);

  const bounds = useMemo(() => {
    if (cards.length === 0) {
      return { width: 1600, height: 1000, minX: 0, minY: 0 };
    }

    const minX = Math.min(...cards.map((card) => card.x));
    const minY = Math.min(...cards.map((card) => card.y));
    const maxX = Math.max(...cards.map((card) => card.x + card.width));
    const maxY = Math.max(...cards.map((card) => card.y + card.height));

    return {
      minX,
      minY,
      width: Math.max(maxX - minX + 280, 1600),
      height: Math.max(maxY - minY + 280, 1000),
    };
  }, [cards]);

  const positionedCards = useMemo<PositionedCard[]>(() => {
    const offsetX = 140 - bounds.minX;
    const offsetY = 120 - bounds.minY;

    const getBasePosition = (card: CanvasViewCard) => ({
      x: card.x + offsetX,
      y: card.y + offsetY,
    });

    if (!focusedCardId || focusGroup.size === 0) {
      return cards.map((card) => {
        const basePosition = getBasePosition(card);

        return {
          ...card,
          displayX: basePosition.x,
          displayY: basePosition.y,
        };
      });
    }

    const selected = cardLookup.get(focusedCardId);

    if (!selected) {
      return cards.map((card) => {
        const basePosition = getBasePosition(card);

        return {
          ...card,
          displayX: basePosition.x,
          displayY: basePosition.y,
        };
      });
    }

    const neighborIds = [...focusGroup].filter((cardId) => cardId !== focusedCardId);
    const centerX = bounds.width / 2 - selected.width / 2;
    const centerY = 92;
    const radiusX = Math.max(220, Math.min(bounds.width * 0.24, 420));
    const radiusY = 180;

    return cards.map((card) => {
      const basePosition = getBasePosition(card);

      if (!focusGroup.has(card.id)) {
        return {
          ...card,
          displayX: basePosition.x,
          displayY: basePosition.y,
        };
      }

      if (card.id === focusedCardId) {
        return {
          ...card,
          displayX: blendPosition(basePosition.x, centerX, 0.94),
          displayY: blendPosition(basePosition.y, centerY, 0.94),
        };
      }

      const index = Math.max(0, neighborIds.indexOf(card.id));
      const total = Math.max(1, neighborIds.length);
      const ratio = total === 1 ? 0.5 : index / (total - 1);
      const angle = Math.PI * (0.16 + ratio * 0.68);
      const focusX = centerX + Math.cos(angle) * radiusX;
      const focusY = centerY + 176 + Math.sin(angle) * radiusY;

      return {
        ...card,
        displayX: blendPosition(basePosition.x, focusX, 0.88),
        displayY: blendPosition(basePosition.y, focusY, 0.88),
      };
    });
  }, [bounds.minX, bounds.minY, bounds.width, cardLookup, cards, focusGroup, focusedCardId]);

  const visibleEdges = useMemo(() => {
    const positionLookup = new Map(positionedCards.map((card) => [card.id, card] as const));
    const items: Array<{
      id: string;
      edge: CanvasViewEdge;
      source: PositionedCard;
      target: PositionedCard;
      path: string;
    }> = [];

    edges.forEach((edge, index) => {
      const source = positionLookup.get(edge.sourceCardId);
      const target = positionLookup.get(edge.targetCardId);

      if (!source || !target) {
        return;
      }

      const startX = source.displayX + source.width / 2;
      const startY = source.displayY + source.height / 2;
      const endX = target.displayX + target.width / 2;
      const endY = target.displayY + target.height / 2;
      const curveX = (startX + endX) / 2;
      const curveY = Math.min(startY, endY) - Math.abs(endX - startX) * 0.08;

      items.push({
        id: edge.id || `${edge.sourceCardId}-${edge.targetCardId}-${index}`,
        edge,
        source,
        target,
        path: `M ${startX} ${startY} Q ${curveX} ${curveY} ${endX} ${endY}`,
      });
    });

    return items;
  }, [edges, positionedCards]);

  const showProgress =
    loading ||
    (!!buildProgress &&
      (buildProgress.phase !== 'ready' || (buildProgress.progress ?? 0) < 100));

  const buildReady = !!analysis && !loading && !showProgress;

  useEffect(() => {
    const targetProgress = showProgress
      ? clamp(buildProgress?.progress ?? (loading ? 12 : 0), 0, 99)
      : analysis
        ? 100
        : 0;

    const timeout = window.setTimeout(() => {
      setDisplayedProgress((current) => {
        if (Math.abs(targetProgress - current) < 0.5) {
          return targetProgress;
        }

        const next = current + (targetProgress - current) * (showProgress ? 0.2 : 0.34);
        return clamp(next, 0, 100);
      });
    }, 16);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [analysis, buildProgress?.progress, loading, showProgress]);

  useEffect(() => {
    setZoom(DEFAULT_ZOOM);
    setPan(DEFAULT_PAN);
    setFocusedCardId(null);
  }, [analysis?.generatedAt, analysis?.scope.relativePath, cards.length]);

  const handleWheel: WheelEventHandler<HTMLDivElement> = (event) => {
    if (!buildReady) {
      return;
    }

    event.preventDefault();

    const rect = surfaceRef.current?.getBoundingClientRect();

    if (!rect) {
      return;
    }

    const pointerX = event.clientX - rect.left;
    const pointerY = event.clientY - rect.top;
    const worldX = (pointerX - pan.x) / zoom;
    const worldY = (pointerY - pan.y) / zoom;
    const delta = event.deltaY < 0 ? 0.12 : -0.12;
    const nextZoom = clamp(Number((zoom + delta).toFixed(2)), MIN_ZOOM, MAX_ZOOM);

    setZoom(nextZoom);
    setPan({
      x: pointerX - worldX * nextZoom,
      y: pointerY - worldY * nextZoom,
    });
  };

  const handlePointerDown: PointerEventHandler<HTMLDivElement> = (event) => {
    if (!buildReady) {
      return;
    }

    const target = event.target as HTMLElement;

    if (target.closest('[data-canvas-card="true"]')) {
      return;
    }

    dragStateRef.current = {
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
      startX: pan.x,
      startY: pan.y,
    };

    setIsDragging(true);
    surfaceRef.current?.setPointerCapture(event.pointerId);
  };

  const handlePointerMove: PointerEventHandler<HTMLDivElement> = (event) => {
    const dragState = dragStateRef.current;

    if (!dragState || dragState.pointerId !== event.pointerId) {
      return;
    }

    const deltaX = event.clientX - dragState.originX;
    const deltaY = event.clientY - dragState.originY;

    setPan({
      x: dragState.startX + deltaX,
      y: dragState.startY + deltaY,
    });
  };

  const endPan = (pointerId: number) => {
    if (dragStateRef.current?.pointerId === pointerId) {
      dragStateRef.current = null;
    }

    setIsDragging(false);
  };

  const handleSurfaceClick: MouseEventHandler<HTMLDivElement> = (event) => {
    const target = event.target as HTMLElement;

    if (!target.closest('[data-canvas-card="true"]')) {
      setFocusedCardId(null);
    }
  };

  const stepZoom = (direction: 1 | -1) => {
    setZoom((current) => clamp(Number((current + direction * 0.14).toFixed(2)), MIN_ZOOM, MAX_ZOOM));
  };

  const resetView = () => {
    setPan(DEFAULT_PAN);
    setZoom(DEFAULT_ZOOM);
    setFocusedCardId(null);
  };

  return (
    <section className="panel canvas-view-panel">
      <header className="canvas-view-toolbar">
        <div className="canvas-view-toolbar-copy">
          <h2>Canvas View</h2>
          <p>
            Pan, zoom, and click cards to focus related files.
            {buildProgress?.cached ? ' Loaded from cache.' : ''}
          </p>
        </div>

        <div className="canvas-view-toolbar-actions">
          <div className="canvas-view-zoom-controls" aria-label="Canvas zoom controls">
            <button
              type="button"
              className="button canvas-view-control-button"
              onClick={() => stepZoom(-1)}
              title="Zoom out"
              aria-label="Zoom out"
              disabled={!buildReady}
            >
              <ZoomOut size={16} />
            </button>
            <span className="canvas-view-zoom-value">{Math.round(zoom * 100)}%</span>
            <button
              type="button"
              className="button canvas-view-control-button"
              onClick={() => stepZoom(1)}
              title="Zoom in"
              aria-label="Zoom in"
              disabled={!buildReady}
            >
              <ZoomIn size={16} />
            </button>
            <button
              type="button"
              className="button canvas-view-control-button"
              onClick={resetView}
              title="Reset pan and zoom"
              aria-label="Reset pan and zoom"
              disabled={!analysis && !buildReady}
            >
              <RotateCcw size={16} />
            </button>
          </div>

          <button
            type="button"
            className="button canvas-view-export-button"
            onClick={onExport}
            aria-label="Export canvas markdown"
            title="Export canvas markdown"
            disabled={!analysis}
          >
            <Download size={16} />
          </button>
        </div>
      </header>

      {analysis ? (
        <div className="canvas-view-summary-strip">
          <span>{analysis.summary.fileCount} files</span>
          <span>{analysis.summary.edgeCount} edges</span>
          <span>{analysis.summary.relatedFileCount} related</span>
          {focusedCardId ? <span>focus mode</span> : <span>overview mode</span>}
        </div>
      ) : null}

      {error ? (
        <div className="canvas-view-empty-state" role="alert">
          <strong>Canvas unavailable</strong>
          <span>{error}</span>
        </div>
      ) : null}

      {!error && !analysis && !loading && !showProgress ? (
        <div className="canvas-view-empty-state">
          <strong>No canvas selected</strong>
          <span>Choose a node or file scope to build a canvas view.</span>
        </div>
      ) : null}

      {!error && (analysis || loading || showProgress) ? (
        <div
          ref={surfaceRef}
          className={clsx('canvas-view-surface', {
            'canvas-view-surface--dragging': isDragging,
            'canvas-view-surface--ready': buildReady,
            'canvas-view-surface--loading': showProgress,
          })}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => endPan(event.pointerId)}
          onPointerCancel={(event) => endPan(event.pointerId)}
          onWheel={handleWheel}
          onClick={handleSurfaceClick}
        >
          <div className="canvas-view-grid" aria-hidden="true" />

          {buildReady && analysis ? (
            <div
              className="canvas-view-world"
              style={{
                width: bounds.width,
                height: bounds.height,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              }}
            >
              <svg
                className="canvas-view-edges"
                width={bounds.width}
                height={bounds.height}
                viewBox={`0 0 ${bounds.width} ${bounds.height}`}
                aria-hidden="true"
              >
                {visibleEdges.map(({ id, edge, source, target, path }) => {
                  const isVisible =
                    !focusedCardId ||
                    (focusGroup.has(source.id) && focusGroup.has(target.id));
                  const isDirect =
                    !!focusedCardId &&
                    (source.id === focusedCardId || target.id === focusedCardId);

                  return (
                    <path
                      key={id}
                      d={path}
                      className={clsx('canvas-view-edge', {
                        'canvas-view-edge--focused': isVisible,
                        'canvas-view-edge--direct': isDirect,
                        'canvas-view-edge--dimmed': !!focusedCardId && !isVisible,
                      })}
                      data-kind={edge.kind}
                    />
                  );
                })}
              </svg>

              {positionedCards.map((card) => {
                const isFocused = focusedCardId === card.id;
                const isRelated = focusGroup.has(card.id);
                const isDimmed = !!focusedCardId && !isRelated;
                const isNeighbor = !!focusedCardId && isRelated && !isFocused;
                const cardStyle: CanvasCardStyle = {
                  left: card.displayX,
                  top: card.displayY,
                  width: card.width,
                  minHeight: card.height,
                  '--canvas-card-tint': card.color,
                };

                const highlights = joinList(card.highlights);
                const imports = joinList(card.imports);
                const impacts = joinList(card.impacts);

                return (
                  <article
                    key={card.id}
                    data-canvas-card="true"
                    className={clsx('canvas-card', {
                      'canvas-card--focused': isFocused,
                      'canvas-card--related': isNeighbor,
                      'canvas-card--dimmed': isDimmed,
                      'canvas-card--hot': card.isHot,
                      'canvas-card--entry': card.isEntry,
                    })}
                    style={cardStyle}
                    onClick={(event) => {
                      event.stopPropagation();
                      setFocusedCardId((current) => (current === card.id ? null : card.id));
                    }}
                  >
                    <div className="canvas-card-header">
                      <span className="canvas-card-kind">{card.kind}</span>
                      <div className="canvas-card-badges">
                        {card.isEntry ? <span className="canvas-card-badge">entry</span> : null}
                        {card.isHot ? <span className="canvas-card-badge">hot</span> : null}
                      </div>
                    </div>

                    <h3>{card.title}</h3>
                    <p className="canvas-card-path">{card.relativePath}</p>
                    <p className="canvas-card-summary">{card.summary}</p>

                    {highlights.length > 0 ? (
                      <div className="canvas-card-group">
                        <strong>Highlights</strong>
                        <div className="canvas-card-chip-row">
                          {highlights.map((item) => (
                            <span key={`${card.id}-highlight-${item}`} className="canvas-card-chip">
                              {item}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {imports.length > 0 ? (
                      <div className="canvas-card-group">
                        <strong>Imports</strong>
                        <div className="canvas-card-chip-row">
                          {imports.map((item) => (
                            <span key={`${card.id}-import-${item}`} className="canvas-card-chip">
                              {item}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {impacts.length > 0 ? (
                      <div className="canvas-card-group">
                        <strong>Impacts</strong>
                        <div className="canvas-card-chip-row">
                          {impacts.map((item) => (
                            <span key={`${card.id}-impact-${item}`} className="canvas-card-chip">
                              {item}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : null}

          {showProgress ? (
            <div className="canvas-view-progress-overlay" aria-live="polite">
              <div className="canvas-view-progress-card">
                <span className="canvas-view-progress-phase">
                  {(buildProgress?.phase ?? (loading ? 'building' : 'idle')).toUpperCase()}
                </span>
                <strong>{formatProgressMessage(buildProgress, loading)}</strong>
                <div className="canvas-view-progress-bar">
                  <span
                    className="canvas-view-progress-bar-fill"
                    style={{ width: `${displayedProgress}%` }}
                  />
                </div>
                <div className="canvas-view-progress-meta">
                  <span>{Math.round(displayedProgress)}%</span>
                  {buildProgress?.cached ? <span>cached</span> : null}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
