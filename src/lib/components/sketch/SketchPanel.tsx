import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { activeProject } from '$lib/stores/workspace';
import { showToast } from '$lib/stores/notification';
import { useStore } from '$lib/react/useStore';
import { isModalOpen } from '$lib/react/useModalFocus';
import { appearance, matchShortcut, userShortcuts } from '$lib/stores/settings';
import { formatShortcutLabel } from '$lib/utils/shortcut-label';
import { sketchCursor } from './cursors';
import './SketchPanel.css';

const imageElementCache: { [url: string]: HTMLImageElement } = {};

// An eraser stroke clears a band wider than the brush that drew it. Every
// erase path scales by this, and so does the eraser cursor ring, which is
// the only reason the ring matches the area that actually disappears.
const ERASER_WIDTH_FACTOR = 2.5;

interface Point {
  x: number;
  y: number;
}

interface Stroke {
  points: Point[];
  color: string;
  width: number;
  opacity: number;
  isEraser: boolean;
}

function distanceToSegment(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (dx === 0 && dy === 0) return Math.hypot(point.x - start.x, point.y - start.y);
  const t = Math.max(0, Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(point.x - (start.x + t * dx), point.y - (start.y + t * dy));
}

/** Remove the portion of a freehand stroke touched by a circular eraser. */
export function eraseStrokeAtPoint(stroke: Stroke, point: Point, radius: number): Stroke[] {
  if (!stroke.points.length) return [];
  const erased = stroke.points.map((candidate) => Math.hypot(candidate.x - point.x, candidate.y - point.y) <= radius);
  const breaks = new Set<number>();
  for (let index = 1; index < stroke.points.length; index++) {
    if (distanceToSegment(point, stroke.points[index - 1], stroke.points[index]) <= radius) {
      breaks.add(index);
    }
  }

  const fragments: Stroke[] = [];
  let points: Point[] = [];
  const flush = () => {
    if (points.length >= 2 || (stroke.points.length === 1 && points.length === 1)) {
      fragments.push({ ...stroke, points });
    }
    points = [];
  };
  stroke.points.forEach((candidate, index) => {
    if (breaks.has(index)) flush();
    if (erased[index]) flush();
    else points.push(candidate);
  });
  flush();
  return fragments;
}

type SketchFontFamily =
  | 'handwritten' | 'sans-serif' | 'monospace' | 'serif' | 'playful' | 'marker'
  | 'caveat' | 'comic' | 'manrope' | 'typewriter';

function getFontFamilyString(family?: string) {
  if (family === 'monospace') return "'Courier New', Courier, monospace";
  if (family === 'sans-serif') return "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
  if (family === 'serif') return "'Playfair Display', Georgia, serif";
  if (family === 'playful') return "'Patrick Hand', 'Comic Neue', cursive";
  if (family === 'marker') return "'Permanent Marker', Impact, sans-serif";
  if (family === 'caveat') return "'Caveat', 'Architects Daughter', cursive";
  if (family === 'comic') return "'Comic Neue', 'Patrick Hand', cursive";
  if (family === 'manrope') return "'Manrope', Inter, sans-serif";
  if (family === 'typewriter') return "'JetBrains Mono', 'Courier New', monospace";
  return "'Architects Daughter', 'Caveat', cursive";
}

interface SketchText {
  id: string;
  /** Explicit cross-type layer. Missing values keep legacy text above shapes. */
  layer?: number;
  x: number;
  y: number;
  value: string;
  color: string;
  fontSize: number;
  opacity: number;
  fontFamily?: SketchFontFamily;
}

interface SketchShape {
  id: string;
  /** Explicit cross-type layer. Missing values keep legacy shapes below text. */
  layer?: number;
  type: 'rectangle' | 'circle' | 'diamond' | 'triangle' | 'hexagon' | 'star' | 'pentagon' | 'octagon' | 'image';
  imageUrl?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  fillColor: string; // 'transparent' | 'glass' | hex color
  borderStyle: 'solid' | 'dashed' | 'dotted' | 'none';
  borderRadius: number;
  opacity: number;
  text: string;
  strokeWidth?: number;
  roughness?: number; // 0 (architect), 1.5 (artist), 3 (cartoonist)
  fontFamily?: SketchFontFamily;
  fillStyle?: 'transparent' | 'hachure' | 'cross-hatch' | 'solid';
}

interface SketchArrow {
  id: string;
  fromTextId?: string;
  fromShapeId?: string;
  toTextId?: string;
  toShapeId?: string;
  fromPoint?: Point;
  toPoint?: Point;
  color: string;
  opacity: number;
  type?: 'arrow' | 'line';
  offsetX?: number;
  offsetY?: number;
}

type SketchBackgroundStyle =
  | 'transparent'
  | 'dot-grid'
  | 'line-grid'
  | 'isometric-grid'
  | 'blackboard'
  | 'blueprint'
  | 'solid-dark'
  | 'solid-light';

type SketchDesignPreset = 'excalidraw' | 'blueprint' | 'sticky-notes' | 'ink';

interface PersistedSketchState {
  version?: string;
  backgroundStyle?: SketchBackgroundStyle;
  gridSpacing?: number;
  snapToGrid?: boolean;
  zoomScale?: number;
  panOffset?: { x: number; y: number };
  strokes?: Stroke[];
  texts?: SketchText[];
  arrows?: SketchArrow[];
  shapes?: SketchShape[];
  groups?: { id: string; elementIds: string[] }[];
}

const LEGACY_SKETCH_STATE_V3_KEY = 'soryq_sketch_state_v3';
const LEGACY_SKETCH_STATE_V2_KEY = 'soryq_sketch_state_v2';
const LEGACY_SKETCH_OWNER_KEY = 'soryq_sketch_legacy_owner_project';

// Color Swatches
const presetColors = [
  { value: '#06b6d4', name: 'Cyan' },
  { value: '#10b981', name: 'Emerald' },
  { value: '#f43f5e', name: 'Rose' },
  { value: '#f59e0b', name: 'Amber' },
  { value: '#8b5cf6', name: 'Purple' },
  { value: '#ffffff', name: 'White' },
  { value: '#18181e', name: 'Dark' }
];

// Seeded PRNG for deterministic hand-drawn sketchy visuals
function createSeededRandom(seedString: string) {
  let h = 0;
  for (let i = 0; i < seedString.length; i++) {
    h = Math.imul(31, h) + seedString.charCodeAt(i) | 0;
  }
  return function() {
    h = Math.imul(h ^ h >>> 16, 2246822507);
    h = Math.imul(h ^ h >>> 13, 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// Draw a sketchy line between two points
function drawSketchyLine(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rand: () => number,
  roughness: number = 1.5
) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  if (length < 1) return;

  const passes = roughness > 0 ? 2 : 1;
  const offset = roughness * 1.2;

  for (let pass = 0; pass < passes; pass++) {
    const sX = x1 + (rand() - 0.5) * offset;
    const sY = y1 + (rand() - 0.5) * offset;
    const eX = x2 + (rand() - 0.5) * offset;
    const eY = y2 + (rand() - 0.5) * offset;

    if (length > 30 && roughness > 0) {
      const midX = (x1 + x2) / 2 + (rand() - 0.5) * offset * 1.2;
      const midY = (y1 + y2) / 2 + (rand() - 0.5) * offset * 1.2;
      ctx.beginPath();
      ctx.moveTo(sX, sY);
      ctx.quadraticCurveTo(midX, midY, eX, eY);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(sX, sY);
      ctx.lineTo(eX, eY);
      ctx.stroke();
    }
  }
}

// Draw a sketchy circle/ellipse
function drawSketchyEllipse(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rand: () => number,
  roughness: number = 1.5
) {
  if (rx <= 0 || ry <= 0) return;
  const passes = roughness > 0 ? 2 : 1;
  const steps = Math.max(16, Math.min(32, Math.floor(Math.max(rx, ry) / 2)));
  const offset = roughness * 1.2;

  for (let pass = 0; pass < passes; pass++) {
    ctx.beginPath();
    const points: Point[] = [];
    const extraSteps = roughness > 0 ? 2 : 0; // overshoot slightly

    for (let i = 0; i <= steps + extraSteps; i++) {
      const angle = (i / steps) * Math.PI * 2;
      const rJitterX = (rand() - 0.5) * offset;
      const rJitterY = (rand() - 0.5) * offset;
      const px = cx + (rx + rJitterX) * Math.cos(angle) + (rand() - 0.5) * offset * 0.4;
      const py = cy + (ry + rJitterY) * Math.sin(angle) + (rand() - 0.5) * offset * 0.4;
      points.push({ x: px, y: py });
    }

    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();
  }
}

// Draw a sketchy rounded rectangle
function drawSketchyRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  rand: () => number,
  roughness: number = 1.5
) {
  r = Math.min(r, w / 2, h / 2);
  if (r <= 0) {
    drawSketchyLine(ctx, x, y, x + w, y, rand, roughness);
    drawSketchyLine(ctx, x + w, y, x + w, y + h, rand, roughness);
    drawSketchyLine(ctx, x + w, y + h, x, y + h, rand, roughness);
    drawSketchyLine(ctx, x, y + h, x, y, rand, roughness);
    return;
  }

  const passes = roughness > 0 ? 2 : 1;
  const offset = roughness * 1.2;

  for (let pass = 0; pass < passes; pass++) {
    ctx.beginPath();
    const jitter = () => (rand() - 0.5) * offset;

    const tlX = x + r;
    const tlY = y + r;
    const trX = x + w - r;
    const trY = y + r;
    const brX = x + w - r;
    const brY = y + h - r;
    const blX = x + r;
    const blY = y + h - r;

    ctx.moveTo((tlX + trX) / 2 + jitter(), y + jitter());
    ctx.lineTo(trX + jitter(), y + jitter());
    ctx.arcTo(x + w + jitter(), y + jitter(), x + w + jitter(), trY + jitter(), r);
    ctx.lineTo(x + w + jitter(), brY + jitter());
    ctx.arcTo(x + w + jitter(), y + h + jitter(), brX + jitter(), y + h + jitter(), r);
    ctx.lineTo(blX + jitter(), y + h + jitter());
    ctx.arcTo(x + jitter(), y + h + jitter(), x + jitter(), blY + jitter(), r);
    ctx.lineTo(x + jitter(), tlY + jitter());
    ctx.arcTo(x + jitter(), y + jitter(), tlX + jitter(), y + jitter(), r);
    ctx.lineTo((tlX + trX) / 2 + jitter(), y + jitter());
    ctx.stroke();
  }
}

// Fill sketchy hachure lines inside a shape boundary path
function fillSketchyHachure(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  drawPathFn: () => void,
  rand: () => number,
  spacing: number = 8,
  angle: number = Math.PI / 4
) {
  ctx.save();
  ctx.beginPath();
  drawPathFn();
  ctx.clip();

  const diag = Math.hypot(w, h);
  for (let offset = -diag; offset < diag; offset += spacing) {
    const x1 = x + offset;
    const y1 = y - 10;
    const x2 = x + offset + h;
    const y2 = y + h + 10;

    ctx.beginPath();
    ctx.moveTo(x1 + (rand() - 0.5) * 3, y1 + (rand() - 0.5) * 3);
    ctx.lineTo(x2 + (rand() - 0.5) * 3, y2 + (rand() - 0.5) * 3);
    ctx.stroke();
  }
  ctx.restore();
}

type SketchPanelProps = {
  /**
   * Closes the surface hosting the canvas. The panel no longer owns its own
   * open/closed flag — it lives in a room, so the room's visibility is the
   * single source of truth and the host passes the closer down.
   */
  onClose?: () => void;
};

export default function SketchPanel({ onClose }: SketchPanelProps) {
  const project = useStore(activeProject);
  const currentAppearance = useStore(appearance);
  const activeShortcuts = useStore(userShortcuts) || [];

  // DOM Refs
  const rootRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const gridCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const shapeTextInputRef = useRef<HTMLTextAreaElement | null>(null);
  const colorPickerRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  // Interaction Refs (to avoid stale closures in window listeners)
  const drawingRef = useRef(false);
  const erasingRef = useRef(false);
  const eraserChangedRef = useRef(false);
  const currentStrokeRef = useRef<Stroke | null>(null);
  const draggingTextIdRef = useRef<string | null>(null);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const textStartRef = useRef({ x: 0, y: 0 });

  const draggingShapeIdRef = useRef<string | null>(null);
  const dragShapeStartRef = useRef({ x: 0, y: 0 });
  const shapeStartCoordsRef = useRef({ x: 0, y: 0 });

  const resizingShapeIdRef = useRef<string | null>(null);
  const resizeShapeStartRef = useRef({ x: 0, y: 0 });
  const shapeStartDimsRef = useRef({ width: 0, height: 0 });
  const draggingArrowIdRef = useRef<string | null>(null);
  const dragArrowStartRef = useRef({ x: 0, y: 0 });
  const dragArrowOffsetStartRef = useRef({ x: 0, y: 0 });

  const dragElementStartsRef = useRef<{ [id: string]: { x: number; y: number } }>({});
  const resizeElementStartsRef = useRef<{
    selectionBox: { xMin: number; yMin: number; w: number; h: number };
    elements: { [id: string]: { x: number; y: number; width: number; height: number; fontSize?: number } };
  } | null>(null);

  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);

  // Clipboard refs and states
  const copiedElementsRef = useRef<{
    shapes: SketchShape[];
    texts: SketchText[];
    arrows: SketchArrow[];
    groups: SketchGroup[];
  } | null>(null);
  const [hasCopiedElements, setHasCopiedElements] = useState(false);

  // Toolbar and display states
  const [currentTool, setCurrentTool] = useState<'select' | 'pen' | 'eraser' | 'text' | 'pan' | 'connector' | 'rectangle' | 'circle' | 'diamond' | 'triangle' | 'hexagon' | 'star' | 'pentagon' | 'octagon' | 'line'>('select');
  const [currentColor, setCurrentColor] = useState('#06b6d4');
  const [customColor, setCustomColor] = useState('#e2e2eb');
  const [openCustomColor, setOpenCustomColor] = useState<'stroke' | 'fill' | null>(null);
  const [brushSize, setBrushSize] = useState(6);
  const [brushOpacity, setBrushOpacity] = useState(1.0);

  // New Excalidraw Styling States
  const [defaultFillColor, setDefaultFillColor] = useState('transparent');
  const [customFillColor, setCustomFillColor] = useState('#ffffff');
  const [defaultFillStyle, setDefaultFillStyle] = useState<'transparent' | 'hachure' | 'cross-hatch' | 'solid'>('transparent');
  const [defaultStrokeWidth, setDefaultStrokeWidth] = useState<number>(2);
  const [defaultStrokeStyle, setDefaultStrokeStyle] = useState<'solid' | 'dashed' | 'dotted' | 'none'>('solid');
  const [defaultRoughness, setDefaultRoughness] = useState<number>(1.5);
  const [defaultFontFamily, setDefaultFontFamily] = useState<SketchFontFamily>('handwritten');
  const [defaultBorderRadius, setDefaultBorderRadius] = useState<number>(8);

  // Shapes & Text State
  const [sketchShapes, setSketchShapes] = useState<SketchShape[]>([]);
  const [drawingShape, setDrawingShape] = useState(false);
  const [shapeStartPoint, setShapeStartPoint] = useState<Point | null>(null);
  const [shapeCurrentPoint, setShapeCurrentPoint] = useState<Point | null>(null);
  
  // Grouping & Multi-Selection States
  interface SketchGroup {
    id: string;
    elementIds: string[];
  }
  const [sketchGroups, setSketchGroups] = useState<SketchGroup[]>([]);
  const [selectedElementIds, setSelectedElementIds] = useState<string[]>([]);

  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [selectedArrowId, setSelectedArrowId] = useState<string | null>(null);
  const [activeShapeTextInput, setActiveShapeTextInput] = useState<{ id: string; value: string } | null>(null);

  // Connectors State
  const [arrows, setArrows] = useState<SketchArrow[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [connectingFromId, setConnectingFromId] = useState<string | null>(null);
  const [connectingFromShapeId, setConnectingFromShapeId] = useState<string | null>(null);
  const [connectingStartPoint, setConnectingStartPoint] = useState<Point | null>(null);
  const [connectingCurrentPoint, setConnectingCurrentPoint] = useState<Point | null>(null);

  // Canvas Settings State
  const [backgroundStyle, setBackgroundStyle] = useState<SketchBackgroundStyle>('transparent');
  const [gridSpacing, setGridSpacing] = useState(24);
  const [snapToGrid, setSnapToGrid] = useState(false);
  const [showSettingsDropdown, setShowSettingsDropdown] = useState(false);
  const [showToolbar, setShowToolbar] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [resetDialogOpen, setResetDialogOpen] = useState(false);

  // Zoom & Pan State
  const [zoomScale, setZoomScale] = useState(1.0);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);

  // Text Tool State
  const [activeTextInput, setActiveTextInput] = useState<{ x: number; y: number; value: string } | null>(null);
  const [sketchTexts, setSketchTexts] = useState<SketchText[]>([]);

  // History button enabling states
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  // Viewport sizes
  const [viewportWidth, setViewportWidth] = useState(800);
  const [viewportHeight, setViewportHeight] = useState(600);

  // Vector strokes list
  const [strokes, setStrokes] = useState<Stroke[]>([]);

  // Project loading
  const [loadedProjectId, setLoadedProjectId] = useState<string | null>(null);

  // Deriving Light Theme
  const isLightTheme = currentAppearance === 'light' || (currentAppearance === 'system' && typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: light)').matches);

  // Maintain helper state ref to access latest state values in window listeners
  const stateRef = useRef({
    zoomScale,
    panOffset,
    snapToGrid,
    backgroundStyle,
    gridSpacing,
    strokes,
    sketchTexts,
    arrows,
    sketchShapes,
    sketchGroups,
    selectedElementIds,
    currentColor,
    brushSize,
    brushOpacity,
    currentTool,
    activeShortcuts,
    spacePressed,
    defaultFillColor,
    customFillColor,
    defaultFillStyle,
    defaultStrokeWidth,
    defaultStrokeStyle,
    defaultRoughness,
    defaultFontFamily,
    defaultBorderRadius
  });

  useEffect(() => {
    stateRef.current = {
      zoomScale,
      panOffset,
      snapToGrid,
      backgroundStyle,
      gridSpacing,
      strokes,
      sketchTexts,
      arrows,
      sketchShapes,
      sketchGroups,
      selectedElementIds,
      currentColor,
      brushSize,
      brushOpacity,
      currentTool,
      activeShortcuts,
      spacePressed,
      defaultFillColor,
      customFillColor,
      defaultFillStyle,
      defaultStrokeWidth,
      defaultStrokeStyle,
      defaultRoughness,
      defaultFontFamily,
      defaultBorderRadius
    };
  }, [
    zoomScale,
    panOffset,
    snapToGrid,
    backgroundStyle,
    gridSpacing,
    strokes,
    sketchTexts,
    arrows,
    sketchShapes,
    sketchGroups,
    selectedElementIds,
    currentColor,
    brushSize,
    brushOpacity,
    currentTool,
    activeShortcuts,
    spacePressed,
    defaultFillColor,
    customFillColor,
    defaultFillStyle,
    defaultStrokeWidth,
    defaultStrokeStyle,
    defaultRoughness,
    defaultFontFamily,
    defaultBorderRadius
  ]);

  function getSketchStorageKey(projectId: string) {
    return `soryq_sketch_state_v4_${projectId}`;
  }

  function resolveStorageProjectId(projectId: string | null | undefined = loadedProjectId ?? (project?.id ?? null)) {
    return projectId ?? null;
  }

  function clearPersistedSketch(projectId: string | null | undefined = resolveStorageProjectId()) {
    if (typeof localStorage === 'undefined') return;
    const resolvedProjectId = resolveStorageProjectId(projectId);
    if (!resolvedProjectId) return;
    localStorage.removeItem(getSketchStorageKey(resolvedProjectId));
  }

  function persistStateString(stateStr: string, projectId: string | null | undefined = resolveStorageProjectId()) {
    if (typeof localStorage === 'undefined') return;
    const resolvedProjectId = resolveStorageProjectId(projectId);
    if (!resolvedProjectId) return;
    localStorage.setItem(getSketchStorageKey(resolvedProjectId), stateStr);
  }

  function createPersistedState(): PersistedSketchState {
    const s = stateRef.current;
    return {
      version: '4',
      backgroundStyle: s.backgroundStyle,
      gridSpacing: s.gridSpacing,
      snapToGrid: s.snapToGrid,
      zoomScale: s.zoomScale,
      panOffset: { ...s.panOffset },
      strokes: s.strokes,
      texts: s.sketchTexts,
      arrows: s.arrows,
      shapes: s.sketchShapes,
      groups: s.sketchGroups
    };
  }

  function persistCanvasSnapshot(projectId: string | null | undefined = resolveStorageProjectId()) {
    persistStateString(JSON.stringify(createPersistedState()), projectId);
  }

  function resetCanvasDocument() {
    setStrokes([]);
    setSketchTexts([]);
    setArrows([]);
    setSketchShapes([]);
    setSketchGroups([]);
    setSelectedElementIds([]);
    undoStackRef.current = [];
    redoStackRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    setSelectedShapeId(null);
    setSelectedTextId(null);
    setSelectedArrowId(null);
    setActiveTextInput(null);
    setActiveShapeTextInput(null);
    setBackgroundStyle('transparent');
    setGridSpacing(24);
    setSnapToGrid(false);
    setZoomScale(1.0);
    setPanOffset({ x: 0, y: 0 });
  }

  /** Apply a cohesive visual language to defaults and the current selection. */
  function applyDesignPreset(preset: SketchDesignPreset) {
    const lightInk = isLightTheme ? '#1f2937' : '#f8fafc';
    const presets: Record<SketchDesignPreset, {
      color: string;
      fillColor: string;
      fillStyle: 'transparent' | 'hachure' | 'cross-hatch' | 'solid';
      strokeStyle: 'solid' | 'dashed' | 'dotted' | 'none';
      roughness: number;
      font: typeof defaultFontFamily;
      radius: number;
      background: SketchBackgroundStyle;
    }> = {
      excalidraw: {
        color: lightInk, fillColor: 'transparent', fillStyle: 'transparent',
        strokeStyle: 'solid', roughness: 1.5, font: 'handwritten', radius: 8, background: 'dot-grid'
      },
      blueprint: {
        color: '#7dd3fc', fillColor: 'tint', fillStyle: 'hachure',
        strokeStyle: 'solid', roughness: 0, font: 'monospace', radius: 3, background: 'blueprint'
      },
      'sticky-notes': {
        color: '#713f12', fillColor: '#fef08a', fillStyle: 'solid',
        strokeStyle: 'solid', roughness: 0.8, font: 'sans-serif', radius: 10, background: 'solid-light'
      },
      ink: {
        color: isLightTheme ? '#1d4ed8' : '#93c5fd', fillColor: 'transparent', fillStyle: 'transparent',
        strokeStyle: 'dashed', roughness: 2.5, font: 'marker', radius: 0, background: 'blackboard'
      }
    };

    const style = presets[preset];
    setCurrentColor(style.color);
    setDefaultFillColor(style.fillColor);
    setDefaultFillStyle(style.fillStyle);
    setDefaultStrokeStyle(style.strokeStyle);
    setDefaultRoughness(style.roughness);
    setDefaultFontFamily(style.font);
    setDefaultBorderRadius(style.radius);
    setBackgroundStyle(style.background);

    const selected = new Set(stateRef.current.selectedElementIds);
    if (selected.size > 0) {
      setSketchShapes(prev => prev.map(shape => selected.has(shape.id)
        ? { ...shape, color: style.color, fillColor: style.fillColor, fillStyle: style.fillStyle, borderStyle: style.strokeStyle, roughness: style.roughness, borderRadius: style.radius }
        : shape));
      setSketchTexts(prev => prev.map(text => selected.has(text.id)
        ? { ...text, color: style.color, fontFamily: style.font }
        : text));
      setTimeout(() => saveState(), 10);
    }
  }

  // Map screen coordinates to transformed local canvas world coordinates
  function screenToWorld(clientX: number, clientY: number, currentPan = panOffset, currentZoom = zoomScale): Point {
    const viewport = viewportRef.current;
    if (!viewport) return { x: 0, y: 0 };
    const rect = viewport.getBoundingClientRect();
    const cssZoom = rect.width / viewport.clientWidth;
    const screenX = (clientX - rect.left) / cssZoom;
    const screenY = (clientY - rect.top) / cssZoom;
    return {
      x: (screenX - currentPan.x) / currentZoom,
      y: (screenY - currentPan.y) / currentZoom
    };
  }

  // Draw background grids
  function drawGrid() {
    const gridCanvas = gridCanvasRef.current;
    if (!gridCanvas) return;
    const gridCtx = gridCanvas.getContext('2d');
    if (!gridCtx) return;

    const dpr = window.devicePixelRatio || 1;
    const w = gridCanvas.width / dpr;
    const h = gridCanvas.height / dpr;
    
    gridCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gridCtx.clearRect(0, 0, w, h);
    
    const isLightThemeVal = document.documentElement.classList.contains('light-theme');
    
    // Set background color
    if (backgroundStyle === 'solid-dark') {
      gridCtx.fillStyle = '#000000';
      gridCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'solid-light') {
      gridCtx.fillStyle = '#ffffff';
      gridCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'blackboard') {
      gridCtx.fillStyle = '#182d27'; // Slate Green
      gridCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'blueprint') {
      gridCtx.fillStyle = '#0f2c59'; // Blueprint Blue
      gridCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'dot-grid' || backgroundStyle === 'line-grid' || backgroundStyle === 'isometric-grid') {
      gridCtx.fillStyle = isLightThemeVal ? 'rgba(255, 255, 255, 0.85)' : 'rgba(24, 24, 30, 0.7)';
      gridCtx.fillRect(0, 0, w, h);
    } else {
      // The legacy "transparent" value now means an opaque surface that follows
      // the app theme. Keeping the persisted value avoids breaking saved sketches.
      gridCtx.fillStyle = isLightThemeVal ? '#ffffff' : '#000000';
      gridCtx.fillRect(0, 0, w, h);
    }
    
    // Set grid color
    let gridStyleColor = '';
    let gridStyleLineColor = '';
    if (backgroundStyle === 'blackboard') {
      gridStyleColor = 'rgba(235, 230, 215, 0.15)'; // Chalk-like dots
      gridStyleLineColor = 'rgba(235, 230, 215, 0.08)'; // Chalk-like lines
    } else if (backgroundStyle === 'blueprint') {
      gridStyleColor = 'rgba(100, 210, 255, 0.25)'; // Blueprint dots
      gridStyleLineColor = 'rgba(100, 210, 255, 0.15)'; // Blueprint lines
    } else {
      gridStyleColor = isLightThemeVal ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.15)';
      gridStyleLineColor = isLightThemeVal ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.06)';
    }

    const scaledSpacing = gridSpacing * zoomScale;
    
    if (backgroundStyle === 'dot-grid') {
      gridCtx.fillStyle = gridStyleColor;
      const startX = panOffset.x % scaledSpacing;
      const startY = panOffset.y % scaledSpacing;
      const dotRadius = Math.max(0.75, 1 * zoomScale);
      
      const limitX = w + scaledSpacing;
      const limitY = h + scaledSpacing;
      for (let x = startX - scaledSpacing; x < limitX; x += scaledSpacing) {
        for (let y = startY - scaledSpacing; y < limitY; y += scaledSpacing) {
          if (x < 0 || y < 0 || x > w || y > h) continue;
          gridCtx.beginPath();
          gridCtx.arc(x, y, dotRadius, 0, Math.PI * 2);
          gridCtx.fill();
        }
      }
    } else if (backgroundStyle === 'line-grid' || backgroundStyle === 'blackboard' || backgroundStyle === 'blueprint') {
      gridCtx.strokeStyle = gridStyleLineColor;
      gridCtx.lineWidth = Math.max(0.5, 1 * zoomScale);
      
      const startX = panOffset.x % scaledSpacing;
      const startY = panOffset.y % scaledSpacing;
      
      const limitX = w + scaledSpacing;
      const limitY = h + scaledSpacing;
      
      for (let x = startX - scaledSpacing; x < limitX; x += scaledSpacing) {
        gridCtx.beginPath();
        gridCtx.moveTo(x, 0);
        gridCtx.lineTo(x, h);
        gridCtx.stroke();
      }
      for (let y = startY - scaledSpacing; y < limitY; y += scaledSpacing) {
        gridCtx.beginPath();
        gridCtx.moveTo(0, y);
        gridCtx.lineTo(w, y);
        gridCtx.stroke();
      }
    } else if (backgroundStyle === 'isometric-grid') {
      gridCtx.fillStyle = gridStyleColor;
      const colSpacing = gridSpacing * zoomScale;
      const rowSpacing = colSpacing * 0.866025;
      const dotRadius = Math.max(0.75, 1 * zoomScale);
      
      const startRow = Math.floor(-panOffset.y / rowSpacing) - 1;
      const endRow = Math.ceil((h - panOffset.y) / rowSpacing) + 1;
      const startCol = Math.floor(-panOffset.x / colSpacing) - 1;
      const endCol = Math.ceil((w - panOffset.x) / colSpacing) + 1;
      
      for (let r = startRow; r <= endRow; r++) {
        const y = r * rowSpacing + panOffset.y;
        const xShift = (r % 2 === 0) ? 0 : colSpacing / 2;
        
        for (let c = startCol; c <= endCol; c++) {
          const x = c * colSpacing + xShift + panOffset.x;
          if (x < 0 || y < 0 || x > w || y > h) continue;
          gridCtx.beginPath();
          gridCtx.arc(x, y, dotRadius, 0, Math.PI * 2);
          gridCtx.fill();
        }
      }
    }
  }

  function getTextBounds(text: SketchText) {
    const lines = text.value.split('\n');
    let maxLen = 0;
    lines.forEach(l => { if (l.length > maxLen) maxLen = l.length; });
    const w = maxLen * text.fontSize * 0.55 + 12;
    const h = lines.length * text.fontSize * 1.25 + 6;
    return { w, h };
  }

  function getArrowStart(arrow: SketchArrow): Point | null {
    if (arrow.fromTextId) {
      const text = sketchTexts.find(t => t.id === arrow.fromTextId);
      if (text) {
        const bounds = getTextBounds(text);
        return { x: text.x + bounds.w / 2 + (arrow.offsetX ?? 0), y: text.y + bounds.h / 2 + (arrow.offsetY ?? 0) };
      }
      return null;
    }
    if (arrow.fromShapeId) {
      const shape = sketchShapes.find(s => s.id === arrow.fromShapeId);
      if (shape) {
        return { x: shape.x + shape.width / 2 + (arrow.offsetX ?? 0), y: shape.y + shape.height / 2 + (arrow.offsetY ?? 0) };
      }
      return null;
    }
    return arrow.fromPoint ? { x: arrow.fromPoint.x + (arrow.offsetX ?? 0), y: arrow.fromPoint.y + (arrow.offsetY ?? 0) } : null;
  }

  function getArrowEnd(arrow: SketchArrow): Point | null {
    if (arrow.toTextId) {
      const text = sketchTexts.find(t => t.id === arrow.toTextId);
      if (text) {
        const bounds = getTextBounds(text);
        return { x: text.x + bounds.w / 2 + (arrow.offsetX ?? 0), y: text.y + bounds.h / 2 + (arrow.offsetY ?? 0) };
      }
      return null;
    }
    if (arrow.toShapeId) {
      const shape = sketchShapes.find(s => s.id === arrow.toShapeId);
      if (shape) {
        return { x: shape.x + shape.width / 2 + (arrow.offsetX ?? 0), y: shape.y + shape.height / 2 + (arrow.offsetY ?? 0) };
      }
      return null;
    }
    return arrow.toPoint ? { x: arrow.toPoint.x + (arrow.offsetX ?? 0), y: arrow.toPoint.y + (arrow.offsetY ?? 0) } : null;
  }

  function drawShapeOnCanvas(
    ctx: CanvasRenderingContext2D,
    shape: SketchShape,
    x: number,
    y: number,
    w: number,
    h: number,
    borderW: number
  ) {
    const rand = createSeededRandom(shape.id);
    ctx.save();
    ctx.globalAlpha = shape.opacity;

    if (shape.type === 'image') {
      if (shape.imageUrl) {
        let img = imageElementCache[shape.imageUrl];
        if (!img) {
          img = new Image();
          img.src = shape.imageUrl;
          img.onload = () => {
            imageElementCache[shape.imageUrl!] = img;
            redraw();
          };
          imageElementCache[shape.imageUrl] = img;
        }
        if (img.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, x, y, w, h);
        }
      }
      ctx.restore();
      return;
    }

    ctx.strokeStyle = shape.color;
    ctx.lineWidth = borderW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const borderStyle = shape.borderStyle || 'solid';
    if (borderStyle === 'dashed') {
      ctx.setLineDash([6 * (borderW / 2), 6 * (borderW / 2)]);
    } else if (borderStyle === 'dotted') {
      ctx.setLineDash([1.5 * (borderW / 2), 4.5 * (borderW / 2)]);
    } else {
      ctx.setLineDash([]);
    }

    let fillStyle = 'transparent';
    if (shape.fillColor === 'glass') {
      fillStyle = isLightTheme ? 'rgba(255, 255, 255, 0.45)' : 'rgba(24, 24, 30, 0.45)';
    } else if (shape.fillColor === 'transparent') {
      fillStyle = 'transparent';
    } else if (shape.fillColor === 'tint' || shape.fillColor.endsWith('22')) {
      fillStyle = shape.color + '22';
    } else {
      fillStyle = shape.fillColor;
    }

    const drawRectPath = () => {
      const r = shape.borderRadius || 0;
      if (r > 0) {
        ctx.roundRect(x, y, w, h, r);
      } else {
        ctx.rect(x, y, w, h);
      }
    };

    const drawCirclePath = () => {
      ctx.arc(x + w / 2, y + h / 2, Math.max(w, h) / 2, 0, Math.PI * 2);
    };

    const drawDiamondPath = () => {
      ctx.moveTo(x + w / 2, y);
      ctx.lineTo(x + w, y + h / 2);
      ctx.lineTo(x + w / 2, y + h);
      ctx.lineTo(x, y + h / 2);
      ctx.closePath();
    };

    const drawPolygonPath = (sides: number, rotation: number) => {
      const cx = x + w / 2;
      const cy = y + h / 2;
      const radiusX = w / 2;
      const radiusY = h / 2;
      ctx.moveTo(cx + Math.cos(rotation) * radiusX, cy + Math.sin(rotation) * radiusY);
      for (let i = 1; i < sides; i++) {
        const angle = rotation + (i * Math.PI * 2) / sides;
        ctx.lineTo(cx + Math.cos(angle) * radiusX, cy + Math.sin(angle) * radiusY);
      }
      ctx.closePath();
    };

    const drawStarPath = () => {
      const cx = x + w / 2;
      const cy = y + h / 2;
      const outerX = w / 2;
      const outerY = h / 2;
      const innerX = outerX * 0.44;
      const innerY = outerY * 0.44;
      const rotation = -Math.PI / 2;
      ctx.moveTo(cx + Math.cos(rotation) * outerX, cy + Math.sin(rotation) * outerY);
      for (let i = 1; i < 10; i++) {
        const angle = rotation + (i * Math.PI) / 5;
        const rx = i % 2 === 0 ? outerX : innerX;
        const ry = i % 2 === 0 ? outerY : innerY;
        ctx.lineTo(cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry);
      }
      ctx.closePath();
    };

    const fillStyleType = shape.fillStyle || (shape.fillColor === 'tint' ? 'hachure' : 'solid');
    const roughness = shape.roughness !== undefined ? shape.roughness : 1.5;

    // Draw Fill
    if (fillStyle !== 'transparent') {
      if (fillStyleType === 'hachure' || fillStyleType === 'cross-hatch') {
        ctx.strokeStyle = shape.fillColor === 'glass' ? (isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)') : (shape.color + '44');
        ctx.lineWidth = borderW * 0.7;
        const fillPath = shape.type === 'circle'
          ? drawCirclePath
          : shape.type === 'diamond'
            ? drawDiamondPath
            : shape.type === 'triangle'
              ? () => drawPolygonPath(3, -Math.PI / 2)
              : shape.type === 'hexagon'
                ? () => drawPolygonPath(6, -Math.PI / 2)
                : shape.type === 'pentagon'
                  ? () => drawPolygonPath(5, -Math.PI / 2)
                  : shape.type === 'octagon'
                    ? () => drawPolygonPath(8, -Math.PI / 2)
                    : shape.type === 'star'
                      ? drawStarPath
                  : drawRectPath;
        
        fillSketchyHachure(ctx, x, y, w, h, fillPath, rand, 8, Math.PI / 4);
        if (fillStyleType === 'cross-hatch') {
          fillSketchyHachure(ctx, x, y, w, h, fillPath, rand, 8, -Math.PI / 4);
        }
      } else {
        ctx.fillStyle = fillStyle;
        ctx.beginPath();
        if (shape.type === 'circle') drawCirclePath();
        else if (shape.type === 'diamond') drawDiamondPath();
        else if (shape.type === 'triangle') drawPolygonPath(3, -Math.PI / 2);
        else if (shape.type === 'hexagon') drawPolygonPath(6, -Math.PI / 2);
        else if (shape.type === 'pentagon') drawPolygonPath(5, -Math.PI / 2);
        else if (shape.type === 'octagon') drawPolygonPath(8, -Math.PI / 2);
        else if (shape.type === 'star') drawStarPath();
        else drawRectPath();
        ctx.fill();
      }
    }

    // Draw Stroke
    if (borderStyle !== 'none') {
      ctx.strokeStyle = shape.color;
      if (shape.type === 'circle') {
        drawSketchyEllipse(ctx, x + w / 2, y + h / 2, w / 2, h / 2, rand, roughness);
      } else if (['triangle', 'hexagon', 'pentagon', 'octagon', 'star'].includes(shape.type)) {
        const sides = shape.type === 'triangle' ? 3 : shape.type === 'hexagon' ? 6 : shape.type === 'pentagon' ? 5 : shape.type === 'octagon' ? 8 : 10;
        if (shape.type === 'star') {
          drawStarPath();
          ctx.stroke();
        } else {
          drawPolygonPath(sides, -Math.PI / 2);
          ctx.stroke();
        }
      } else if (shape.type === 'diamond') {
        drawSketchyLine(ctx, x + w / 2, y, x + w, y + h / 2, rand, roughness);
        drawSketchyLine(ctx, x + w, y + h / 2, x + w / 2, y + h, rand, roughness);
        drawSketchyLine(ctx, x + w / 2, y + h, x, y + h / 2, rand, roughness);
        drawSketchyLine(ctx, x, y + h / 2, x + w / 2, y, rand, roughness);
      } else {
        const r = shape.borderRadius || 0;
        if (r > 0) {
          drawSketchyRoundRect(ctx, x, y, w, h, r, rand, roughness);
        } else {
          drawSketchyLine(ctx, x, y, x + w, y, rand, roughness);
          drawSketchyLine(ctx, x + w, y, x + w, y + h, rand, roughness);
          drawSketchyLine(ctx, x + w, y + h, x, y + h, rand, roughness);
          drawSketchyLine(ctx, x, y + h, x, y, rand, roughness);
        }
      }
    }

    ctx.restore();
  }

  function drawArrow(targetCtx: CanvasRenderingContext2D, arrow: SketchArrow) {
    const start = getArrowStart(arrow);
    const end = getArrowEnd(arrow);
    if (!start || !end) return;

    const rand = createSeededRandom(arrow.id);
    targetCtx.save();
    targetCtx.strokeStyle = arrow.color;
    targetCtx.fillStyle = arrow.color;
    targetCtx.lineWidth = 2.5;
    targetCtx.globalAlpha = arrow.opacity;
    targetCtx.lineCap = 'round';
    targetCtx.lineJoin = 'round';

    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const dist = Math.sqrt(dx * dx + dy * dy);

    if (dist > 20) {
      const shorten = (arrow.toTextId || arrow.toShapeId) ? 32 : 6;
      const newEndX = end.x - (dx / dist) * shorten;
      const newEndY = end.y - (dy / dist) * shorten;

      // Draw sketchy line for shaft
      drawSketchyLine(targetCtx, start.x, start.y, newEndX, newEndY, rand, 1.3);

      // Draw arrowhead if it is an arrow (not type === 'line')
      if (arrow.type !== 'line') {
        const angle = Math.atan2(newEndY - start.y, newEndX - start.x);
        const arrowSize = 10;
        const leftX = newEndX - arrowSize * Math.cos(angle - Math.PI / 6);
        const leftY = newEndY - arrowSize * Math.sin(angle - Math.PI / 6);
        const rightX = newEndX - arrowSize * Math.cos(angle + Math.PI / 6);
        const rightY = newEndY - arrowSize * Math.sin(angle + Math.PI / 6);

        drawSketchyLine(targetCtx, newEndX, newEndY, leftX, leftY, rand, 1.0);
        drawSketchyLine(targetCtx, newEndX, newEndY, rightX, rightY, rand, 1.0);
        drawSketchyLine(targetCtx, leftX, leftY, rightX, rightY, rand, 1.0);
      }
    }
    targetCtx.restore();
  }

  function getDistanceToLine(p: Point, a: Point, b: Point): number {
    const A = p.x - a.x;
    const B = p.y - a.y;
    const C = b.x - a.x;
    const D = b.y - a.y;
    
    const dot = A * C + B * D;
    const len_sq = C * C + D * D;
    let param = -1;
    if (len_sq !== 0) param = dot / len_sq;
    
    let xx, yy;
    if (param < 0) {
      xx = a.x;
      yy = a.y;
    } else if (param > 1) {
      xx = b.x;
      yy = b.y;
    } else {
      xx = a.x + param * C;
      yy = a.y + param * D;
    }
    
    const dx = p.x - xx;
    const dy = p.y - yy;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function redraw() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const activeCtx = canvas.getContext('2d');
    if (!activeCtx) return;
    
    const dpr = window.devicePixelRatio || 1;
    
    // Reset the backing store before repainting instead of relying on a
    // transformed clearRect. Shape fills can use clipping paths and the
    // browser may retain stale transparent/composited pixels when a shape is
    // moved rapidly over the same canvas. Assigning the existing dimensions
    // clears the bitmap and its clip state in one operation, so a drag frame
    // can never accumulate the previous hachure/cross-hatch pattern.
    canvas.width = canvas.width;
    canvas.height = canvas.height;
    // Apply zoom, pan, and device-pixel-ratio transform after the reset.
    activeCtx.setTransform(zoomScale * dpr, 0, 0, zoomScale * dpr, panOffset.x * dpr, panOffset.y * dpr);

    // Set high-quality image smoothing for crisp renderings
    activeCtx.imageSmoothingEnabled = true;
    activeCtx.imageSmoothingQuality = 'high';
    
    // Draw all strokes
    strokes.forEach(stroke => {
      if (!stroke.points || stroke.points.length === 0) return;
      
      activeCtx.lineCap = 'round';
      activeCtx.lineJoin = 'round';
      
      if (stroke.isEraser) {
        activeCtx.globalCompositeOperation = 'destination-out';
        activeCtx.lineWidth = stroke.width * ERASER_WIDTH_FACTOR;
        activeCtx.globalAlpha = 1.0;
      } else {
        activeCtx.globalCompositeOperation = 'source-over';
        activeCtx.strokeStyle = stroke.color;
        activeCtx.lineWidth = stroke.width;
        activeCtx.globalAlpha = stroke.opacity;
      }
      
      activeCtx.beginPath();
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        activeCtx.arc(p.x, p.y, activeCtx.lineWidth / 2, 0, Math.PI * 2);
        activeCtx.fillStyle = stroke.isEraser ? 'rgba(0,0,0,0)' : stroke.color;
        activeCtx.fill();
      } else if (stroke.points.length === 2) {
        activeCtx.moveTo(stroke.points[0].x, stroke.points[0].y);
        activeCtx.lineTo(stroke.points[1].x, stroke.points[1].y);
        activeCtx.stroke();
      } else {
        activeCtx.moveTo(stroke.points[0].x, stroke.points[0].y);
        const firstMidX = (stroke.points[0].x + stroke.points[1].x) / 2;
        const firstMidY = (stroke.points[0].y + stroke.points[1].y) / 2;
        activeCtx.lineTo(firstMidX, firstMidY);
        
        for (let i = 1; i < stroke.points.length - 1; i++) {
          const xc = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
          const yc = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
          activeCtx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, xc, yc);
        }
        activeCtx.lineTo(stroke.points[stroke.points.length - 1].x, stroke.points[stroke.points.length - 1].y);
        activeCtx.stroke();
      }
    });
    
    // Reset global composite and alpha
    activeCtx.globalCompositeOperation = 'source-over';
    activeCtx.globalAlpha = 1.0;

    // Draw connection lines/arrows
    arrows.forEach(arrow => {
      drawArrow(activeCtx, arrow);
    });

    // Draw all shapes sketchily
    sketchShapes.forEach(shape => {
      drawShapeOnCanvas(
        activeCtx,
        shape,
        shape.x,
        shape.y,
        shape.width,
        shape.height,
        shape.strokeWidth || 2
      );
    });

    // Draw active connecting preview line
    if (connecting && connectingCurrentPoint) {
      activeCtx.save();
      activeCtx.strokeStyle = currentColor;
      activeCtx.lineWidth = 2;
      activeCtx.setLineDash([4, 4]);
      activeCtx.globalAlpha = 0.6;
      activeCtx.fillStyle = currentColor;
      
      let startX = 0;
      let startY = 0;
      if (connectingFromId) {
        const textFrom = sketchTexts.find(t => t.id === connectingFromId);
        if (textFrom) {
          const bounds = getTextBounds(textFrom);
          startX = textFrom.x + bounds.w / 2;
          startY = textFrom.y + bounds.h / 2;
        }
      } else if (connectingFromShapeId) {
        const shapeFrom = sketchShapes.find(s => s.id === connectingFromShapeId);
        if (shapeFrom) {
          startX = shapeFrom.x + shapeFrom.width / 2;
          startY = shapeFrom.y + shapeFrom.height / 2;
        }
      } else if (connectingStartPoint) {
        startX = connectingStartPoint.x;
        startY = connectingStartPoint.y;
      }
      
      const dx = connectingCurrentPoint.x - startX;
      const dy = connectingCurrentPoint.y - startY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > 10) {
        activeCtx.beginPath();
        activeCtx.moveTo(startX, startY);
        activeCtx.lineTo(connectingCurrentPoint.x, connectingCurrentPoint.y);
        activeCtx.stroke();
        
        // Draw preview arrowhead
        if (currentTool !== 'line') {
          const angle = Math.atan2(dy, dx);
          activeCtx.beginPath();
          activeCtx.moveTo(connectingCurrentPoint.x, connectingCurrentPoint.y);
          activeCtx.lineTo(connectingCurrentPoint.x - 6 * Math.cos(angle - Math.PI / 6), connectingCurrentPoint.y - 6 * Math.sin(angle - Math.PI / 6));
          activeCtx.lineTo(connectingCurrentPoint.x - 6 * Math.cos(angle + Math.PI / 6), connectingCurrentPoint.y - 6 * Math.sin(angle + Math.PI / 6));
          activeCtx.closePath();
          activeCtx.fill();
        }
      }
      activeCtx.restore();
    }

    // Draw active drawing shape preview outline
    if (drawingShape && shapeStartPoint && shapeCurrentPoint) {
      activeCtx.save();
      activeCtx.strokeStyle = currentColor;
      activeCtx.lineWidth = Math.max(1.5, brushSize * 0.4);
      activeCtx.setLineDash([4, 4]);
      activeCtx.globalAlpha = 0.6;
      
      const x = Math.min(shapeStartPoint.x, shapeCurrentPoint.x);
      const y = Math.min(shapeStartPoint.y, shapeCurrentPoint.y);
      const w = Math.abs(shapeCurrentPoint.x - shapeStartPoint.x);
      const h = Math.abs(shapeCurrentPoint.y - shapeStartPoint.y);
      
      activeCtx.beginPath();
      if (currentTool === 'rectangle') {
        activeCtx.rect(x, y, w, h);
      } else if (currentTool === 'circle') {
        activeCtx.arc(x + w / 2, y + h / 2, Math.max(w, h) / 2, 0, Math.PI * 2);
      } else if (currentTool === 'diamond') {
        activeCtx.moveTo(x + w / 2, y);
        activeCtx.lineTo(x + w, y + h / 2);
        activeCtx.lineTo(x + w / 2, y + h);
        activeCtx.lineTo(x, y + h / 2);
        activeCtx.closePath();
      } else if (['triangle', 'hexagon', 'pentagon', 'octagon', 'star'].includes(currentTool)) {
        const sides = currentTool === 'triangle' ? 3 : currentTool === 'hexagon' ? 6 : currentTool === 'pentagon' ? 5 : currentTool === 'octagon' ? 8 : 10;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const rotation = -Math.PI / 2;
        for (let i = 0; i < sides; i++) {
          const angle = rotation + (i * Math.PI * 2) / sides;
          const outerX = w / 2;
          const outerY = h / 2;
          const innerX = outerX * 0.44;
          const innerY = outerY * 0.44;
          const radiusX = currentTool === 'star' && i % 2 === 1 ? innerX : outerX;
          const radiusY = currentTool === 'star' && i % 2 === 1 ? innerY : outerY;
          const px = cx + Math.cos(angle) * radiusX;
          const py = cy + Math.sin(angle) * radiusY;
          if (i === 0) activeCtx.moveTo(px, py);
          else activeCtx.lineTo(px, py);
        }
        activeCtx.closePath();
      }
      activeCtx.stroke();
      activeCtx.restore();
    }
  }

  // Save state to undo history
  function saveState(projectId: string | null | undefined = resolveStorageProjectId()) {
    const stateObj = createPersistedState();
    const stateStr = JSON.stringify(stateObj);

    // Pointer-driven actions can schedule more than one save while React is
    // settling related state updates (for example, erasing a shape and its
    // connectors). Identical snapshots must still persist, but they should not
    // consume extra undo clicks.
    if (undoStackRef.current[undoStackRef.current.length - 1] !== stateStr) {
      undoStackRef.current.push(stateStr);
      if (undoStackRef.current.length > 50) {
        undoStackRef.current.shift();
      }
    }
    setCanUndo(undoStackRef.current.length > 0);
    
    redoStackRef.current = [];
    setCanRedo(false);

    persistStateString(stateStr, projectId);
  }

  // Restore drawing state
  function restoreState(
    stateStr: string,
    options: { persist?: boolean; projectId?: string | null } = {}
  ) {
    try {
      const stateObj = JSON.parse(stateStr) as PersistedSketchState;
      setBackgroundStyle(stateObj.backgroundStyle ?? 'transparent');
      setGridSpacing(stateObj.gridSpacing ?? 24);
      setSnapToGrid(stateObj.snapToGrid ?? false);
      setZoomScale(stateObj.zoomScale ?? 1.0);
      setPanOffset(stateObj.panOffset ?? { x: 0, y: 0 });
      setStrokes(stateObj.strokes ?? []);
      setSketchTexts(stateObj.texts ?? []);
      setArrows(stateObj.arrows ?? []);
      setSketchShapes(stateObj.shapes ?? []);
      setSketchGroups(stateObj.groups ?? []);
      setSelectedElementIds([]);
      if (options.persist !== false) {
        persistStateString(stateStr, options.projectId);
      }
    } catch (e) {
      console.error('Failed to restore state:', e);
    }
  }

  // Load sketch from local storage
  function loadSavedSketch(projectId: string | null | undefined = resolveStorageProjectId()) {
    resetCanvasDocument();
    if (typeof localStorage === 'undefined') return;

    const resolvedProjectId = resolveStorageProjectId(projectId);
    if (!resolvedProjectId) return;

    const projectKey = getSketchStorageKey(resolvedProjectId);
    const savedProjectState = localStorage.getItem(projectKey);
    if (savedProjectState) {
      restoreState(savedProjectState, { persist: false, projectId: resolvedProjectId });
      undoStackRef.current = [savedProjectState];
      setCanUndo(true);
      return;
    }

    const legacyOwner = localStorage.getItem(LEGACY_SKETCH_OWNER_KEY);
    if (!legacyOwner || legacyOwner === resolvedProjectId) {
      const legacyState = localStorage.getItem(LEGACY_SKETCH_STATE_V3_KEY) ?? localStorage.getItem(LEGACY_SKETCH_STATE_V2_KEY);
      if (legacyState) {
        restoreState(legacyState, { persist: false, projectId: resolvedProjectId });
        undoStackRef.current = [legacyState];
        setCanUndo(true);
        persistStateString(legacyState, resolvedProjectId);
        localStorage.setItem(LEGACY_SKETCH_OWNER_KEY, resolvedProjectId);
      }
    }
  }

  // Export drawing data to JSON file
  function exportJSON() {
    try {
      const s = stateRef.current;
      const data = {
        version: '1.1.0',
        backgroundStyle: s.backgroundStyle,
        gridSpacing: s.gridSpacing,
        snapToGrid: s.snapToGrid,
        zoomScale: s.zoomScale,
        panOffset: s.panOffset,
        strokes: s.strokes,
        sketchTexts: s.sketchTexts,
        arrows: s.arrows,
        sketchShapes: s.sketchShapes
      };
      const jsonString = JSON.stringify(data, null, 2);
      const blob = new Blob([jsonString], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      
      const a = document.createElement('a');
      a.href = url;
      const dateStr = new Date().toISOString().slice(0, 10);
      a.download = `soryq-canvas-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      
      setShowSettingsDropdown(false);
      showToast('Canvas exported successfully', 'success');
    } catch (err) {
      console.error('Failed to export canvas:', err);
      showToast('Failed to export canvas', 'error');
    }
  }

  // Import drawing data from JSON file
  function handleJSONImport(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    if (!input.files || input.files.length === 0) return;
    
    const file = input.files[0];
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        const data = JSON.parse(text);
        
        if (data.backgroundStyle !== undefined) setBackgroundStyle(data.backgroundStyle);
        if (data.gridSpacing !== undefined) setGridSpacing(data.gridSpacing);
        if (data.snapToGrid !== undefined) setSnapToGrid(data.snapToGrid);
        if (data.zoomScale !== undefined) setZoomScale(data.zoomScale);
        if (data.panOffset !== undefined) setPanOffset(data.panOffset);
        if (Array.isArray(data.strokes)) setStrokes(data.strokes);
        if (Array.isArray(data.sketchTexts)) setSketchTexts(data.sketchTexts);
        if (Array.isArray(data.arrows)) setArrows(data.arrows);
        if (Array.isArray(data.sketchShapes)) {
          setSketchShapes(data.sketchShapes);
        } else {
          setSketchShapes([]);
        }
        
        saveState();
        setShowSettingsDropdown(false);
        showToast('Canvas imported successfully', 'success');
      } catch (err) {
        console.error('Failed to import canvas:', err);
        showToast('Invalid file format or corrupted canvas data', 'error');
      }
    };
    reader.readAsText(file);
    input.value = '';
  }

  // Import an image onto the canvas as an image shape
  function handleImageImport(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (!dataUrl) return;

      const img = new Image();
      img.src = dataUrl;
      img.onload = () => {
        const viewport = viewportRef.current;
        const rect = viewport ? viewport.getBoundingClientRect() : { width: 800, height: 600 };
        const centerWorldX = (-panOffset.x + rect.width / 2) / zoomScale;
        const centerWorldY = (-panOffset.y + rect.height / 2) / zoomScale;

        let w = img.naturalWidth || 300;
        let h = img.naturalHeight || 200;
        const maxDim = 400;
        if (w > maxDim || h > maxDim) {
          const ratio = w / h;
          if (w > h) {
            w = maxDim;
            h = maxDim / ratio;
          } else {
            h = maxDim;
            w = maxDim * ratio;
          }
        }

        const newImageShape: SketchShape = {
          id: `image-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
          type: 'image',
          x: centerWorldX - w / 2,
          y: centerWorldY - h / 2,
          width: w,
          height: h,
          color: '#ffffff',
          fillColor: 'transparent',
          borderStyle: 'none',
          borderRadius: 0,
          opacity: 1.0,
          text: '',
          imageUrl: dataUrl
        };

        setSketchShapes(prev => [...prev, newImageShape]);
        setSelectedElementIds([newImageShape.id]);
        setSelectedShapeId(newImageShape.id);
        setCurrentTool('select');

        if (imageInputRef.current) {
          imageInputRef.current.value = '';
        }

        setTimeout(() => saveState(), 10);
      };
    };
    reader.readAsDataURL(file);
  }

  // Commit text inputs into floating draggable divs
  function commitText(projectId: string | null | undefined = resolveStorageProjectId()) {
    if (!activeTextInput) return;
    const trimmed = activeTextInput.value.trim();
    if (trimmed) {
      const newText: SketchText = {
        id: Math.random().toString(36).substring(2, 9),
        x: activeTextInput.x,
        y: activeTextInput.y,
        value: trimmed,
        color: currentColor,
        fontSize: Math.max(13, brushSize * 2.5),
        opacity: brushOpacity,
        fontFamily: defaultFontFamily
      };
      setSketchTexts(prev => {
        const next = [...prev, newText];
        // Timeout to ensure state resolves before persisting
        setTimeout(() => {
          saveState(projectId);
        }, 10);
        return next;
      });
    }
    setActiveTextInput(null);
  }

  // Pointer down (start drawing, typing, or panning)
  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    if (
      !target.closest('.floating-shape') &&
      !target.closest('.floating-text') &&
      !target.closest('.sketch-style-panel') &&
      !target.closest('.sketch-toolbar') &&
      !target.closest('.sketch-bottom-left-panel') &&
      !target.closest('.sketch-top-right-panel') &&
      !target.closest('.settings-dropdown-panel')
    ) {
      setSelectedShapeId(null);
      setSelectedTextId(null);
      setSelectedArrowId(null);
      setSelectedElementIds([]);
    }

    if (e.button === 1 || e.button === 2 || currentTool === 'pan' || spacePressed) {
      // Pan mode
      setPanning(true);
      panStartRef.current = { x: e.clientX - panOffset.x, y: e.clientY - panOffset.y };
      try {
        viewportRef.current?.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (e.button !== 0) return; // Only draw/type with left click
    if (!canvasRef.current || !viewportRef.current) return;

    const worldCoords = screenToWorld(e.clientX, e.clientY);

    if (currentTool === 'eraser') {
      e.preventDefault();
      erasingRef.current = true;
      eraserChangedRef.current = false;
      try {
        viewportRef.current.setPointerCapture(e.pointerId);
      } catch {}
      eraseAtPoint(worldCoords, e.clientX, e.clientY);
      return;
    }

    if (currentTool === 'select') {
      const hitArrow = [...arrows].reverse().find((arrow) => {
        const start = getArrowStart(arrow);
        const end = getArrowEnd(arrow);
        return start && end && getDistanceToLine(worldCoords, start, end) < 14;
      });
      if (hitArrow) {
        e.preventDefault();
        e.stopPropagation();
        setSelectedElementIds([hitArrow.id]);
        setSelectedArrowId(hitArrow.id);
        setSelectedShapeId(null);
        setSelectedTextId(null);
        draggingArrowIdRef.current = hitArrow.id;
        dragArrowStartRef.current = { x: e.clientX, y: e.clientY };
        dragArrowOffsetStartRef.current = { x: hitArrow.offsetX ?? 0, y: hitArrow.offsetY ?? 0 };
        try {
          viewportRef.current.setPointerCapture(e.pointerId);
        } catch {}
        window.addEventListener('pointermove', handleArrowDragMove);
        window.addEventListener('pointerup', handleArrowDragUp);
        window.addEventListener('pointercancel', handleArrowDragUp);
        return;
      }
    }

      if (['rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(currentTool)) {
      e.preventDefault();
      if (activeTextInput) {
        commitText();
      }
      setDrawingShape(true);
      setShapeStartPoint(worldCoords);
      setShapeCurrentPoint(worldCoords);
      try {
        viewportRef.current.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (currentTool === 'connector' || currentTool === 'line') {
      e.preventDefault();
      if (activeTextInput) {
        commitText();
      }
      setConnectingStartPoint(worldCoords);
      setConnectingCurrentPoint(worldCoords);
      setConnecting(true);
      setConnectingFromId(null);
      setConnectingFromShapeId(null);
      try {
        viewportRef.current.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (currentTool === 'text') {
      e.preventDefault();
      if (activeTextInput) {
        commitText();
      }
      setActiveTextInput({ x: worldCoords.x, y: worldCoords.y, value: '' });
      return;
    }

    if (activeTextInput) {
      commitText();
    }

    // Don't start freeform drawing if in select tool
    if (currentTool === 'select') return;

    try {
      viewportRef.current.setPointerCapture(e.pointerId);
    } catch {}

    drawingRef.current = true;
    currentStrokeRef.current = {
      points: [worldCoords],
      color: currentColor,
      width: brushSize,
      opacity: brushOpacity,
      isEraser: false
    };

    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(zoomScale * dpr, 0, 0, zoomScale * dpr, panOffset.x * dpr, panOffset.y * dpr);
    
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = currentColor;
    ctx.lineWidth = brushSize;
    ctx.globalAlpha = brushOpacity;

    ctx.beginPath();
    ctx.arc(worldCoords.x, worldCoords.y, ctx.lineWidth / 2, 0, Math.PI * 2);
    ctx.fillStyle = currentColor;
    ctx.fill();
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (panning) {
      setPanOffset({
        x: e.clientX - panStartRef.current.x,
        y: e.clientY - panStartRef.current.y
      });
      return;
    }

    if (drawingShape) {
      setShapeCurrentPoint(screenToWorld(e.clientX, e.clientY));
      return;
    }

    if (connecting) {
      setConnectingCurrentPoint(screenToWorld(e.clientX, e.clientY));
      return;
    }

    if (currentTool === 'eraser' && erasingRef.current) {
      eraseAtPoint(screenToWorld(e.clientX, e.clientY), e.clientX, e.clientY);
      return;
    }
    if (currentTool === 'text' || currentTool === 'pan' || currentTool === 'select') return;
    if (!drawingRef.current || !canvasRef.current || !currentStrokeRef.current) return;
    
    const worldCoords = screenToWorld(e.clientX, e.clientY);
    const lastPoint = currentStrokeRef.current.points[currentStrokeRef.current.points.length - 1];
    if (lastPoint && lastPoint.x === worldCoords.x && lastPoint.y === worldCoords.y) return;
    
    currentStrokeRef.current.points.push(worldCoords);

    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(zoomScale * dpr, 0, 0, zoomScale * dpr, panOffset.x * dpr, panOffset.y * dpr);
    
    if (currentTool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = brushSize * ERASER_WIDTH_FACTOR;
      ctx.globalAlpha = 1.0;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = currentColor;
      ctx.lineWidth = brushSize;
      ctx.globalAlpha = brushOpacity;
    }

    const len = currentStrokeRef.current.points.length;
    if (len === 2) {
      ctx.beginPath();
      ctx.moveTo(currentStrokeRef.current.points[0].x, currentStrokeRef.current.points[0].y);
      ctx.lineTo(currentStrokeRef.current.points[1].x, currentStrokeRef.current.points[1].y);
      ctx.stroke();
    } else if (len > 2) {
      const i = len - 2;
      const xc = (currentStrokeRef.current.points[i].x + currentStrokeRef.current.points[i + 1].x) / 2;
      const yc = (currentStrokeRef.current.points[i].y + currentStrokeRef.current.points[i + 1].y) / 2;
      const prev_xc = (currentStrokeRef.current.points[i - 1].x + currentStrokeRef.current.points[i].x) / 2;
      const prev_yc = (currentStrokeRef.current.points[i - 1].y + currentStrokeRef.current.points[i].y) / 2;
      
      ctx.beginPath();
      ctx.moveTo(prev_xc, prev_yc);
      ctx.quadraticCurveTo(currentStrokeRef.current.points[i].x, currentStrokeRef.current.points[i].y, xc, yc);
      ctx.stroke();
    }
  }

  // Pointer up (drawing or panning finished)
  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (erasingRef.current) {
      erasingRef.current = false;
      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {}
      if (eraserChangedRef.current) {
        eraserChangedRef.current = false;
        setTimeout(() => saveState(), 0);
      }
      return;
    }
    if (panning) {
      setPanning(false);
      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (drawingShape) {
      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {}
      
      const start = shapeStartPoint;
      const end = shapeCurrentPoint;
      if (start && end) {
        const x = Math.min(start.x, end.x);
        const y = Math.min(start.y, end.y);
        const width = Math.max(10, Math.abs(end.x - start.x));
        const height = Math.max(10, Math.abs(end.y - start.y));
        
        if (width > 15 || height > 15) {
          // Create new shape
          const newShape: SketchShape = {
            id: Math.random().toString(36).substring(2, 9),
            type: currentTool as 'rectangle' | 'circle' | 'diamond' | 'triangle' | 'hexagon' | 'star' | 'pentagon' | 'octagon',
            x,
            y,
            width,
            height,
            color: currentColor,
            fillColor: defaultFillStyle === 'transparent' ? 'transparent' : (defaultFillStyle === 'solid' ? defaultFillColor : 'tint'),
            borderStyle: defaultStrokeStyle,
            borderRadius: currentTool === 'circle' ? 9999 : (['diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(currentTool) ? 0 : defaultBorderRadius),
            opacity: brushOpacity,
            text: '',
            strokeWidth: defaultStrokeWidth,
            roughness: defaultRoughness,
            fontFamily: defaultFontFamily,
            fillStyle: defaultFillStyle
          };
          
          setSketchShapes(prev => {
            const next = [...prev, newShape];
            setTimeout(() => {
              saveState();
              setCurrentTool('select');
              setSelectedShapeId(newShape.id);
            }, 10);
            return next;
          });
        }
      }
      setDrawingShape(false);
      setShapeStartPoint(null);
      setShapeCurrentPoint(null);
      return;
    }

    if (connecting) {
      try {
        viewportRef.current?.releasePointerCapture(e.pointerId);
      } catch {}

      let targetTextId: string | undefined = undefined;
      let targetShapeId: string | undefined = undefined;
      const targetEl = document.elementFromPoint(e.clientX, e.clientY);
      
      const textEl = targetEl?.closest('.floating-text');
      if (textEl) {
        const id = textEl.getAttribute('data-text-id');
        if (id && id !== connectingFromId) {
          targetTextId = id;
        }
      }
      
      const shapeEl = targetEl?.closest('.floating-shape');
      if (shapeEl) {
        const id = shapeEl.getAttribute('data-shape-id');
        if (id && id !== connectingFromShapeId) {
          targetShapeId = id;
        }
      }

      const worldCoords = screenToWorld(e.clientX, e.clientY);
      const isLineTool = currentTool === 'line';
      const newArrow: SketchArrow = {
        id: Math.random().toString(36).substring(2, 9),
        fromTextId: isLineTool ? undefined : (connectingFromId || undefined),
        fromShapeId: isLineTool ? undefined : (connectingFromShapeId || undefined),
        toTextId: isLineTool ? undefined : targetTextId,
        toShapeId: isLineTool ? undefined : targetShapeId,
        fromPoint: (isLineTool || (!connectingFromId && !connectingFromShapeId)) ? (connectingStartPoint || undefined) : undefined,
        toPoint: (isLineTool || (!targetTextId && !targetShapeId)) ? worldCoords : undefined,
        color: currentColor,
        opacity: brushOpacity,
        type: isLineTool ? 'line' : 'arrow'
      };

      setArrows(prev => {
        const next = [...prev, newArrow];
        setTimeout(() => saveState(), 10);
        return next;
      });

      setConnecting(false);
      setConnectingFromId(null);
      setConnectingFromShapeId(null);
      setConnectingStartPoint(null);
      setConnectingCurrentPoint(null);
      return;
    }

    if (currentTool === 'text' || currentTool === 'pan' || currentTool === 'select') return;
    if (!drawingRef.current || !currentStrokeRef.current) return;
    try {
      viewportRef.current?.releasePointerCapture(e.pointerId);
    } catch {}
    
    drawingRef.current = false;
    const finalStroke = currentStrokeRef.current;
    currentStrokeRef.current = null;
    
    setStrokes(prev => {
      const next = [...prev, finalStroke];
      setTimeout(() => saveState(), 10);
      return next;
    });
  }

  function eraseAtPoint(point: Point, clientX: number, clientY: number) {
    const radius = (brushSize * ERASER_WIDTH_FACTOR) / 2;
    setStrokes((previous) => {
      const next = previous.flatMap((stroke) => eraseStrokeAtPoint(stroke, point, radius));
      if (next.length !== previous.length || next.some((stroke, index) => stroke.points.length !== previous[index]?.points.length)) {
        eraserChangedRef.current = true;
        stateRef.current.strokes = next;
        return next;
      }
      return previous;
    });

    setArrows((previous) => {
      const next = previous.filter((arrow) => {
        const start = getArrowStart(arrow);
        const end = getArrowEnd(arrow);
        return !start || !end || getDistanceToLine(point, start, end) > radius;
      });
      if (next.length !== previous.length) {
        eraserChangedRef.current = true;
        stateRef.current.arrows = next;
        return next;
      }
      return previous;
    });

    const hit = document.elementFromPoint(clientX, clientY);
    const shapeId = hit?.closest('.floating-shape')?.getAttribute('data-shape-id');
    const textId = hit?.closest('.floating-text')?.getAttribute('data-text-id');
    if (shapeId) {
      setSketchShapes((previous) => {
        const next = previous.filter((shape) => shape.id !== shapeId);
        if (next.length !== previous.length) {
          eraserChangedRef.current = true;
          stateRef.current.sketchShapes = next;
        }
        return next;
      });
      setArrows((previous) => {
        const next = previous.filter((arrow) => arrow.fromShapeId !== shapeId && arrow.toShapeId !== shapeId);
        stateRef.current.arrows = next;
        return next;
      });
    }
    if (textId) {
      setSketchTexts((previous) => {
        const next = previous.filter((text) => text.id !== textId);
        if (next.length !== previous.length) {
          eraserChangedRef.current = true;
          stateRef.current.sketchTexts = next;
        }
        return next;
      });
      setArrows((previous) => {
        const next = previous.filter((arrow) => arrow.fromTextId !== textId && arrow.toTextId !== textId);
        stateRef.current.arrows = next;
        return next;
      });
    }
  }

  // Drag text elements
  function startDragText(e: React.PointerEvent<HTMLDivElement>, text: SketchText) {
    if (['pen', 'rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon', 'line', 'text'].includes(currentTool)) return; // Bubble up to canvas to draw/type

    if (currentTool === 'eraser') {
      // Let the pointer event bubble to the viewport's single eraser path.
      // Deleting here as well created two history entries for one gesture.
      return;
    }

    if (currentTool === 'connector') {
      e.stopPropagation();
      e.preventDefault();
      setConnectingFromId(text.id);
      setConnectingFromShapeId(null);
      const worldCoords = screenToWorld(e.clientX, e.clientY);
      setConnectingStartPoint(worldCoords);
      setConnectingCurrentPoint(worldCoords);
      setConnecting(true);
      try {
        viewportRef.current?.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }
    
    e.stopPropagation();
    commitText();
    
    const s = stateRef.current;
    const isAlreadySelected = s.selectedElementIds.includes(text.id);
    const isDeepSelect = e.ctrlKey || e.metaKey;
    
    if (!isAlreadySelected) {
      selectElement(text.id, e.shiftKey, isDeepSelect);
    } else if (e.shiftKey) {
      selectElement(text.id, true, isDeepSelect);
    }

    // Determine what active selected IDs will be (to avoid state async delays)
    let activeSelectionIds = s.selectedElementIds;
    if (!isAlreadySelected) {
      let resolvedIds = [text.id];
      if (!isDeepSelect) {
        const parentGroup = s.sketchGroups.find(g => g.elementIds.includes(text.id));
        if (parentGroup) {
          resolvedIds = [...parentGroup.elementIds];
        }
      }
      if (e.shiftKey) {
        activeSelectionIds = Array.from(new Set([...s.selectedElementIds, ...resolvedIds]));
      } else {
        activeSelectionIds = resolvedIds;
      }
    } else if (e.shiftKey) {
      let resolvedIds = [text.id];
      if (!isDeepSelect) {
        const parentGroup = s.sketchGroups.find(g => g.elementIds.includes(text.id));
        if (parentGroup) {
          resolvedIds = [...parentGroup.elementIds];
        }
      }
      const nextSet = new Set(s.selectedElementIds);
      resolvedIds.forEach(rid => nextSet.delete(rid));
      activeSelectionIds = Array.from(nextSet);
    }

    // Record starting coordinates of all selected elements
    const starts: { [id: string]: { x: number; y: number } } = {};
    activeSelectionIds.forEach(selId => {
      const sh = s.sketchShapes.find(shape => shape.id === selId);
      if (sh) {
        starts[selId] = { x: sh.x, y: sh.y };
      } else {
        const t = s.sketchTexts.find(txt => txt.id === selId);
        if (t) {
          starts[selId] = { x: t.x, y: t.y };
        }
      }
    });
    dragElementStartsRef.current = starts;

    draggingTextIdRef.current = text.id;
    dragStartRef.current = { x: e.clientX, y: e.clientY };

    window.addEventListener('pointermove', handleTextDragMove);
    window.addEventListener('pointerup', handleTextDragUp);
  }

  function handleTextDragMove(e: PointerEvent) {
    const { zoomScale, snapToGrid, backgroundStyle, gridSpacing, selectedElementIds } = stateRef.current;
    if (!draggingTextIdRef.current || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const cssZoom = rect.width / viewportRef.current.clientWidth;
    
    const deltaX = ((e.clientX - dragStartRef.current.x) / cssZoom) / zoomScale;
    const deltaY = ((e.clientY - dragStartRef.current.y) / cssZoom) / zoomScale;
    
    // Drag all selected shapes
    setSketchShapes(prevShapes => prevShapes.map(s => {
      if (selectedElementIds.includes(s.id)) {
        const start = dragElementStartsRef.current[s.id];
        if (start) {
          let targetX = start.x + deltaX;
          let targetY = start.y + deltaY;
          if (snapToGrid) {
            targetX = Math.round(targetX / gridSpacing) * gridSpacing;
            targetY = Math.round(targetY / gridSpacing) * gridSpacing;
          }
          return { ...s, x: targetX, y: targetY };
        }
      }
      return s;
    }));

    // Drag all selected texts
    setSketchTexts(prevTexts => prevTexts.map(t => {
      if (selectedElementIds.includes(t.id)) {
        const start = dragElementStartsRef.current[t.id];
        if (start) {
          let targetX = start.x + deltaX;
          let targetY = start.y + deltaY;
          
          if (snapToGrid) {
            if (backgroundStyle === 'isometric-grid') {
              const rowSpacing = gridSpacing * 0.86602540378; // Math.sqrt(3)/2
              const r = Math.round(targetY / rowSpacing);
              const xShift = (r % 2 === 0) ? 0 : gridSpacing / 2;
              const c = Math.round((targetX - xShift) / gridSpacing);
              targetX = c * gridSpacing + xShift;
              targetY = r * rowSpacing;
            } else {
              targetX = Math.round(targetX / gridSpacing) * gridSpacing;
              targetY = Math.round(targetY / gridSpacing) * gridSpacing;
            }
          }
          
          return {
            ...t,
            x: targetX,
            y: targetY
          };
        }
      }
      return t;
    }));
  }

  function handleTextDragUp() {
    if (draggingTextIdRef.current) {
      draggingTextIdRef.current = null;
      saveState();
    }
    window.removeEventListener('pointermove', handleTextDragMove);
    window.removeEventListener('pointerup', handleTextDragUp);
  }

  // Drag shape elements
  function startDragShape(e: React.PointerEvent<HTMLDivElement>, shape: SketchShape) {
    if (draggingShapeIdRef.current || resizingShapeIdRef.current) return;
    if (['pen', 'rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon', 'line', 'text'].includes(currentTool)) return; // Bubble up to canvas to draw/type

    if (currentTool === 'eraser') {
      // The viewport owns destructive erasing and records exactly one undo
      // snapshot when the gesture ends.
      return;
    }

    if (currentTool === 'connector') {
      e.stopPropagation();
      e.preventDefault();
      setConnectingFromShapeId(shape.id);
      setConnectingFromId(null);
      const worldCoords = screenToWorld(e.clientX, e.clientY);
      setConnectingStartPoint(worldCoords);
      setConnectingCurrentPoint(worldCoords);
      setConnecting(true);
      try {
        viewportRef.current?.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    if (e.target && (e.target as HTMLElement).classList.contains('resize-handle')) {
      return; // Handled by resize handler
    }

    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    commitText();

    const s = stateRef.current;
    const isAlreadySelected = s.selectedElementIds.includes(shape.id);
    const isDeepSelect = e.ctrlKey || e.metaKey;
    
    if (!isAlreadySelected) {
      selectElement(shape.id, e.shiftKey, isDeepSelect);
    } else if (e.shiftKey) {
      selectElement(shape.id, true, isDeepSelect);
    }

    // Determine what active selected IDs will be (to avoid state async delays)
    let activeSelectionIds = s.selectedElementIds;
    if (!isAlreadySelected) {
      let resolvedIds = [shape.id];
      if (!isDeepSelect) {
        const parentGroup = s.sketchGroups.find(g => g.elementIds.includes(shape.id));
        if (parentGroup) {
          resolvedIds = [...parentGroup.elementIds];
        }
      }
      if (e.shiftKey) {
        activeSelectionIds = Array.from(new Set([...s.selectedElementIds, ...resolvedIds]));
      } else {
        activeSelectionIds = resolvedIds;
      }
    } else if (e.shiftKey) {
      let resolvedIds = [shape.id];
      if (!isDeepSelect) {
        const parentGroup = s.sketchGroups.find(g => g.elementIds.includes(shape.id));
        if (parentGroup) {
          resolvedIds = [...parentGroup.elementIds];
        }
      }
      const nextSet = new Set(s.selectedElementIds);
      resolvedIds.forEach(rid => nextSet.delete(rid));
      activeSelectionIds = Array.from(nextSet);
    }

    // Record starting coordinates of all selected elements
    const starts: { [id: string]: { x: number; y: number } } = {};
    activeSelectionIds.forEach(selId => {
      const sh = s.sketchShapes.find(sh => sh.id === selId);
      if (sh) {
        starts[selId] = { x: sh.x, y: sh.y };
      } else {
        const t = s.sketchTexts.find(txt => txt.id === selId);
        if (t) {
          starts[selId] = { x: t.x, y: t.y };
        }
      }
    });
    dragElementStartsRef.current = starts;

    draggingShapeIdRef.current = shape.id;
    dragShapeStartRef.current = { x: e.clientX, y: e.clientY };

    window.addEventListener('pointermove', handleShapeDragMove);
    window.addEventListener('pointerup', handleShapeDragUp);
    window.addEventListener('pointercancel', handleShapeDragUp);
  }

  function handleShapeDragMove(e: PointerEvent) {
    const { zoomScale, snapToGrid, gridSpacing, selectedElementIds } = stateRef.current;
    if (!draggingShapeIdRef.current || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const cssZoom = rect.width / viewportRef.current.clientWidth;
    
    const deltaX = ((e.clientX - dragShapeStartRef.current.x) / cssZoom) / zoomScale;
    const deltaY = ((e.clientY - dragShapeStartRef.current.y) / cssZoom) / zoomScale;
    
    // Move all selected shapes together
    setSketchShapes(prevShapes => prevShapes.map(s => {
      if (selectedElementIds.includes(s.id)) {
        const start = dragElementStartsRef.current[s.id];
        if (start) {
          let targetX = start.x + deltaX;
          let targetY = start.y + deltaY;
          if (snapToGrid) {
            targetX = Math.round(targetX / gridSpacing) * gridSpacing;
            targetY = Math.round(targetY / gridSpacing) * gridSpacing;
          }
          return { ...s, x: targetX, y: targetY };
        }
      }
      return s;
    }));

    // Move all selected texts together
    setSketchTexts(prevTexts => prevTexts.map(t => {
      if (selectedElementIds.includes(t.id)) {
        const start = dragElementStartsRef.current[t.id];
        if (start) {
          let targetX = start.x + deltaX;
          let targetY = start.y + deltaY;
          if (snapToGrid) {
            targetX = Math.round(targetX / gridSpacing) * gridSpacing;
            targetY = Math.round(targetY / gridSpacing) * gridSpacing;
          }
          return { ...t, x: targetX, y: targetY };
        }
      }
      return t;
    }));
  }

  function handleShapeDragUp() {
    if (draggingShapeIdRef.current) {
      draggingShapeIdRef.current = null;
      saveState();
    }
    window.removeEventListener('pointermove', handleShapeDragMove);
    window.removeEventListener('pointerup', handleShapeDragUp);
    window.removeEventListener('pointercancel', handleShapeDragUp);
  }

  function handleArrowDragMove(e: PointerEvent) {
    if (!draggingArrowIdRef.current || !viewportRef.current) return;
    const { zoomScale } = stateRef.current;
    const rect = viewportRef.current.getBoundingClientRect();
    const cssZoom = rect.width / viewportRef.current.clientWidth;
    const deltaX = ((e.clientX - dragArrowStartRef.current.x) / cssZoom) / zoomScale;
    const deltaY = ((e.clientY - dragArrowStartRef.current.y) / cssZoom) / zoomScale;
    setArrows(prev => prev.map(arrow => arrow.id === draggingArrowIdRef.current
      ? { ...arrow, offsetX: dragArrowOffsetStartRef.current.x + deltaX, offsetY: dragArrowOffsetStartRef.current.y + deltaY }
      : arrow));
  }

  function handleArrowDragUp() {
    if (draggingArrowIdRef.current) {
      draggingArrowIdRef.current = null;
      saveState();
    }
    window.removeEventListener('pointermove', handleArrowDragMove);
    window.removeEventListener('pointerup', handleArrowDragUp);
    window.removeEventListener('pointercancel', handleArrowDragUp);
  }

  // Resize shape elements
  function startResizeShape(e: React.PointerEvent<HTMLDivElement>, shape: SketchShape) {
    if (draggingShapeIdRef.current || resizingShapeIdRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    resizingShapeIdRef.current = shape.id;
    resizeShapeStartRef.current = { x: e.clientX, y: e.clientY };
    shapeStartDimsRef.current = { width: shape.width, height: shape.height };

    const s = stateRef.current;
    const selectedIds = s.selectedElementIds;
    const isPartOfSelection = selectedIds.includes(shape.id);

    if (isPartOfSelection && selectedIds.length > 1) {
      let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
      const elements: { [id: string]: { x: number; y: number; width: number; height: number; fontSize?: number } } = {};
      
      selectedIds.forEach(id => {
        const sh = s.sketchShapes.find(item => item.id === id);
        if (sh) {
          xMin = Math.min(xMin, sh.x);
          yMin = Math.min(yMin, sh.y);
          xMax = Math.max(xMax, sh.x + sh.width);
          yMax = Math.max(yMax, sh.y + sh.height);
          elements[id] = { x: sh.x, y: sh.y, width: sh.width, height: sh.height };
        } else {
          const txt = s.sketchTexts.find(item => item.id === id);
          if (txt) {
            const w = txt.value.length * txt.fontSize * 0.6;
            const h = txt.fontSize * 1.2;
            xMin = Math.min(xMin, txt.x);
            yMin = Math.min(yMin, txt.y);
            xMax = Math.max(xMax, txt.x + w);
            yMax = Math.max(yMax, txt.y + h);
            elements[id] = { x: txt.x, y: txt.y, width: w, height: h, fontSize: txt.fontSize };
          }
        }
      });

      if (xMin !== Infinity) {
        resizeElementStartsRef.current = {
          selectionBox: { xMin, yMin, w: xMax - xMin, h: yMax - yMin },
          elements
        };
      } else {
        resizeElementStartsRef.current = null;
      }
    } else {
      resizeElementStartsRef.current = null;
    }

    window.addEventListener('pointermove', handleShapeResizeMove);
    window.addEventListener('pointerup', handleShapeResizeUp);
    window.addEventListener('pointercancel', handleShapeResizeUp);
  }

  function handleShapeResizeMove(e: PointerEvent) {
    const { zoomScale, snapToGrid, gridSpacing } = stateRef.current;
    if (!resizingShapeIdRef.current || !viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const cssZoom = rect.width / viewportRef.current.clientWidth;
    
    const deltaX = ((e.clientX - resizeShapeStartRef.current.x) / cssZoom) / zoomScale;
    const deltaY = ((e.clientY - resizeShapeStartRef.current.y) / cssZoom) / zoomScale;

    if (resizeElementStartsRef.current) {
      const { selectionBox, elements } = resizeElementStartsRef.current;
      const primaryStart = elements[resizingShapeIdRef.current];
      if (!primaryStart) return;

      let targetWidth = primaryStart.width + deltaX;
      let targetHeight = primaryStart.height + deltaY;
      
      if (snapToGrid) {
        targetWidth = Math.round(targetWidth / gridSpacing) * gridSpacing;
        targetHeight = Math.round(targetHeight / gridSpacing) * gridSpacing;
      }

      const sx = Math.max(0.1, targetWidth / Math.max(1, primaryStart.width));
      const sy = Math.max(0.1, targetHeight / Math.max(1, primaryStart.height));

      // Resize and reposition shapes in group
      setSketchShapes(prevShapes => prevShapes.map(s => {
        if (s.id in elements) {
          const start = elements[s.id];
          const newX = selectionBox.xMin + (start.x - selectionBox.xMin) * sx;
          const newY = selectionBox.yMin + (start.y - selectionBox.yMin) * sy;
          let newWidth = Math.max(15, start.width * sx);
          let newHeight = Math.max(15, start.height * sy);
          
          if (s.type === 'image') {
            const scale = Math.min(sx, sy);
            newWidth = Math.max(15, start.width * scale);
            newHeight = Math.max(15, start.height * scale);
          }
          
          return {
            ...s,
            x: newX,
            y: newY,
            width: newWidth,
            height: newHeight
          };
        }
        return s;
      }));

      // Resize and reposition texts in group
      setSketchTexts(prevTexts => prevTexts.map(t => {
        if (t.id in elements) {
          const start = elements[t.id];
          const newX = selectionBox.xMin + (start.x - selectionBox.xMin) * sx;
          const newY = selectionBox.yMin + (start.y - selectionBox.yMin) * sy;
          const newFontSize = Math.max(8, Math.min(200, Math.round((start.fontSize || 16) * Math.min(sx, sy))));
          return {
            ...t,
            x: newX,
            y: newY,
            fontSize: newFontSize
          };
        }
        return t;
      }));
    } else {
      setSketchShapes(prevShapes => prevShapes.map(s => {
        if (s.id === resizingShapeIdRef.current) {
          let targetWidth = shapeStartDimsRef.current.width + deltaX;
          let targetHeight = shapeStartDimsRef.current.height + deltaY;
          
          if (snapToGrid) {
            targetWidth = Math.round(targetWidth / gridSpacing) * gridSpacing;
            targetHeight = Math.round(targetHeight / gridSpacing) * gridSpacing;
          }

          if (s.type === 'image') {
            const scaleX = targetWidth / shapeStartDimsRef.current.width;
            const scaleY = targetHeight / shapeStartDimsRef.current.height;
            const scale = Math.max(0.05, (scaleX + scaleY) / 2);
            targetWidth = shapeStartDimsRef.current.width * scale;
            targetHeight = shapeStartDimsRef.current.height * scale;
          }
          
          return {
            ...s,
            width: Math.max(15, targetWidth),
            height: Math.max(15, targetHeight)
          };
        }
        return s;
      }));
    }
  }

  function handleShapeResizeUp() {
    if (resizingShapeIdRef.current) {
      resizingShapeIdRef.current = null;
      resizeElementStartsRef.current = null;
      saveState();
    }
    window.removeEventListener('pointermove', handleShapeResizeMove);
    window.removeEventListener('pointerup', handleShapeResizeUp);
    window.removeEventListener('pointercancel', handleShapeResizeUp);
  }

  // Edit text inside shape
  function editShapeText(shape: SketchShape) {
    commitText();
    setActiveShapeTextInput({ id: shape.id, value: shape.text });
  }

  function commitShapeText(id: string) {
    if (!activeShapeTextInput) return;
    const textVal = activeShapeTextInput.value;
    setSketchShapes(prev => {
      const next = prev.map(s => {
        if (s.id === id) {
          return { ...s, text: textVal };
        }
        return s;
      });
      setTimeout(() => saveState(), 10);
      return next;
    });
    setActiveShapeTextInput(null);
  }

  function handleShapeTextKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>, id: string) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setActiveShapeTextInput(null);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commitShapeText(id);
    }
  }

  // Grouping and Multi-Selection Helpers
  function selectElement(id: string, isMultiSelect: boolean, isDeepSelect: boolean) {
    const s = stateRef.current;
    let resolvedIds = [id];
    if (!isDeepSelect) {
      const parentGroup = s.sketchGroups.find(g => g.elementIds.includes(id));
      if (parentGroup) {
        resolvedIds = [...parentGroup.elementIds];
      }
    }

    let nextSelected: string[];
    if (isMultiSelect) {
      const allSelected = new Set(s.selectedElementIds);
      const someAlreadySelected = resolvedIds.some(rid => allSelected.has(rid));
      if (someAlreadySelected) {
        resolvedIds.forEach(rid => allSelected.delete(rid));
      } else {
        resolvedIds.forEach(rid => allSelected.add(rid));
      }
      nextSelected = Array.from(allSelected);
    } else {
      nextSelected = resolvedIds;
    }

    setSelectedElementIds(nextSelected);

    // Keep legacy single-selection state in sync for compatibility
    if (nextSelected.length === 0) {
      setSelectedShapeId(null);
      setSelectedTextId(null);
      setSelectedArrowId(null);
    } else if (nextSelected.length === 1) {
      const selId = nextSelected[0];
      const isShape = s.sketchShapes.some(shape => shape.id === selId);
      const isText = s.sketchTexts.some(text => text.id === selId);
      const isArrow = s.arrows.some(arrow => arrow.id === selId);
      if (isShape) {
        setSelectedShapeId(selId);
        setSelectedTextId(null);
        setSelectedArrowId(null);
      } else if (isText) {
        setSelectedShapeId(null);
        setSelectedTextId(selId);
        setSelectedArrowId(null);
      } else if (isArrow) {
        setSelectedShapeId(null);
        setSelectedTextId(null);
        setSelectedArrowId(selId);
      }
    } else {
      setSelectedShapeId(null);
      setSelectedTextId(null);
      setSelectedArrowId(null);
    }
  }

  function groupSelected() {
    const s = stateRef.current;
    if (s.selectedElementIds.length < 2) return;
    
    const newGroupId = Math.random().toString(36).substring(2, 9);
    
    // Remove selected element IDs from any existing groups first
    const updatedGroups = s.sketchGroups.map(g => ({
      ...g,
      elementIds: g.elementIds.filter(id => !s.selectedElementIds.includes(id))
    })).filter(g => g.elementIds.length > 0);
    
    const newGroup: SketchGroup = {
      id: newGroupId,
      elementIds: [...s.selectedElementIds]
    };
    
    setSketchGroups([...updatedGroups, newGroup]);
    setTimeout(() => saveState(), 10);
  }

  function ungroupSelected() {
    const s = stateRef.current;
    if (s.selectedElementIds.length === 0) return;
    
    setSketchGroups(prev => {
      const next = prev.filter(g => !g.elementIds.some(id => s.selectedElementIds.includes(id)));
      setTimeout(() => saveState(), 10);
      return next;
    });
  }

  // Helper to update properties of the active selection (shape, text, or arrow)
  function updateSelectedProperty(property: string, value: any) {
    const s = stateRef.current;
    let changed = false;
    
    // Bulk edit selected shapes
    setSketchShapes(prev => {
      let isChanged = false;
      const next = prev.map(shape => {
        if (s.selectedElementIds.includes(shape.id) || shape.id === selectedShapeId) {
          isChanged = true;
          let val = value;
          if (property === 'fillColor' && typeof value === 'string' && value.endsWith('22')) {
            val = shape.color + '22';
          }
          return { ...shape, [property]: val };
        }
        return shape;
      });
      if (isChanged) changed = true;
      return next;
    });

    // Bulk edit selected texts
    setSketchTexts(prev => {
      let isChanged = false;
      const next = prev.map(text => {
        if (s.selectedElementIds.includes(text.id) || text.id === selectedTextId) {
          isChanged = true;
          return { ...text, [property]: value };
        }
        return text;
      });
      if (isChanged) changed = true;
      return next;
    });

    // Bulk edit selected arrows
    setArrows(prev => {
      let isChanged = false;
      const next = prev.map(arrow => {
        if (s.selectedElementIds.includes(arrow.id) || arrow.id === selectedArrowId) {
          isChanged = true;
          return { ...arrow, [property]: value };
        }
        return arrow;
      });
      if (isChanged) changed = true;
      return next;
    });

    if (changed) {
      setTimeout(() => saveState(), 10);
    } else {
      // No active selection, update defaults
      if (property === 'color') setCurrentColor(value);
      else if (property === 'fillColor') setDefaultFillColor(value);
      else if (property === 'fillStyle') setDefaultFillStyle(value);
      else if (property === 'strokeWidth') setDefaultStrokeWidth(value);
      else if (property === 'borderStyle') setDefaultStrokeStyle(value);
      else if (property === 'roughness') setDefaultRoughness(value);
      else if (property === 'fontFamily') setDefaultFontFamily(value);
      else if (property === 'borderRadius') setDefaultBorderRadius(value);
      else if (property === 'opacity') setBrushOpacity(value);
    }
  }

  // Get properties of the active selection (for highlighting button states in left panel)
  function getSelectedProperty(property: string, defaultValue: any) {
    const s = stateRef.current;
    if (s.selectedElementIds.length > 0) {
      const firstShape = s.sketchShapes.find(shape => s.selectedElementIds.includes(shape.id));
      if (firstShape && property in firstShape) {
        return (firstShape as any)[property];
      }
      const firstText = s.sketchTexts.find(text => s.selectedElementIds.includes(text.id));
      if (firstText && property in firstText) {
        return (firstText as any)[property];
      }
      const firstArrow = s.arrows.find(arrow => s.selectedElementIds.includes(arrow.id));
      if (firstArrow && property in firstArrow) {
        return (firstArrow as any)[property];
      }
    }

    if (selectedShapeId) {
      const shape = sketchShapes.find(s => s.id === selectedShapeId);
      if (shape && property in shape) {
        return (shape as any)[property];
      }
    } else if (selectedTextId) {
      const text = sketchTexts.find(t => t.id === selectedTextId);
      if (text && property in text) {
        return (text as any)[property];
      }
    } else if (selectedArrowId) {
      const arrow = arrows.find(a => a.id === selectedArrowId);
      if (arrow && property in arrow) {
        return (arrow as any)[property];
      }
    }
    return defaultValue;
  }

  function updateSelectedColor(color: string) {
    if (/^#[0-9a-f]{6}$/i.test(color)) setCustomColor(color);
    const s = stateRef.current;
    if (s.selectedElementIds.length > 0) {
      s.selectedElementIds.forEach(id => {
        const isShape = s.sketchShapes.some(shape => shape.id === id);
        if (isShape) {
          updateShapeColor(id, color);
        } else {
          setSketchTexts(prev => prev.map(t => t.id === id ? { ...t, color } : t));
          setArrows(prev => prev.map(a => a.id === id ? { ...a, color } : a));
        }
      });
      setTimeout(() => saveState(), 10);
    } else if (selectedShapeId) {
      updateShapeColor(selectedShapeId, color);
    } else if (selectedTextId) {
      updateSelectedProperty('color', color);
    } else if (selectedArrowId) {
      updateSelectedProperty('color', color);
    } else {
      setCurrentColor(color);
      if (currentTool === 'eraser') setCurrentTool('pen');
    }
  }

  function isHexColor(value: string) {
    return /^#[0-9a-f]{6}$/i.test(value);
  }

  async function copyColorCode(value: string) {
    if (!isHexColor(value) || !navigator.clipboard?.writeText) {
      showToast('Enter a valid hex color first', 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(value.toUpperCase());
      showToast('Color code copied', 'success');
    } catch {
      showToast('Could not copy the color code', 'warning');
    }
  }

  async function pasteColorCode(kind: 'stroke' | 'fill') {
    if (!navigator.clipboard?.readText) {
      showToast('Color code paste is not available in this window', 'warning');
      return;
    }
    try {
      const value = (await navigator.clipboard.readText()).trim();
      if (!isHexColor(value)) {
        showToast('Clipboard does not contain a valid hex color', 'warning');
        return;
      }
      const normalized = value.toLowerCase();
      if (kind === 'stroke') {
        setCustomColor(normalized);
        updateSelectedColor(normalized);
      } else {
        setCustomFillColor(normalized);
        updateSelectedProperty('fillColor', normalized);
      }
    } catch {
      showToast('Could not read a color code from the clipboard', 'warning');
    }
  }

  // Update shape properties
  function updateShapeProperty(id: string, property: keyof SketchShape, value: any) {
    setSketchShapes(prev => {
      const next = prev.map(s => {
        if (s.id === id) {
          let val = value;
          if (property === 'fillColor' && value.endsWith('22')) {
            val = s.color + '22';
          }
          return { ...s, [property]: val };
        }
        return s;
      });
      setTimeout(() => saveState(), 10);
      return next;
    });
  }

  function updateShapeColor(id: string, color: string) {
    setSketchShapes(prev => {
      const next = prev.map(s => {
        if (s.id === id) {
          let fillColor = s.fillColor;
          if (fillColor !== 'transparent' && fillColor !== 'glass') {
            if (fillColor.endsWith('22')) {
              fillColor = color + '22';
            } else {
              fillColor = color;
            }
          }
          return { ...s, color, fillColor };
        }
        return s;
      });
      setTimeout(() => saveState(), 10);
      return next;
    });
  }

  function moveElementLayer(id: string, direction: 'front' | 'back') {
    const s = stateRef.current;
    const allLayers = [
      ...s.sketchShapes.map(shape => shape.layer ?? 0),
      ...s.sketchTexts.map(text => text.layer ?? 100),
    ];
    const target = s.sketchShapes.find(shape => shape.id === id) ?? s.sketchTexts.find(text => text.id === id);
    if (!target) return;

    const targetLayer = direction === 'front'
      ? Math.max(...allLayers, 0) + 1
      : Math.min(...allLayers, 0) - 1;

    setSketchShapes(prev => prev.map(shape => shape.id === id ? { ...shape, layer: targetLayer } : shape));
    setSketchTexts(prev => prev.map(text => text.id === id ? { ...text, layer: targetLayer } : text));
    setTimeout(() => saveState(), 10);
  }

  function deleteShape(id: string) {
    setSketchShapes(prev => {
      const next = prev.filter(s => s.id !== id);
      setTimeout(() => saveState(), 10);
      return next;
    });
    setArrows(prev => prev.filter(a => a.fromShapeId !== id && a.toShapeId !== id));
    if (selectedShapeId === id) {
      setSelectedShapeId(null);
    }
  }

  function deleteText(id: string) {
    setSketchTexts(prev => {
      const next = prev.filter(t => t.id !== id);
      setTimeout(() => saveState(), 10);
      return next;
    });
    setArrows(prev => prev.filter(a => a.fromTextId !== id && a.toTextId !== id));
    if (selectedTextId === id) {
      setSelectedTextId(null);
    }
  }

  function deleteArrow(id: string) {
    setArrows(prev => {
      const next = prev.filter(a => a.id !== id);
      setTimeout(() => saveState(), 10);
      return next;
    });
    if (selectedArrowId === id) {
      setSelectedArrowId(null);
    }
  }

  function deleteSelected() {
    const s = stateRef.current;
    if (s.selectedElementIds.length > 0) {
      setSketchShapes(prev => prev.filter(shape => !s.selectedElementIds.includes(shape.id)));
      setSketchTexts(prev => prev.filter(text => !s.selectedElementIds.includes(text.id)));
      setArrows(prev => prev.filter(arrow => !s.selectedElementIds.includes(arrow.id)));
      
      // Remove deleted elements from groups
      setSketchGroups(prev => prev.map(g => ({
        ...g,
        elementIds: g.elementIds.filter(id => !s.selectedElementIds.includes(id))
      })).filter(g => g.elementIds.length > 0));
      
      setSelectedElementIds([]);
      setSelectedShapeId(null);
      setSelectedTextId(null);
      setSelectedArrowId(null);
      setTimeout(() => saveState(), 10);
    } else {
      if (selectedShapeId) deleteShape(selectedShapeId);
      else if (selectedTextId) deleteText(selectedTextId);
      else if (selectedArrowId) deleteArrow(selectedArrowId);
    }
  }

  // Clipboard and duplicate functions
  function copySelected() {
    const s = stateRef.current;
    let targetIds: string[] = [];
    if (s.selectedElementIds.length > 0) {
      targetIds = [...s.selectedElementIds];
    } else if (selectedShapeId) {
      targetIds = [selectedShapeId];
    } else if (selectedTextId) {
      targetIds = [selectedTextId];
    } else if (selectedArrowId) {
      targetIds = [selectedArrowId];
    }

    if (targetIds.length === 0) {
      showToast('No elements selected to copy', 'warning');
      return;
    }

    const shapesToCopy = s.sketchShapes.filter(shape => targetIds.includes(shape.id));
    const textsToCopy = s.sketchTexts.filter(text => targetIds.includes(text.id));
    const arrowsToCopy = s.arrows.filter(arrow => targetIds.includes(arrow.id));

    // Gather any groups that have elements in the selection
    const groupsToCopy = s.sketchGroups
      .map(g => ({
        id: g.id,
        elementIds: g.elementIds.filter(id => targetIds.includes(id))
      }))
      .filter(g => g.elementIds.length > 0);

    const clipboardData = {
      shapes: shapesToCopy,
      texts: textsToCopy,
      arrows: arrowsToCopy,
      groups: groupsToCopy
    };

    copiedElementsRef.current = clipboardData;
    setHasCopiedElements(true);

    try {
      const serialized = 'soryq-sketch-clip:' + JSON.stringify(clipboardData);
      navigator.clipboard.writeText(serialized)
        .catch(err => console.warn('Could not write to system clipboard', err));
    } catch (err) {
      console.warn('System clipboard write failed', err);
    }

    showToast(`Copied ${shapesToCopy.length + textsToCopy.length + arrowsToCopy.length} element(s)`, 'success');
  }

  async function pasteSelected() {
    let clipboardData = copiedElementsRef.current;
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.startsWith('soryq-sketch-clip:')) {
        const jsonStr = text.substring('soryq-sketch-clip:'.length);
        clipboardData = JSON.parse(jsonStr);
      }
    } catch (err) {
      console.warn('System clipboard read failed, using memory fallback', err);
    }

    if (!clipboardData || (clipboardData.shapes.length === 0 && clipboardData.texts.length === 0 && clipboardData.arrows.length === 0)) {
      showToast('Clipboard is empty', 'warning');
      return;
    }

    const idMap: { [oldId: string]: string } = {};
    const offset = 25;

    const newShapes = clipboardData.shapes.map(shape => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[shape.id] = newId;
      return {
        ...shape,
        id: newId,
        x: shape.x + offset,
        y: shape.y + offset
      };
    });

    const newTexts = clipboardData.texts.map(text => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[text.id] = newId;
      return {
        ...text,
        id: newId,
        x: text.x + offset,
        y: text.y + offset
      };
    });

    const newArrows = clipboardData.arrows.map(arrow => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[arrow.id] = newId;
      
      const nextArrow: SketchArrow = {
        ...arrow,
        id: newId,
        fromTextId: arrow.fromTextId ? (idMap[arrow.fromTextId] || arrow.fromTextId) : undefined,
        fromShapeId: arrow.fromShapeId ? (idMap[arrow.fromShapeId] || arrow.fromShapeId) : undefined,
        toTextId: arrow.toTextId ? (idMap[arrow.toTextId] || arrow.toTextId) : undefined,
        toShapeId: arrow.toShapeId ? (idMap[arrow.toShapeId] || arrow.toShapeId) : undefined
      };

      if (arrow.fromPoint) {
        nextArrow.fromPoint = {
          x: arrow.fromPoint.x + offset,
          y: arrow.fromPoint.y + offset
        };
      }
      if (arrow.toPoint) {
        nextArrow.toPoint = {
          x: arrow.toPoint.x + offset,
          y: arrow.toPoint.y + offset
        };
      }
      return nextArrow;
    });

    const newGroups = (clipboardData.groups || []).map(g => {
      const newGroupId = Math.random().toString(36).substring(2, 9);
      return {
        id: newGroupId,
        elementIds: g.elementIds.map(id => idMap[id] || id).filter(Boolean)
      };
    });

    setSketchShapes(prev => [...prev, ...newShapes]);
    setSketchTexts(prev => [...prev, ...newTexts]);
    setArrows(prev => [...prev, ...newArrows]);
    if (newGroups.length > 0) {
      setSketchGroups(prev => [...prev, ...newGroups]);
    }

    const newSelectionIds = [...newShapes.map(s => s.id), ...newTexts.map(t => t.id), ...newArrows.map(a => a.id)];
    setSelectedElementIds(newSelectionIds);
    setSelectedShapeId(null);
    setSelectedTextId(null);
    setSelectedArrowId(null);

    setTimeout(() => {
      saveState();
    }, 10);

    showToast(`Pasted ${newSelectionIds.length} element(s)`, 'success');
  }

  function duplicateSelected() {
    const s = stateRef.current;
    let targetIds: string[] = [];
    if (s.selectedElementIds.length > 0) {
      targetIds = [...s.selectedElementIds];
    } else if (selectedShapeId) {
      targetIds = [selectedShapeId];
    } else if (selectedTextId) {
      targetIds = [selectedTextId];
    } else if (selectedArrowId) {
      targetIds = [selectedArrowId];
    }

    if (targetIds.length === 0) {
      showToast('No elements selected to duplicate', 'warning');
      return;
    }

    const shapesToCopy = s.sketchShapes.filter(shape => targetIds.includes(shape.id));
    const textsToCopy = s.sketchTexts.filter(text => targetIds.includes(text.id));
    const arrowsToCopy = s.arrows.filter(arrow => targetIds.includes(arrow.id));
    const groupsToCopy = s.sketchGroups
      .map(g => ({
        id: g.id,
        elementIds: g.elementIds.filter(id => targetIds.includes(id))
      }))
      .filter(g => g.elementIds.length > 0);

    const idMap: { [oldId: string]: string } = {};
    const offset = 25;

    const newShapes = shapesToCopy.map(shape => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[shape.id] = newId;
      return {
        ...shape,
        id: newId,
        x: shape.x + offset,
        y: shape.y + offset
      };
    });

    const newTexts = textsToCopy.map(text => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[text.id] = newId;
      return {
        ...text,
        id: newId,
        x: text.x + offset,
        y: text.y + offset
      };
    });

    const newArrows = arrowsToCopy.map(arrow => {
      const newId = Math.random().toString(36).substring(2, 9);
      idMap[arrow.id] = newId;
      
      const nextArrow: SketchArrow = {
        ...arrow,
        id: newId,
        fromTextId: arrow.fromTextId ? (idMap[arrow.fromTextId] || arrow.fromTextId) : undefined,
        fromShapeId: arrow.fromShapeId ? (idMap[arrow.fromShapeId] || arrow.fromShapeId) : undefined,
        toTextId: arrow.toTextId ? (idMap[arrow.toTextId] || arrow.toTextId) : undefined,
        toShapeId: arrow.toShapeId ? (idMap[arrow.toShapeId] || arrow.toShapeId) : undefined
      };

      if (arrow.fromPoint) {
        nextArrow.fromPoint = {
          x: arrow.fromPoint.x + offset,
          y: arrow.fromPoint.y + offset
        };
      }
      if (arrow.toPoint) {
        nextArrow.toPoint = {
          x: arrow.toPoint.x + offset,
          y: arrow.toPoint.y + offset
        };
      }
      return nextArrow;
    });

    const newGroups = groupsToCopy.map(g => {
      const newGroupId = Math.random().toString(36).substring(2, 9);
      return {
        id: newGroupId,
        elementIds: g.elementIds.map(id => idMap[id] || id).filter(Boolean)
      };
    });

    setSketchShapes(prev => [...prev, ...newShapes]);
    setSketchTexts(prev => [...prev, ...newTexts]);
    setArrows(prev => [...prev, ...newArrows]);
    if (newGroups.length > 0) {
      setSketchGroups(prev => [...prev, ...newGroups]);
    }

    const newSelectionIds = [...newShapes.map(s => s.id), ...newTexts.map(t => t.id), ...newArrows.map(a => a.id)];
    setSelectedElementIds(newSelectionIds);
    setSelectedShapeId(null);
    setSelectedTextId(null);
    setSelectedArrowId(null);

    setTimeout(() => {
      saveState();
    }, 10);

    showToast(`Duplicated ${newSelectionIds.length} element(s)`, 'success');
  }

  function copyEntireCanvas() {
    try {
      const s = stateRef.current;
      const data = {
        version: '1.1.0',
        backgroundStyle: s.backgroundStyle,
        gridSpacing: s.gridSpacing,
        snapToGrid: s.snapToGrid,
        zoomScale: s.zoomScale,
        panOffset: s.panOffset,
        strokes: s.strokes,
        sketchTexts: s.sketchTexts,
        arrows: s.arrows,
        sketchShapes: s.sketchShapes
      };
      const jsonString = JSON.stringify(data);
      const serialized = 'soryq-canvas-full:' + jsonString;
      navigator.clipboard.writeText(serialized)
        .then(() => {
          setShowSettingsDropdown(false);
          showToast('Entire canvas copied to clipboard', 'success');
        })
        .catch(err => {
          console.error('Failed to copy entire canvas:', err);
          showToast('Failed to copy to clipboard', 'error');
        });
    } catch (err) {
      console.error('Failed to copy entire canvas:', err);
      showToast('Failed to copy canvas', 'error');
    }
  }

  async function pasteEntireCanvas() {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.startsWith('soryq-canvas-full:')) {
        showToast('Clipboard does not contain a copied Spacron canvas', 'warning');
        return;
      }

      const jsonStr = text.substring('soryq-canvas-full:'.length);
      const data = JSON.parse(jsonStr);

      if (data.backgroundStyle !== undefined) setBackgroundStyle(data.backgroundStyle);
      if (data.gridSpacing !== undefined) setGridSpacing(data.gridSpacing);
      if (data.snapToGrid !== undefined) setSnapToGrid(data.snapToGrid);
      if (data.zoomScale !== undefined) setZoomScale(data.zoomScale);
      if (data.panOffset !== undefined) setPanOffset(data.panOffset);
      if (Array.isArray(data.strokes)) setStrokes(data.strokes);
      if (Array.isArray(data.sketchTexts)) setSketchTexts(data.sketchTexts);
      if (Array.isArray(data.arrows)) setArrows(data.arrows);
      if (Array.isArray(data.sketchShapes)) {
        setSketchShapes(data.sketchShapes);
      } else {
        setSketchShapes([]);
      }

      setTimeout(() => {
        saveState();
        setShowSettingsDropdown(false);
        showToast('Canvas pasted successfully', 'success');
      }, 10);
    } catch (err) {
      console.error('Failed to paste canvas:', err);
      showToast('Failed to paste canvas from clipboard', 'error');
    }
  }

  // Edit existing text boxes
  function editExistingText(text: SketchText) {
    commitText();
    setActiveTextInput({ x: text.x, y: text.y, value: text.value });
    setCurrentColor(text.color);
    setBrushSize(Math.round(text.fontSize / 2.5));
    setBrushOpacity(text.opacity);
    if (text.fontFamily) setDefaultFontFamily(text.fontFamily);
    setSketchTexts(prev => {
      const next = prev.filter(t => t.id !== text.id);
      setTimeout(() => saveState(), 10);
      return next;
    });
  }

  // Zoom centered on coordinates
  function zoomCentered(factor: number) {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const rect = viewport.getBoundingClientRect();
    const centerX = rect.width / 2;
    const centerY = rect.height / 2;
    
    const beforeZoomX = (centerX - panOffset.x) / zoomScale;
    const beforeZoomY = (centerY - panOffset.y) / zoomScale;
    
    let nextZoom = factor > 1 ? Math.min(5.0, zoomScale * factor) : Math.max(0.1, zoomScale * factor);
    
    setPanOffset({
      x: centerX - beforeZoomX * nextZoom,
      y: centerY - beforeZoomY * nextZoom
    });
    setZoomScale(nextZoom);
  }

  function resetZoom() {
    setZoomScale(1.0);
    setPanOffset({ x: 0, y: 0 });
  }

  function resetSketchSettings() {
    commitText();
    setCurrentColor('#06b6d4');
    setDefaultFillColor('transparent');
    setDefaultFillStyle('transparent');
    setDefaultStrokeWidth(2);
    setDefaultStrokeStyle('solid');
    setDefaultRoughness(1.5);
    setDefaultFontFamily('handwritten');
    setDefaultBorderRadius(8);
    setBackgroundStyle('transparent');
    setGridSpacing(24);
    setSnapToGrid(false);
    resetZoom();
    setShowSettingsDropdown(false);
    setResetDialogOpen(false);
    setTimeout(() => persistCanvasSnapshot(), 10);
    showToast('Sketch settings reset.', 'success');
  }

  function clearSketchArtwork() {
    commitText();
    resetCanvasDocument();
    clearPersistedSketch();
    setResetDialogOpen(false);
    showToast('Sketch artwork cleared.', 'info');
  }

  function resetSketchView() {
    resetZoom();
    setResetDialogOpen(false);
    setTimeout(() => persistCanvasSnapshot(), 10);
    showToast('Sketch view reset.', 'success');
  }

  // Wheel listener (touchpad gestures + mouse wheel zoom)
  function handleWheel(e: WheelEvent) {
    const target = e.target as HTMLElement;
    if (target && target.closest('.sketch-style-panel')) {
      return; // Let standard scroll behavior happen inside properties panel
    }

    e.preventDefault();
    // Keep canvas pan/zoom from bubbling to the app shell, which would otherwise
    // treat a horizontal swipe as a mode switch and slide the whole layout.
    e.stopPropagation();
    const viewport = viewportRef.current;
    if (!viewport) return;
    
    const rect = viewport.getBoundingClientRect();
    const cssZoom = rect.width / viewport.clientWidth;
    
    const mouseX = (e.clientX - rect.left) / cssZoom;
    const mouseY = (e.clientY - rect.top) / cssZoom;
    
    const { zoomScale: currentZoom, panOffset: currentPan, currentTool: activeTool } = stateRef.current;
    const deltaY = e.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? e.deltaY * 16
      : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? e.deltaY * viewport.clientHeight
        : e.deltaY;
    const shouldZoom = e.ctrlKey || e.metaKey || e.altKey || (!e.shiftKey && activeTool !== 'pan' && deltaY !== 0);

    if (shouldZoom) {
      // Pinch gestures, modifier + wheel, and regular vertical wheel/trackpad
      // input all zoom around the pointer. The explicit pan tool keeps wheel
      // panning available for users who want to move around the canvas.
      const zoomFactor = Math.exp(-deltaY * 0.0015);
      
      const beforeZoomX = (mouseX - currentPan.x) / currentZoom;
      const beforeZoomY = (mouseY - currentPan.y) / currentZoom;
      
      const nextZoom = Math.min(5.0, Math.max(0.1, currentZoom * zoomFactor));
      
      setPanOffset({
        x: mouseX - beforeZoomX * nextZoom,
        y: mouseY - beforeZoomY * nextZoom
      });
      setZoomScale(nextZoom);
    } else {
      // Two-finger scroll panning / scroll-wheel panning
      // e.shiftKey for horizontal panning (mapping vertical wheel deltaY to horizontal offset)
      const dx = e.shiftKey ? deltaY : e.deltaX;
      const dy = e.shiftKey ? 0 : deltaY;
      setPanOffset({
        x: currentPan.x - dx / cssZoom,
        y: currentPan.y - dy / cssZoom
      });
    }
  }

  // Undo last action
  function undo() {
    commitText();
    if (undoStackRef.current.length === 0) return;
    
    const currentStateObj = createPersistedState();
    redoStackRef.current.push(JSON.stringify(currentStateObj));
    setCanRedo(true);
    
    const updatedUndo = [...undoStackRef.current];
    updatedUndo.pop();
    undoStackRef.current = updatedUndo;
    
    if (updatedUndo.length > 0) {
      const prevStateStr = updatedUndo[updatedUndo.length - 1];
      restoreState(prevStateStr);
    } else {
      resetCanvasDocument();
      clearPersistedSketch();
    }
    setCanUndo(updatedUndo.length > 0);
  }

  // Redo action
  function redo() {
    commitText();
    if (redoStackRef.current.length === 0) return;
    
    const nextStateStr = redoStackRef.current[redoStackRef.current.length - 1];
    const updatedRedo = [...redoStackRef.current];
    updatedRedo.pop();
    redoStackRef.current = updatedRedo;
    setCanRedo(updatedRedo.length > 0);
    
    undoStackRef.current.push(nextStateStr);
    setCanUndo(true);
    restoreState(nextStateStr);
  }

  // Export current sketch drawing as a PNG image
  function compilePNG(): HTMLCanvasElement | null {
    if (!viewportRef.current) return null;
    
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = viewportWidth;
    tempCanvas.height = viewportHeight;
    const tempCtx = tempCanvas.getContext('2d');
    if (!tempCtx) return null;
    
    // Set high-quality image smoothing for crisp renderings
    tempCtx.imageSmoothingEnabled = true;
    tempCtx.imageSmoothingQuality = 'high';
    
    const w = tempCanvas.width;
    const h = tempCanvas.height;
    const isLightThemeVal = document.documentElement.classList.contains('light-theme');
    
    // Draw background
    if (backgroundStyle === 'solid-dark') {
      tempCtx.fillStyle = '#000000';
      tempCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'solid-light') {
      tempCtx.fillStyle = '#ffffff';
      tempCtx.fillRect(0, 0, w, h);
    } else if (backgroundStyle === 'dot-grid' || backgroundStyle === 'line-grid') {
      tempCtx.fillStyle = isLightThemeVal ? '#ffffff' : '#18181e';
      tempCtx.fillRect(0, 0, w, h);
    } else {
      // Legacy theme-following mode is always exported as an opaque image.
      tempCtx.fillStyle = isLightThemeVal ? '#ffffff' : '#000000';
      tempCtx.fillRect(0, 0, w, h);
    }
    
    // Draw Grid Lines/Dots
    if (backgroundStyle === 'dot-grid') {
      tempCtx.fillStyle = isLightThemeVal ? 'rgba(15, 23, 42, 0.24)' : 'rgba(255, 255, 255, 0.15)';
      const dotSpacing = 24;
      const scaledSpacing = dotSpacing * zoomScale;
      const startX = panOffset.x % scaledSpacing;
      const startY = panOffset.y % scaledSpacing;
      const dotRadius = Math.max(0.75, 1 * zoomScale);
      
      const limitX = w + scaledSpacing;
      const limitY = h + scaledSpacing;
      for (let x = startX - scaledSpacing; x < limitX; x += scaledSpacing) {
        for (let y = startY - scaledSpacing; y < limitY; y += scaledSpacing) {
          if (x < 0 || y < 0 || x > w || y > h) continue;
          tempCtx.beginPath();
          tempCtx.arc(x, y, dotRadius, 0, Math.PI * 2);
          tempCtx.fill();
        }
      }
    } else if (backgroundStyle === 'line-grid') {
      tempCtx.strokeStyle = isLightThemeVal ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.06)';
      tempCtx.lineWidth = Math.max(0.5, 1 * zoomScale);
      const lineSpacing = 24;
      const scaledSpacing = lineSpacing * zoomScale;
      const startX = panOffset.x % scaledSpacing;
      const startY = panOffset.y % scaledSpacing;
      const limitX = w + scaledSpacing;
      const limitY = h + scaledSpacing;
      
      for (let x = startX - scaledSpacing; x < limitX; x += scaledSpacing) {
        tempCtx.beginPath();
        tempCtx.moveTo(x, 0);
        tempCtx.lineTo(x, h);
        tempCtx.stroke();
      }
      for (let y = startY - scaledSpacing; y < limitY; y += scaledSpacing) {
        tempCtx.beginPath();
        tempCtx.moveTo(0, y);
        tempCtx.lineTo(w, y);
        tempCtx.stroke();
      }
    }
    
    // Draw Vector Strokes
    tempCtx.setTransform(zoomScale, 0, 0, zoomScale, panOffset.x, panOffset.y);
    strokes.forEach(stroke => {
      if (!stroke.points || stroke.points.length === 0) return;
      
      tempCtx.lineCap = 'round';
      tempCtx.lineJoin = 'round';
      
      if (stroke.isEraser) {
        tempCtx.globalCompositeOperation = 'destination-out';
        tempCtx.lineWidth = stroke.width * ERASER_WIDTH_FACTOR;
        tempCtx.globalAlpha = 1.0;
      } else {
        tempCtx.globalCompositeOperation = 'source-over';
        tempCtx.strokeStyle = stroke.color;
        tempCtx.lineWidth = stroke.width;
        tempCtx.globalAlpha = stroke.opacity;
      }
      
      tempCtx.beginPath();
      if (stroke.points.length === 1) {
        const p = stroke.points[0];
        tempCtx.arc(p.x, p.y, tempCtx.lineWidth / 2, 0, Math.PI * 2);
        tempCtx.fillStyle = stroke.isEraser ? 'rgba(0,0,0,0)' : stroke.color;
        tempCtx.fill();
      } else if (stroke.points.length === 2) {
        tempCtx.moveTo(stroke.points[0].x, stroke.points[0].y);
        tempCtx.lineTo(stroke.points[1].x, stroke.points[1].y);
        tempCtx.stroke();
      } else {
        tempCtx.moveTo(stroke.points[0].x, stroke.points[0].y);
        const firstMidX = (stroke.points[0].x + stroke.points[1].x) / 2;
        const firstMidY = (stroke.points[0].y + stroke.points[1].y) / 2;
        tempCtx.lineTo(firstMidX, firstMidY);
        
        for (let i = 1; i < stroke.points.length - 1; i++) {
          const xc = (stroke.points[i].x + stroke.points[i + 1].x) / 2;
          const yc = (stroke.points[i].y + stroke.points[i + 1].y) / 2;
          tempCtx.quadraticCurveTo(stroke.points[i].x, stroke.points[i].y, xc, yc);
        }
        tempCtx.lineTo(stroke.points[stroke.points.length - 1].x, stroke.points[stroke.points.length - 1].y);
        tempCtx.stroke();
      }
    });

    // Draw connection lines/arrows
    arrows.forEach(arrow => {
      drawArrow(tempCtx, arrow);
    });
    
    // Reset composite operation and transform for drawing text
    tempCtx.globalCompositeOperation = 'source-over';
    tempCtx.globalAlpha = 1.0;
    tempCtx.setTransform(1, 0, 0, 1, 0, 0);
    
    // Draw floating elements in their visual layer order, matching the DOM.
    const layeredElements = [
      ...sketchTexts.map(text => ({ kind: 'text' as const, layer: text.layer ?? 100, value: text })),
      ...sketchShapes.map(shape => ({ kind: 'shape' as const, layer: shape.layer ?? 0, value: shape })),
    ].sort((a, b) => a.layer - b.layer);

    layeredElements.forEach(element => {
      if (element.kind === 'text') {
        const text = element.value;
        tempCtx.fillStyle = text.color;
        tempCtx.globalAlpha = text.opacity;
        const displayFontSize = text.fontSize * zoomScale;
        const fontFam = getFontFamilyString(text.fontFamily);
        tempCtx.font = `500 ${displayFontSize}px ${fontFam}`;
        tempCtx.textBaseline = 'top';

        const screenX = text.x * zoomScale + panOffset.x;
        const screenY = text.y * zoomScale + panOffset.y;
        const lines = text.value.split('\n');
        const lineHeight = displayFontSize * 1.25;
        lines.forEach((line, index) => {
          tempCtx.fillText(line, screenX, screenY + index * lineHeight);
        });
        return;
      }

      const shape = element.value;
      const x = shape.x * zoomScale + panOffset.x;
      const y = shape.y * zoomScale + panOffset.y;
      const w = shape.width * zoomScale;
      const h = shape.height * zoomScale;
      const borderW = (shape.strokeWidth || 2) * zoomScale;

      drawShapeOnCanvas(tempCtx, shape, x, y, w, h, borderW);

      // Draw text inside shape
      if (shape.text) {
        tempCtx.save();
        tempCtx.globalAlpha = shape.opacity;
        tempCtx.fillStyle = shape.color === '#ffffff' ? '#ffffff' : (shape.color === '#18181e' ? (isLightThemeVal ? '#18181e' : '#ffffff') : shape.color);
        const displayFontSize = Math.max(11, 13 * zoomScale);
        
        // Font family for text export
        const fontFam = getFontFamilyString(shape.fontFamily);
        tempCtx.font = `500 ${displayFontSize}px ${fontFam}`;
        tempCtx.textAlign = 'center';
        tempCtx.textBaseline = 'middle';
        
        const lines = shape.text.split('\n');
        const lineHeight = displayFontSize * 1.25;
        const totalHeight = lines.length * lineHeight;
        const startY = y + h / 2 - totalHeight / 2 + lineHeight / 2;
        
        lines.forEach((line, index) => {
          tempCtx.fillText(line, x + w / 2, startY + index * lineHeight);
        });
        tempCtx.restore();
      }
    });
    
    return tempCanvas;
  }

  function downloadPNG() {
    commitText();
    const compiled = compilePNG();
    if (!compiled) return;
    
    const dataUrl = compiled.toDataURL('image/png');
    const link = document.createElement('a');
    link.download = `soryq_sketch_${new Date().toISOString().slice(0,10)}_${Date.now()}.png`;
    link.href = dataUrl;
    link.click();
    showToast('Sketch exported as PNG!', 'success');
  }

  async function copySketchScreenshot() {
    // Let an active text editor commit before rasterising the viewport.
    commitText();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

    const compiled = compilePNG();
    if (!compiled) return;
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      showToast('Image clipboard is not available in this window', 'warning');
      return;
    }

    try {
      const blob = await new Promise<Blob | null>((resolve) => compiled.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('Could not encode sketch screenshot');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('Sketch screenshot copied. Paste it into an agent.', 'success');
    } catch (err) {
      console.error('Failed to copy sketch screenshot:', err);
      showToast('Could not copy the sketch screenshot', 'error');
    }
  }

  async function saveToWorkspace() {
    commitText();
    if (!project) {
      showToast('No active project folder open', 'warning');
      return;
    }
    
    const compiled = compilePNG();
    if (!compiled) return;
    
    setIsSaving(true);
    try {
      const dataUrl = compiled.toDataURL('image/png');
      const base64Data = dataUrl.split(',')[1];
      const binaryString = window.atob(base64Data);
      
      const bytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        bytes[i] = binaryString.charCodeAt(i);
      }
      
      const dateStr = new Date().toISOString().replace(/T/, '_').replace(/:/g, '-').split('.')[0];
      const sketchesDir = `${project.root_path}/.spacron/sketches`;
      const filename = `sketch_${dateStr}.png`;
      const filepath = `${sketchesDir}/${filename}`;
      
      try {
        await invoke('fs_create_dir', { path: sketchesDir });
      } catch {}
      
      await invoke('fs_write_binary', {
        path: filepath,
        data: Array.from(bytes)
      });
      
      showToast(`Saved to: .spacron/sketches/${filename}`, 'success');
    } catch (err: any) {
      console.error(err);
      showToast('Failed to save to workspace', 'error');
    } finally {
      setIsSaving(false);
    }
  }

  // Handle global keyboard shortcuts
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // The canvas is a room now — it shares the stage with terminals, the
      // editor and agent panes instead of covering them. This listener is on
      // `window`, so it has to decide for itself whether a key was meant for the
      // canvas: answer only when focus is inside this panel, or nowhere in
      // particular (clicking the canvas leaves `activeElement` on <body>, since
      // the drawing surface is not a focusable element). Without this, Delete
      // would wipe a shape while you were typing in CodeMirror, whose
      // contenteditable the `isTyping` tag check below does not catch.
      if (isModalOpen()) return;
      const focused = document.activeElement as HTMLElement | null;
      if (focused?.getAttribute?.('data-shortcut-recorder') === 'true') return;
      const focusInsidePanel = Boolean(
        rootRef.current && focused instanceof Node && rootRef.current.contains(focused),
      );
      const focusNowhere = !focused || focused === document.body;
      if (!focusInsidePanel && !focusNowhere) return;

      const isTyping = document.activeElement?.tagName === 'TEXTAREA' || document.activeElement?.tagName === 'INPUT';
      const s = stateRef.current;
      const primary = e.ctrlKey || e.metaKey;
      const keyLower = e.key.toLowerCase();

      if (e.key === 'Escape') {
        if (resetDialogOpen) {
          e.preventDefault();
          e.stopPropagation();
          setResetDialogOpen(false);
        } else if (activeTextInput) {
          e.stopPropagation();
          setActiveTextInput(null); // Cancel typing session
        } else if (activeShapeTextInput) {
          e.stopPropagation();
          setActiveShapeTextInput(null); // Cancel shape text typing
        } else {
          commitText();
          onClose?.();
        }
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !isTyping) {
        if (selectedShapeId || selectedTextId || selectedArrowId || s.selectedElementIds.length > 0) {
          deleteSelected();
        }
      } else if (keyLower === 'z' && primary && !e.altKey && !isTyping) {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
      } else if (keyLower === 'y' && primary && !e.shiftKey && !e.altKey && !isTyping) {
        e.preventDefault();
        redo();
      } else if (keyLower === 'c' && primary && !e.shiftKey && !e.altKey && !isTyping) {
        e.preventDefault();
        copySelected();
      } else if (keyLower === 'v' && primary && !e.shiftKey && !e.altKey && !isTyping) {
        e.preventDefault();
        void pasteSelected();
      } else if (keyLower === 'd' && primary && !e.shiftKey && !e.altKey && !isTyping) {
        e.preventDefault();
        duplicateSelected();
      } else if (keyLower === 'g' && primary && !e.altKey && !isTyping) {
        if (e.shiftKey) {
          // Only intercept Ctrl+Shift+G when elements are selected to ungroup;
          // otherwise let the global Sessions shortcut handle it.
          if (selectedShapeId || selectedTextId || selectedArrowId || s.selectedElementIds.length > 0) {
            e.preventDefault();
            ungroupSelected();
          }
        } else {
          e.preventDefault();
          groupSelected();
        }
      } else if (e.code === 'Space' && !isTyping) {
        setSpacePressed(true);
        if (currentTool !== 'pan') {
          e.preventDefault();
        }
      } else if (!isTyping && !primary && !e.altKey) {
        if (keyLower === 'v' || e.key === '1') { commitText(); setCurrentTool('select'); }
        else if (keyLower === 'h' || e.key === '2') { commitText(); setCurrentTool('pan'); }
        else if (keyLower === 'r' || e.key === '3') { commitText(); setCurrentTool('rectangle'); }
        else if (keyLower === 'd' || e.key === '4') { commitText(); setCurrentTool('diamond'); }
        else if (keyLower === 'o' || e.key === '5') { commitText(); setCurrentTool('circle'); }
        else if (keyLower === 'l' || e.key === '6') { commitText(); setCurrentTool('line'); }
        else if (keyLower === 'a' || e.key === '7') { commitText(); setCurrentTool('connector'); }
        else if (keyLower === 'p' || e.key === '8') { commitText(); setCurrentTool('pen'); }
        else if (keyLower === 't' || e.key === '9') { commitText(); setCurrentTool('text'); }
        else if (keyLower === 'i') { commitText(); imageInputRef.current?.click(); }
        else if (keyLower === 'e' || e.key === '0') { commitText(); setCurrentTool('eraser'); }
      }
    }

    function handleKeyUp(e: KeyboardEvent) {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, [activeTextInput, activeShapeTextInput, resetDialogOpen, selectedShapeId, selectedTextId, selectedArrowId, selectedElementIds, sketchGroups, currentTool, zoomScale, panOffset]);

  // Handle custom text box ESC / Ctrl+Enter key down
  function handleTextKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setActiveTextInput(null);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      commitText();
    }
  }

  // Handle Resize of canvas viewport
  function handleResize() {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    const gridCanvas = gridCanvasRef.current;
    if (!viewport || !canvas || !gridCanvas) return;

    const newWidth = viewport.clientWidth;
    const newHeight = viewport.clientHeight;
    if (newWidth === 0 || newHeight === 0) return;
    
    setViewportWidth(newWidth);
    setViewportHeight(newHeight);
    
    const dpr = window.devicePixelRatio || 1;
    
    // Scale backing store by device pixel ratio to keep lines super crisp
    canvas.width = newWidth * dpr;
    canvas.height = newHeight * dpr;
    gridCanvas.width = newWidth * dpr;
    gridCanvas.height = newHeight * dpr;
  }

  // Trigger grid redraw & graphics repaint whenever parameters change
  useEffect(() => {
    drawGrid();
    redraw();
  }, [
    viewportWidth,
    viewportHeight,
    backgroundStyle,
    gridSpacing,
    zoomScale,
    panOffset,
    strokes,
    sketchTexts,
    arrows,
    sketchShapes,
    currentColor,
    currentTool,
    connecting,
    connectingCurrentPoint,
    drawingShape,
    shapeStartPoint,
    shapeCurrentPoint,
    isLightTheme
  ]);

  // Handle canvas sizing and viewport observers
  useEffect(() => {
    handleResize();

    const resizeObserver = new ResizeObserver(() => {
      handleResize();
    });
    if (viewportRef.current) {
      resizeObserver.observe(viewportRef.current);
    }

    const viewport = viewportRef.current;
    if (viewport) {
      viewport.addEventListener('wheel', handleWheel, { passive: false });
    }

    return () => {
      resizeObserver.disconnect();
      if (viewport) {
        viewport.removeEventListener('wheel', handleWheel);
      }
    };
  }, []);

  // Handle workspace switches and sketch loads
  useEffect(() => {
    const projectId = project?.id ?? null;
    if (projectId === loadedProjectId) return;

    if (loadedProjectId) {
      commitText(loadedProjectId);
    }

    loadSavedSketch(projectId);
    setLoadedProjectId(projectId);
  }, [project?.id]);

  // Focus textarea dynamically upon activation
  useEffect(() => {
    if (activeTextInput && textInputRef.current) {
      textInputRef.current.focus();
    }
  }, [activeTextInput]);

  useEffect(() => {
    if (activeShapeTextInput && shapeTextInputRef.current) {
      shapeTextInputRef.current.focus();
    }
  }, [activeShapeTextInput]);

  // Handle outside click to close dropdown settings
  useEffect(() => {
    if (!showSettingsDropdown) return;
    const handleOutsideClick = (e: MouseEvent) => {
      const wrapper = document.querySelector('.custom-settings-dropdown-wrapper');
      if (wrapper && !wrapper.contains(e.target as Node)) {
        setShowSettingsDropdown(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, [showSettingsDropdown]);

  function exitCanvas() {
    commitText();
    onClose?.();
  }

  return (
    <div className="sketch-overlay animate-fade" ref={rootRef}>
      <div 
        ref={viewportRef}
        className={`canvas-viewport tool-${currentTool}`}
        style={{
          cursor: sketchCursor(currentTool, {
            spacePressed,
            panning,
            // World units through the zoom, so the ring tracks both the chosen
            // eraser size and how far the canvas is zoomed in.
            eraserDiameterPx: brushSize * ERASER_WIDTH_FACTOR * zoomScale
          })
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onContextMenu={(e) => e.preventDefault()}
      >
        {/* 1. Background Grid Canvas */}
        <canvas
          ref={gridCanvasRef}
          className="grid-canvas"
        />
        
        {/* 2. Drawings Canvas */}
        <canvas
          ref={canvasRef}
          className="draw-canvas"
        />

        {/* Floating text blocks */}
        {sketchTexts.map((text) => (
          <div
            key={text.id}
            className={`floating-text font-${text.fontFamily || 'handwritten'}${selectedElementIds.includes(text.id) && currentTool === 'select' ? ' active-selected' : ''}`}
            data-text-id={text.id}
            style={{
              position: 'absolute',
              left: `${text.x * zoomScale + panOffset.x}px`,
              top: `${text.y * zoomScale + panOffset.y}px`,
              fontSize: `${text.fontSize * zoomScale}px`,
              color: text.color,
              opacity: text.opacity,
              // Legacy text has a higher default layer than shapes. Explicit
              // layer actions override that default and work across both types.
              // Grid and drawing canvases occupy layers 1 and 2. Offset every
              // interactive element into the overlay range while preserving
              // its cross-type layer order.
              zIndex: Math.max(3, (text.layer ?? 100) + 3),
              cursor: currentTool === 'eraser' ? 'pointer' : (currentTool === 'select' ? 'move' : 'inherit')
            }}
            onPointerDown={(e) => startDragText(e, text)}
            onDoubleClick={() => editExistingText(text)}
          >
            {text.value}
          </div>
        ))}

        {/* Floating shapes */}
        {sketchShapes.map((shape) => (
          <div
            key={shape.id}
            className={`floating-shape interaction-layer ${shape.type}${(selectedElementIds.includes(shape.id) || selectedShapeId === shape.id) && currentTool === 'select' ? ' active-selected' : ''}`}
            data-shape-id={shape.id}
            style={{
              position: 'absolute',
              left: `${shape.x * zoomScale + panOffset.x}px`,
              top: `${shape.y * zoomScale + panOffset.y}px`,
              width: `${shape.width * zoomScale}px`,
              height: `${shape.height * zoomScale}px`,
              border: shape.type === 'image'
                ? ((selectedElementIds.includes(shape.id) || selectedShapeId === shape.id) && currentTool === 'select' ? `1px dashed var(--accent)` : 'none')
                : (shape.borderStyle === 'none' ? 'none' : `${Math.max(1, 2 * zoomScale)}px ${shape.borderStyle} ${shape.color}`),
              borderRadius: shape.type === 'image'
                ? '0'
                : (shape.type === 'circle' ? '50%' : (['diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(shape.type) ? '0' : `${shape.borderRadius * zoomScale}px`)),
              backgroundColor: shape.type === 'image'
                ? 'transparent'
                : (shape.fillColor === 'glass'
                  ? (isLightTheme ? 'rgba(255, 255, 255, 0.45)' : 'rgba(24, 24, 30, 0.45)')
                  : (shape.fillColor === 'transparent'
                    ? 'transparent'
                    : (shape.fillColor === 'tint' || shape.fillColor.endsWith('22')
                      ? shape.color + '22'
                      : shape.fillColor)
                    )
                  ),
              backdropFilter: shape.type !== 'image' && shape.fillColor === 'glass' ? 'blur(8px)' : 'none',
              WebkitBackdropFilter: shape.type !== 'image' && shape.fillColor === 'glass' ? 'blur(8px)' : 'none',
              opacity: shape.opacity,
              // The resize handle is a child of this interaction layer. A
              // legacy/default shape layer of 0 used to put both behind the
              // drawing canvas (z-index 2), making the handle exist but remain
              // invisible. Reserve 0-2 for the canvases and offset document
              // layers above them without changing their relative order.
              zIndex: Math.max(3, (shape.layer ?? 0) + 3),
              cursor: currentTool === 'eraser' ? 'pointer' : (currentTool === 'select' ? 'move' : 'inherit')
            }}
            onPointerDown={(e) => startDragShape(e, shape)}
          >
            {/* Resize handle */}
            {(selectedShapeId === shape.id || (selectedElementIds.includes(shape.id) && currentTool === 'select')) && (
              <div 
                className="resize-handle"
                style={{
                  position: 'absolute',
                  right: '-4px',
                  bottom: '-4px',
                  width: '10px',
                  height: '10px',
                  cursor: 'se-resize',
                  zIndex: 10
                }}
                onPointerDown={(e) => startResizeShape(e, shape)}
              />
            )}

            {/* Text container / textarea inside shape */}
            {shape.type !== 'image' && (activeShapeTextInput && activeShapeTextInput.id === shape.id ? (
              <textarea
                ref={shapeTextInputRef}
                value={activeShapeTextInput.value}
                onChange={(e) => setActiveShapeTextInput({ id: shape.id, value: e.target.value })}
                onBlur={() => commitShapeText(shape.id)}
                onKeyDown={(e) => handleShapeTextKeyDown(e, shape.id)}
                onPointerDown={(e) => e.stopPropagation()}
                className={`shape-textarea font-${shape.fontFamily || 'handwritten'}`}
                style={{
                  width: '100%',
                  height: '100%',
                  color: shape.color === '#ffffff' ? '#ffffff' : (shape.color === '#18181e' ? 'var(--text-primary)' : shape.color),
                  fontSize: `${Math.max(12, 14 * zoomScale)}px`
                }}
                placeholder="Type..."
              />
            ) : (
              <div 
                className={`shape-text-container font-${shape.fontFamily || 'handwritten'}`}
                style={{
                  color: shape.color === '#ffffff' ? '#ffffff' : (shape.color === '#18181e' ? 'var(--text-primary)' : shape.color),
                  fontSize: `${Math.max(12, 14 * zoomScale)}px`
                }}
                onDoubleClick={() => editShapeText(shape)}
              >
                {shape.text}
              </div>
            ))}
          </div>
        ))}

        {/* Floating left style settings panel */}
        {showToolbar && (
          <div 
            className="sketch-style-panel scrollable"
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Stroke Color Section */}
            {currentTool !== 'eraser' && (
              <div className="style-panel-section">
                <span className="style-panel-title">Stroke Color</span>
                <div className="style-color-grid">
                  {presetColors.map((col) => {
                    const activeColor = getSelectedProperty('color', currentColor);
                    return (
                      <button
                        key={col.value}
                        className={`style-color-dot${activeColor === col.value ? ' active' : ''}`}
                        style={{
                          backgroundColor: col.value,
                          border: `1.5px solid ${col.value === '#ffffff' ? 'rgba(0,0,0,0.2)' : 'rgba(255,255,255,0.1)'}`
                        }}
                        onClick={() => updateSelectedColor(col.value)}
                        title={col.name}
                      />
                    );
                  })}
                  <button
                    className="custom-color-picker-btn"
                    onClick={() => {
                      setOpenCustomColor((current) => current === 'stroke' ? null : 'stroke');
                    }}
                    title="Custom Stroke Color"
                  >
                    <div className="custom-color-preview" style={{ backgroundColor: getSelectedProperty('color', currentColor) }} />
                    Custom
                  </button>
                  <div className="custom-color-code-row">
                    <input
                      className="custom-color-code-input"
                      value={customColor}
                      onChange={(e) => {
                        const value = e.target.value;
                        setCustomColor(value);
                        if (isHexColor(value)) updateSelectedColor(value);
                      }}
                      aria-label="Stroke color hex code"
                      spellCheck={false}
                      maxLength={7}
                    />
                    <button type="button" className="custom-color-code-btn" onClick={() => void copyColorCode(customColor)} title="Copy stroke color code">Copy</button>
                    <button type="button" className="custom-color-code-btn" onClick={() => void pasteColorCode('stroke')} title="Paste stroke color code">Paste</button>
                  </div>
                  {openCustomColor === 'stroke' && (
                    <div className="custom-color-popover" onPointerDown={(e) => e.stopPropagation()}>
                      <div className="custom-color-popover-heading">Custom stroke color</div>
                      <div className="custom-color-popover-preview" style={{ backgroundColor: isHexColor(customColor) ? customColor : '#06b6d4' }} />
                      <input
                        className="custom-color-native-input"
                        type="color"
                        value={isHexColor(customColor) ? customColor : '#06b6d4'}
                        onChange={(e) => { setCustomColor(e.target.value); updateSelectedColor(e.target.value); }}
                        title="Open color picker"
                        aria-label="Open stroke color picker"
                      />
                      <div className="custom-color-popover-actions">
                        <button type="button" className="custom-color-code-btn" onClick={() => void copyColorCode(customColor)}>Copy</button>
                        <button type="button" className="custom-color-code-btn" onClick={() => void pasteColorCode('stroke')}>Paste</button>
                        <button type="button" className="custom-color-apply-btn" onClick={() => setOpenCustomColor(null)}>Done</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Background/Fill Section (only for shapes) */}
            {(selectedShapeId || selectedElementIds.some(id => sketchShapes.some(s => s.id === id)) || ['rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Background Color</span>
                <div className="style-color-grid">
                  {/* None/Transparent option */}
                  <button
                    className={`style-color-dot${getSelectedProperty('fillColor', defaultFillColor) === 'transparent' ? ' active' : ''}`}
                    style={{
                      backgroundColor: 'transparent',
                      border: '1.5px dashed var(--text-muted)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center'
                    }}
                    onClick={() => updateSelectedProperty('fillColor', 'transparent')}
                    title="Transparent"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18" />
                    </svg>
                  </button>
                  {presetColors.map((col) => {
                    const activeFill = getSelectedProperty('fillColor', defaultFillColor);
                    return (
                      <button
                        key={col.value}
                        className={`style-color-dot${activeFill === col.value ? ' active' : ''}`}
                        style={{
                          backgroundColor: col.value,
                          border: `1.5px solid ${col.value === '#ffffff' ? 'rgba(0,0,0,0.2)' : 'rgba(255,255,255,0.1)'}`
                        }}
                        onClick={() => updateSelectedProperty('fillColor', col.value)}
                        title={col.name}
                      />
                    );
                  })}
                  <button
                    className="custom-color-picker-btn"
                    onClick={() => {
                      setOpenCustomColor((current) => current === 'fill' ? null : 'fill');
                    }}
                    title="Custom Fill Color"
                  >
                    <div className="custom-color-preview" style={{ backgroundColor: getSelectedProperty('fillColor', defaultFillColor) === 'transparent' ? '#ffffff' : getSelectedProperty('fillColor', defaultFillColor) }} />
                    Custom
                  </button>
                  <div className="custom-color-code-row">
                    <input
                      className="custom-color-code-input"
                      value={customFillColor}
                      onChange={(e) => {
                        const value = e.target.value;
                        setCustomFillColor(value);
                        if (isHexColor(value)) updateSelectedProperty('fillColor', value);
                      }}
                      aria-label="Fill color hex code"
                      spellCheck={false}
                      maxLength={7}
                    />
                    <button type="button" className="custom-color-code-btn" onClick={() => void copyColorCode(customFillColor)} title="Copy fill color code">Copy</button>
                    <button type="button" className="custom-color-code-btn" onClick={() => void pasteColorCode('fill')} title="Paste fill color code">Paste</button>
                  </div>
                  {openCustomColor === 'fill' && (
                    <div className="custom-color-popover" onPointerDown={(e) => e.stopPropagation()}>
                      <div className="custom-color-popover-heading">Custom fill color</div>
                      <div className="custom-color-popover-preview" style={{ backgroundColor: isHexColor(customFillColor) ? customFillColor : '#ffffff' }} />
                      <input
                        className="custom-color-native-input"
                        type="color"
                        value={isHexColor(customFillColor) ? customFillColor : '#ffffff'}
                        onChange={(e) => { setCustomFillColor(e.target.value); updateSelectedProperty('fillColor', e.target.value); }}
                        title="Open color picker"
                        aria-label="Open fill color picker"
                      />
                      <div className="custom-color-popover-actions">
                        <button type="button" className="custom-color-code-btn" onClick={() => void copyColorCode(customFillColor)}>Copy</button>
                        <button type="button" className="custom-color-code-btn" onClick={() => void pasteColorCode('fill')}>Paste</button>
                        <button type="button" className="custom-color-apply-btn" onClick={() => setOpenCustomColor(null)}>Done</button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Fill Style Section (only for shapes) */}
            {(selectedShapeId || selectedElementIds.some(id => sketchShapes.some(s => s.id === id)) || ['rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Fill Style</span>
                <div className="style-panel-grid">
                  {[
                    { value: 'transparent', label: 'Transparent' },
                    { value: 'hachure', label: 'Hachure' },
                    { value: 'cross-hatch', label: 'Cross Hatch' },
                    { value: 'solid', label: 'Solid' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('fillStyle', defaultFillStyle) === opt.value ? ' active' : ''}`}
                      onClick={() => {
                        updateSelectedProperty('fillStyle', opt.value);
                        if (opt.value === 'transparent') {
                          updateSelectedProperty('fillColor', 'transparent');
                        } else if (getSelectedProperty('fillColor', defaultFillColor) === 'transparent') {
                          updateSelectedProperty('fillColor', opt.value === 'solid' ? '#06b6d4' : 'tint');
                        }
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Stroke Width Section */}
            {(!selectedTextId && !selectedElementIds.some(id => sketchTexts.some(t => t.id === id)) && !['text', 'pen', 'eraser'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Stroke Width</span>
                <div className="style-panel-grid">
                  {[
                    { value: 1.5, label: 'Thin' },
                    { value: 3.5, label: 'Medium' },
                    { value: 6, label: 'Thick' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('strokeWidth', defaultStrokeWidth) === opt.value ? ' active' : ''}`}
                      onClick={() => updateSelectedProperty('strokeWidth', opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Brush / Eraser Size Section (only for pen and eraser) */}
            {(currentTool === 'pen' || currentTool === 'eraser') && (
              <div className="style-panel-section">
                <span className="style-panel-title">
                  {currentTool === 'eraser' ? 'Eraser Size' : 'Brush Size'}
                </span>
                <div className="style-panel-grid">
                  {[
                    { value: 2, label: 'Thin' },
                    { value: 6, label: 'Medium' },
                    { value: 12, label: 'Thick' },
                    { value: 24, label: 'Extra Thick' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${brushSize === opt.value ? ' active' : ''}`}
                      onClick={() => setBrushSize(opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Stroke Style Section */}
            {(!selectedTextId && !selectedElementIds.some(id => sketchTexts.some(t => t.id === id)) && !['text', 'pen', 'eraser'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Stroke Style</span>
                <div className="style-panel-grid">
                  {[
                    { value: 'solid', label: 'Solid' },
                    { value: 'dashed', label: 'Dashed' },
                    { value: 'dotted', label: 'Dotted' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('borderStyle', defaultStrokeStyle) === opt.value ? ' active' : ''}`}
                      onClick={() => updateSelectedProperty('borderStyle', opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Sloppiness / Roughness Section */}
            {(!selectedTextId && !selectedElementIds.some(id => sketchTexts.some(t => t.id === id)) && !['text', 'pen', 'eraser'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Sloppiness</span>
                <div className="style-panel-grid">
                  {[
                    { value: 0, label: 'Architect' },
                    { value: 1.5, label: 'Artist' },
                    { value: 3, label: 'Cartoonist' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('roughness', defaultRoughness) === opt.value ? ' active' : ''}`}
                      onClick={() => updateSelectedProperty('roughness', opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Edges / Corners Section (only for rectangles) */}
            {((selectedShapeId && sketchShapes.find(s => s.id === selectedShapeId)?.type === 'rectangle') ||
              (selectedElementIds.some(id => sketchShapes.some(s => s.id === id && s.type === 'rectangle'))) ||
              (currentTool === 'rectangle' && !selectedShapeId && !selectedTextId && !selectedArrowId && selectedElementIds.length === 0)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Corner Radius ({getSelectedProperty('borderRadius', defaultBorderRadius)}px)</span>
                <div className="edges-slider" style={{ padding: '4px 0' }}>
                  <input
                    type="range"
                    min="0"
                    max="40"
                    step="1"
                    value={getSelectedProperty('borderRadius', defaultBorderRadius)}
                    onChange={(e) => updateSelectedProperty('borderRadius', Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                </div>
              </div>
            )}

            {/* Font Family Section (only for text and text-enabled shapes) */}
            {(selectedTextId || selectedShapeId || selectedElementIds.length > 0 || ['text', 'rectangle', 'circle', 'diamond', 'triangle', 'hexagon', 'star', 'pentagon', 'octagon'].includes(currentTool)) && (
              <div className="style-panel-section">
                <span className="style-panel-title">Font Family</span>
                <div className="style-panel-grid">
                  {[
                    { value: 'handwritten', label: 'Handwritten' },
                    { value: 'sans-serif', label: 'Sans Serif' },
                    { value: 'monospace', label: 'Monospace' },
                    { value: 'serif', label: 'Serif' },
                    { value: 'playful', label: 'Playful' },
                    { value: 'marker', label: 'Marker' },
                    { value: 'caveat', label: 'Caveat' },
                    { value: 'comic', label: 'Comic' },
                    { value: 'manrope', label: 'Manrope' },
                    { value: 'typewriter', label: 'Typewriter' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('fontFamily', defaultFontFamily) === opt.value ? ' active' : ''}`}
                      onClick={() => updateSelectedProperty('fontFamily', opt.value)}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Font Size Section (only for text elements) */}
            {(selectedTextId || selectedElementIds.some(id => sketchTexts.some(t => t.id === id)) || currentTool === 'text') && (
              <div className="style-panel-section">
                <span className="style-panel-title">Font Size</span>
                <div className="style-panel-grid">
                  {[
                    { value: 16, label: 'Small' },
                    { value: 24, label: 'Medium' },
                    { value: 36, label: 'Large' },
                    { value: 50, label: 'X-Large' }
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      className={`style-panel-btn${getSelectedProperty('fontSize', Math.max(13, brushSize * 2.5)) === opt.value ? ' active' : ''}`}
                      onClick={() => {
                        updateSelectedProperty('fontSize', opt.value);
                        setBrushSize(Math.round(opt.value / 2.5));
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Opacity Section */}
            {currentTool !== 'eraser' && (
              <div className="style-panel-section">
                <span className="style-panel-title">Opacity ({Math.round(getSelectedProperty('opacity', brushOpacity) * 100)}%)</span>
                <div className="opacity-slider" style={{ padding: '4px 0' }}>
                  <input
                    type="range"
                    min="0.1"
                    max="1.0"
                    step="0.05"
                    value={getSelectedProperty('opacity', brushOpacity)}
                    onChange={(e) => updateSelectedProperty('opacity', Number(e.target.value))}
                    style={{ width: '100%' }}
                  />
                </div>
              </div>
            )}

            {/* Layering & Delete Actions (only when element is selected) */}
            {(selectedShapeId || selectedTextId || selectedArrowId || selectedElementIds.length > 0) && (
              <>
                <div className="menu-divider" style={{ margin: '4px 0', borderBottom: '1.5px solid var(--border)' }} />
                <div className="style-panel-section">
                  <span className="style-panel-title">Actions</span>
                  <div className="style-panel-grid">
                    {(selectedShapeId || selectedTextId || selectedElementIds.some(id => sketchShapes.some(s => s.id === id) || sketchTexts.some(t => t.id === id))) && (
                      <>
                        <button
                          className="style-panel-btn"
                          onClick={() => {
                            const ids = selectedElementIds.length > 0
                              ? selectedElementIds.filter(id => sketchShapes.some(s => s.id === id) || sketchTexts.some(t => t.id === id))
                              : [selectedShapeId ?? selectedTextId!];
                            ids.forEach(id => moveElementLayer(id, 'front'));
                          }}
                          title="Bring to Front"
                          style={{ flex: 1 }}
                        >
                          Bring Front
                        </button>
                        <button
                          className="style-panel-btn"
                          onClick={() => {
                            const ids = selectedElementIds.length > 0
                              ? selectedElementIds.filter(id => sketchShapes.some(s => s.id === id) || sketchTexts.some(t => t.id === id))
                              : [selectedShapeId ?? selectedTextId!];
                            ids.forEach(id => moveElementLayer(id, 'back'));
                          }}
                          title="Send to Back"
                          style={{ flex: 1 }}
                        >
                          Send Back
                        </button>
                      </>
                    )}
                    {selectedElementIds.length >= 2 && (
                      <button
                        className="style-panel-btn"
                        onClick={groupSelected}
                        title="Group Selection"
                        style={{ flex: '1 1 45%' }}
                      >
                        Group
                      </button>
                    )}
                    {selectedElementIds.length > 0 && sketchGroups.some(g => g.elementIds.some(id => selectedElementIds.includes(id))) && (
                      <button
                        className="style-panel-btn"
                        onClick={ungroupSelected}
                        title="Ungroup Selection"
                        style={{ flex: '1 1 45%' }}
                      >
                        Ungroup
                      </button>
                    )}
                    <button
                      className="style-panel-btn"
                      onClick={copySelected}
                      title={`Copy selected elements (${formatShortcutLabel('Ctrl+C')})`}
                      style={{ flex: '1 1 45%' }}
                    >
                      Copy
                    </button>
                    <button
                      className="style-panel-btn"
                      onClick={duplicateSelected}
                      title={`Duplicate selected elements (${formatShortcutLabel('Ctrl+D')})`}
                      style={{ flex: '1 1 45%' }}
                    >
                      Duplicate
                    </button>
                    {hasCopiedElements && (
                      <button
                        className="style-panel-btn"
                        onClick={() => void pasteSelected()}
                        title={`Paste elements from clipboard (${formatShortcutLabel('Ctrl+V')})`}
                        style={{ flex: '1 1 100%' }}
                      >
                        Paste
                      </button>
                    )}
                    <button
                      className="style-panel-btn delete-btn"
                      onClick={deleteSelected}
                      title="Delete Element"
                      style={{
                        flex: '1 1 100%',
                        background: 'rgba(248, 113, 113, 0.1)',
                        color: 'var(--error)',
                        borderColor: 'rgba(248, 113, 113, 0.2)'
                      }}
                    >
                      Delete Selected
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* General Clipboard Paste Action (when nothing is selected but has elements) */}
            {!selectedShapeId && !selectedTextId && !selectedArrowId && selectedElementIds.length === 0 && hasCopiedElements && (
              <>
                <div className="menu-divider" style={{ margin: '4px 0', borderBottom: '1.5px solid var(--border)' }} />
                <div className="style-panel-section">
                  <span className="style-panel-title">Clipboard</span>
                  <div className="style-panel-grid">
                    <button
                      className="style-panel-btn"
                      onClick={() => void pasteSelected()}
                      title={`Paste elements from clipboard (${formatShortcutLabel('Ctrl+V')})`}
                      style={{ flex: '1 1 100%' }}
                    >
                      Paste Elements
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* Interactive typing input overlay */}
        {activeTextInput && (
          <textarea
            ref={textInputRef}
            value={activeTextInput.value}
            onChange={(e) => setActiveTextInput({ ...activeTextInput, value: e.target.value })}
            onKeyDown={handleTextKeyDown}
            onBlur={() => commitText()}
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              left: `${activeTextInput.x * zoomScale + panOffset.x}px`,
              top: `${activeTextInput.y * zoomScale + panOffset.y}px`,
              fontSize: `${Math.max(13, brushSize * 2.5) * zoomScale}px`,
              color: currentColor,
              background: 'rgba(var(--bg-primary-rgb, 24, 24, 30), 0.85)',
              border: '1px solid var(--accent)',
              outline: 'none',
              padding: '4px 8px',
              borderRadius: '6px',
              fontFamily: getFontFamilyString(defaultFontFamily),
              minWidth: `${150 * zoomScale}px`,
              minHeight: `${40 * zoomScale}px`,
              maxWidth: `${400 * zoomScale}px`,
              zIndex: 9020,
              resize: 'both',
              overflow: 'hidden',
              caretColor: 'var(--accent)',
              boxShadow: 'var(--shadow-sm)'
            }}
            placeholder={`Type notes... (${formatShortcutLabel('Ctrl+Enter')} to commit)`}
          />
        )}
      </div>

      {/* Sleek horizontal centered top toolbar (Excalidraw-like) */}
      {showToolbar ? (
        <div 
          className="sketch-toolbar bento-card animate-scale"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Collapse Button */}
          <button
            className="tool-btn collapse-btn"
            onClick={() => setShowToolbar(false)}
            title="Hide Toolbar"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="18 15 12 9 6 15"/>
            </svg>
          </button>

          <div className="divider hide-on-stack" />

          {/* Group 1: Canvas Drawing Tools */}
          <div className="toolbar-group draw-group">
            <div className="toolbar-section main-tools">
              <button
                className={`tool-btn${currentTool === 'select' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('select'); }}
                title="Select & Move (V / 1)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m3 3 7.07 16.97 2.51-7.39 7.39-2.51L3 3z"/>
                  <path d="m13 13 6 6"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'pan' || spacePressed ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('pan'); }}
                title="Pan Canvas (Hold Space / H / 2)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 11V6a2 2 0 0 0-4 0v4"/>
                  <path d="M14 10V5a2 2 0 0 0-4 0v6"/>
                  <path d="M10 10V7a2 2 0 0 0-4 0v7"/>
                  <path d="M6 13V9a2 2 0 0 0-4 0v6a7 7 0 0 0 7 7h3a6 6 0 0 0 6-6v-5a2 2 0 0 0-4 0v1"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'rectangle' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('rectangle'); }}
                title="Rectangle Shape (R / 3)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'diamond' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('diamond'); }}
                title="Diamond Shape (D / 4)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2L2 12l10 10 10-10L12 2z"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'circle' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('circle'); }}
                title="Circle Shape (O / 5)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'triangle' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('triangle'); }}
                title="Triangle Shape"
                aria-label="Triangle Shape"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3 9 18H3L12 3Z" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'hexagon' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('hexagon'); }}
                title="Hexagon Shape"
                aria-label="Hexagon Shape"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m7 3 10 0 4 4v10l-4 4H7l-4-4V7l4-4Z" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'star' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('star'); }}
                title="Star Shape"
                aria-label="Star Shape"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'pentagon' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('pentagon'); }}
                title="Pentagon Shape"
                aria-label="Pentagon Shape"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m12 3 8.6 6.2-3.3 10.1H6.7L3.4 9.2 12 3Z" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'octagon' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('octagon'); }}
                title="Octagon Shape"
                aria-label="Octagon Shape"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m8 3 8 0 5 5v8l-5 5H8l-5-5V8l5-5Z" />
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'line' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('line'); }}
                title="Straight Line (L / 6)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="19" x2="19" y2="5"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'connector' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('connector'); }}
                title="Arrow Connector (A / 7)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="19" x2="19" y2="5"/>
                  <polyline points="12 5 19 5 19 12"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'pen' && !spacePressed ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('pen'); }}
                title="Draw Freehand (P / 8)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 20h9"/>
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'text' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('text'); }}
                title="Type text (T / 9)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="4 7 4 4 20 4 20 7"/>
                  <line x1="9" y1="20" x2="15" y2="20"/>
                  <line x1="12" y1="4" x2="12" y2="20"/>
                </svg>
              </button>
              <button
                className="tool-btn"
                onClick={() => {
                  commitText();
                  imageInputRef.current?.click();
                }}
                title="Import Image (I)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                  <circle cx="8.5" cy="8.5" r="1.5"/>
                  <polyline points="21 15 16 10 5 21"/>
                </svg>
              </button>
              <button
                className={`tool-btn${currentTool === 'eraser' ? ' active' : ''}`}
                onClick={() => { commitText(); setCurrentTool('eraser'); }}
                title="Erase lines, text, or shapes (E / 0)"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M20 20H7L3 16C2 15 2 13 3 12L13 2L22 11L20 13"/>
                  <path d="M17 17l-4-4"/>
                </svg>
              </button>
            </div>
          </div>
        </div>
      ) : (
        <button 
          className="toolbar-toggle bento-card animate-scale"
          onClick={() => setShowToolbar(true)}
          title="Show controls"
          style={{ position: 'absolute', top: '20px', left: '50%', transform: 'translateX(-50%)', zIndex: 9010 }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 20h9"/>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
          </svg>
        </button>
      )}

      {/* Floating bottom-left panel (zoom + history controls) */}
      {showToolbar && (
        <div 
          className="sketch-bottom-left-panel"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Zoom controls */}
          <button className="tool-btn zoom-btn" style={{ width: '24px', height: '24px' }} onClick={() => zoomCentered(0.85)} title="Zoom Out">-</button>
          <button className="zoom-display-btn" style={{ padding: '2px 6px', fontSize: '11px', fontWeight: 600, minWidth: '44px' }} onClick={resetZoom} title="Reset Zoom">{Math.round(zoomScale * 100)}%</button>
          <button className="tool-btn zoom-btn" style={{ width: '24px', height: '24px' }} onClick={() => zoomCentered(1.15)} title="Zoom In">+</button>

          <div className="divider" style={{ height: '16px', margin: '0 2px' }} />

          {/* Undo/Redo */}
          <button
            className="tool-btn"
            style={{ width: '24px', height: '24px' }}
            disabled={!canUndo}
            onClick={undo}
            title={`Undo (${formatShortcutLabel('Ctrl+Z')})`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 7v6h6"/>
              <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/>
            </svg>
          </button>
          <button
            className="tool-btn"
            style={{ width: '24px', height: '24px' }}
            disabled={!canRedo}
            onClick={redo}
            title={`Redo (${formatShortcutLabel('Ctrl+Y')} / ${formatShortcutLabel('Ctrl+Shift+Z')})`}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 7v6h-6"/>
              <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"/>
            </svg>
          </button>
        </div>
      )}

      {/* Floating top-right actions panel */}
      {showToolbar && (
        <div 
          className="sketch-top-right-panel"
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Grid settings trigger */}
          <div className="custom-settings-dropdown-wrapper">
            <button
              type="button"
              className={`settings-trigger-btn${showSettingsDropdown ? ' open' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                setShowSettingsDropdown(!showSettingsDropdown);
              }}
              title="Canvas Grid Settings"
              style={{ padding: '0 8px', border: 'none', background: 'transparent' }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                <line x1="9" y1="3" x2="9" y2="21" />
                <line x1="15" y1="3" x2="15" y2="21" />
                <line x1="3" y1="9" x2="21" y2="9" />
                <line x1="3" y1="15" x2="21" y2="15" />
              </svg>
            </button>

            {showSettingsDropdown && (
              <div 
                className="settings-dropdown-panel" 
                onClick={(e) => e.stopPropagation()}
                style={{ top: 'calc(100% + 10px)', right: 0 }}
              >
                {/* Cohesive visual presets */}
                <div className="panel-section">
                  <div className="section-title">Design Presets</div>
                  <div className="grid-style-options design-preset-options">
                    {[
                      { value: 'excalidraw', label: 'Hand drawn' },
                      { value: 'blueprint', label: 'Blueprint' },
                      { value: 'sticky-notes', label: 'Sticky Notes' },
                      { value: 'ink', label: 'Ink Sketch' }
                    ].map((preset) => (
                      <button
                        key={preset.value}
                        type="button"
                        className="style-opt-btn"
                        onClick={() => applyDesignPreset(preset.value as SketchDesignPreset)}
                        title={`Apply ${preset.label} defaults to new elements and the current selection`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="preset-hint">Applies to new elements and selected shapes/text.</div>
                </div>

                {/* Background Section */}
                <div className="panel-section">
                  <div className="section-title">Background Style</div>
                  <div className="grid-style-options">
                    {[
                      { value: 'dot-grid', label: 'Dot Grid' },
                      { value: 'line-grid', label: 'Graph Grid' },
                      { value: 'isometric-grid', label: 'Isometric' },
                      { value: 'blackboard', label: 'Blackboard' },
                      { value: 'blueprint', label: 'Blueprint' },
                      { value: 'solid-dark', label: 'Solid Dark' },
                      { value: 'solid-light', label: 'Solid Light' }
                    ].map((style) => (
                      <button 
                        key={style.value}
                        type="button" 
                        className={`style-opt-btn${backgroundStyle === style.value ? ' active' : ''}`}
                        onClick={() => {
                          setBackgroundStyle(style.value as SketchBackgroundStyle);
                          setTimeout(() => persistCanvasSnapshot(), 10);
                        }}
                      >
                        {style.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Grid Settings */}
                {['dot-grid', 'line-grid', 'isometric-grid', 'blackboard', 'blueprint'].includes(backgroundStyle) && (
                  <div className="panel-section">
                    <div className="section-title">Grid Configuration</div>
                    
                    {/* Spacing Buttons */}
                    <div className="setting-row">
                      <span className="setting-label">Grid Spacing</span>
                      <div className="spacing-btn-group">
                        {[12, 24, 48].map((spacing) => (
                          <button
                            key={spacing}
                            type="button"
                            className={`spacing-btn${gridSpacing === spacing ? ' active' : ''}`}
                            onClick={() => {
                              setGridSpacing(spacing);
                              setTimeout(() => persistCanvasSnapshot(), 10);
                            }}
                          >
                            {spacing}px
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Snap Toggle */}
                    <div className="setting-row">
                      <span className="setting-label">Snap to Grid</span>
                      <label className="switch-control">
                        <input
                          type="checkbox"
                          checked={snapToGrid}
                          onChange={(e) => {
                            setSnapToGrid(e.target.checked);
                            setTimeout(() => persistCanvasSnapshot(), 10);
                          }}
                        />
                        <span className="switch-slider" />
                      </label>
                    </div>
                  </div>
                )}

                {/* JSON Utilities */}
                <div className="panel-section utilities-section">
                  <div className="section-title">Utilities</div>
                  <div className="utility-buttons">
                    <button type="button" className="util-btn" onClick={exportJSON}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="7 10 12 15 17 10" />
                        <line x1="12" y1="15" x2="12" y2="3" />
                      </svg>
                      Export JSON
                    </button>
                    <button type="button" className="util-btn" onClick={() => jsonFileInputRef.current?.click()}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" y1="3" x2="12" y2="15" />
                      </svg>
                      Import JSON
                    </button>
                    <button type="button" className="util-btn" onClick={copyEntireCanvas} title="Copy entire drawing to clipboard">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      </svg>
                      Copy Canvas
                    </button>
                    <button type="button" className="util-btn" onClick={() => void copySketchScreenshot()} title="Copy a PNG screenshot to paste into an agent">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M5 7h3l1.5-2h5L16 7h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
                        <circle cx="12" cy="13" r="3.5" />
                      </svg>
                      Copy Screenshot
                    </button>
                    <button type="button" className="util-btn" onClick={() => setResetDialogOpen(true)} title="Reset sketch settings and view">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 12a9 9 0 1 0 3-6.7" />
                        <polyline points="3 4 3 10 9 10" />
                      </svg>
                      Reset
                    </button>
                    <button type="button" className="util-btn" onClick={pasteEntireCanvas} title="Replace canvas from copied drawing in clipboard">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                        <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
                      </svg>
                      Paste Canvas
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="divider" style={{ height: '16px', margin: '0 2px' }} />

          {/* Action buttons: Save, Export PNG, Screenshot, Reset */}
          <button
            className="tool-btn"
            style={{ width: '28px', height: '28px' }}
            onClick={downloadPNG}
            title="Export PNG File"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
          </button>

          <button
            className="tool-btn"
            style={{ width: '28px', height: '28px' }}
            onClick={() => void copySketchScreenshot()}
            title="Copy Sketch Screenshot"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 7h3l1.5-2h5L16 7h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
          </button>

          <button
            className="tool-btn"
            style={{ width: '28px', height: '28px' }}
            onClick={() => setResetDialogOpen(true)}
            title="Reset Sketch"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 12a8 8 0 1 0 2.3-5.7" />
              <polyline points="4 4 4 10 10 10" />
            </svg>
          </button>

          <button
            className="tool-btn"
            style={{ width: '28px', height: '28px' }}
            disabled={isSaving}
            onClick={saveToWorkspace}
            title="Save sketch to Project folder (.spacron/sketches/)"
          >
            {isSaving ? (
              <span className="saving-spinner" />
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/>
                <polyline points="17 21 17 13 7 13 7 21"/>
                <polyline points="7 3 7 8 15 8"/>
              </svg>
            )}
          </button>

          <div className="divider" style={{ height: '16px', margin: '0 2px' }} />

          {/* Close button */}
          <button
            className="tool-btn exit-btn"
            style={{ width: '28px', height: '28px' }}
            onClick={exitCanvas}
            title="Close Sketch Canvas (Esc)"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      )}

      {resetDialogOpen && (
        <div
          className="sketch-reset-backdrop"
          role="presentation"
          onPointerDown={() => setResetDialogOpen(false)}
        >
          <div
            className="sketch-reset-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sketch-reset-title"
            onPointerDown={(e) => e.stopPropagation()}
          >
            <div className="sketch-reset-dialog-header">
              <div>
                <h2 id="sketch-reset-title">Reset sketch</h2>
                <p>What would you like to reset?</p>
              </div>
              <button type="button" className="sketch-reset-close" onClick={() => setResetDialogOpen(false)} aria-label="Close reset dialog">×</button>
            </div>
            <div className="sketch-reset-options">
              <button type="button" onClick={resetSketchView}>
                <strong>Reset view</strong>
                <span>Return zoom and position to normal.</span>
              </button>
              <button type="button" onClick={resetSketchSettings}>
                <strong>Reset settings</strong>
                <span>Restore normal colors, fonts, fills, and grid settings.</span>
              </button>
              <button type="button" className="sketch-reset-danger" onClick={clearSketchArtwork}>
                <strong>Clear artwork</strong>
                <span>Remove everything from this sketch.</span>
              </button>
            </div>
            <button type="button" className="sketch-reset-cancel" onClick={() => setResetDialogOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
      
      <input
        ref={jsonFileInputRef}
        type="file"
        accept=".json"
        style={{ display: 'none' }}
        onChange={handleJSONImport}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        style={{ display: 'none' }}
        onChange={handleImageImport}
      />
    </div>
  );
}
