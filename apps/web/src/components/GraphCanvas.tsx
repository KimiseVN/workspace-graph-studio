import { LocateFixed, RotateCcw, RotateCw, ZoomIn, ZoomOut } from 'lucide-react';
import type { CanvasViewAnalysis, GraphEdge, GraphNode, GraphSnapshot } from '@wgs/shared';
import ForceGraph3D from 'react-force-graph-3d';
import { useEffect, useMemo, useRef, useState } from 'react';

interface GraphCanvasProps {
  snapshot: GraphSnapshot | null;
  selectedNodeId: string | null;
  onSelectNode: (nodeId: string | null) => void;
  focusLabel?: string;
  connectionAnalysis?: CanvasViewAnalysis | null;
  connectionScopeRelativePath?: string | null;
  connectionScopeKind?: string | null;
}

interface HoverState {
  x: number;
  y: number;
  label: string;
  secondary: string;
}

interface GraphCanvasNode extends GraphNode {
  x?: number;
  y?: number;
  z?: number;
  fx?: number;
  fy?: number;
  fz?: number;
}

interface GraphCanvasLink extends Omit<GraphEdge, 'source' | 'target'> {
  source: string | GraphCanvasNode;
  target: string | GraphCanvasNode;
  color?: string;
}

type GraphRenderNode = GraphCanvasNode & {
  id?: string | number;
  x?: number;
  y?: number;
  z?: number;
  [key: string]: unknown;
};

type GraphRenderLink = GraphCanvasLink & {
  source?: string | number | GraphRenderNode;
  target?: string | number | GraphRenderNode;
  [key: string]: unknown;
};

type OrbitVector = {
  x: number;
  y: number;
  z: number;
};

type NodeOrbitState = {
  parentId: string | null;
  systemCenter: OrbitVector;
  basis: {
    tangentU: OrbitVector;
    tangentV: OrbitVector;
    normal: OrbitVector;
  };
  radius: number;
  phase: number;
  speed: number;
  verticalPhase: number;
  verticalAmplitude: number;
};

interface GraphCameraLike {
  position: {
    x: number;
    y: number;
    z: number;
  };
}

interface GraphControlsLike {
  target: {
    x: number;
    y: number;
    z: number;
  };
  update(): void;
  addEventListener?: (eventName: string, callback: () => void) => void;
  removeEventListener?: (eventName: string, callback: () => void) => void;
}

interface GraphLinkForceLike {
  distance?: (value: number | ((link: GraphRenderLink) => number)) => unknown;
  strength?: (value: number | ((link: GraphRenderLink) => number)) => unknown;
  iterations?: (value: number) => unknown;
}

interface GraphChargeForceLike {
  strength?: (value: number | ((node: GraphRenderNode) => number)) => unknown;
  distanceMax?: (value: number) => unknown;
}

interface GraphCanvasHandle {
  cameraPosition(
    position: Partial<{ x: number; y: number; z: number }>,
    lookAt?: { x: number; y: number; z: number },
    transitionMs?: number,
  ): unknown;
  zoomToFit(durationMs?: number, padding?: number, nodeFilter?: (node: object) => boolean): unknown;
  graph2ScreenCoords(x: number, y: number, z: number): { x: number; y: number; z: number };
  d3Force?: (forceName: string, forceFn?: unknown) => unknown;
  d3ReheatSimulation?: () => unknown;
  camera?: () => GraphCameraLike;
  controls?: () => GraphControlsLike | undefined;
}

const FILE_TYPE_LEGEND = [
  { label: 'TypeScript', extension: '.ts' },
  { label: 'TSX', extension: '.tsx' },
  { label: 'JavaScript', extension: '.js' },
  { label: 'JSON', extension: '.json' },
  { label: 'Styles', extension: '.css' },
  { label: 'Rust', extension: '.rs' },
  { label: 'Python', extension: '.py' },
  { label: 'Config', extension: '.toml' },
] as const;

const CAMERA_DISTANCE_MIN = 120;
const CAMERA_DISTANCE_MAX = 1100;
const CAMERA_DISTANCE_DEFAULT = 420;
const CAMERA_ROTATION_STEP = Math.PI / 8;
const LINE_ANIMATION_FPS = 10;
const LINE_MOTION_SPEED = 0.008;
const PROJECT_SYSTEM_RADIUS = 760;
const PROJECT_SYSTEM_JITTER = 18;
const ROOT_ORBIT_RADIUS = 158;
const ROOT_ORBIT_SHELL_STEP = 54;
const DIRECTORY_ORBIT_RADIUS = 92;
const DIRECTORY_ORBIT_SHELL_STEP = 32;
const FILE_ORBIT_RADIUS = 48;
const FILE_ORBIT_SHELL_STEP = 18;
const ORBIT_JITTER = 6;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function getExtensionColor(extension: string) {
  switch (extension.toLowerCase()) {
    case '.ts':
    case '.tsx':
      return '#38bdf8';
    case '.js':
    case '.jsx':
      return '#facc15';
    case '.json':
      return '#fb7185';
    case '.css':
    case '.scss':
    case '.sass':
      return '#f472b6';
    case '.html':
      return '#fb923c';
    case '.md':
      return '#c084fc';
    case '.rs':
      return '#f97316';
    case '.py':
      return '#22c55e';
    case '.go':
      return '#60a5fa';
    case '.java':
      return '#ef4444';
    case '.cs':
      return '#a78bfa';
    case '.toml':
    case '.yaml':
    case '.yml':
      return '#2dd4bf';
    default:
      return '#94a3b8';
  }
}

function getNodeColor(node: GraphCanvasNode, activeNodeId: string | null) {
  if (String(node?.id) === activeNodeId) {
    return '#f8fafc';
  }

  if (typeof node?.color === 'string' && node.color) {
    return node.color;
  }

  if (node?.kind === 'file') {
    return getExtensionColor(String(node?.extension ?? ''));
  }

  if (node?.isHot) {
    return '#f97316';
  }

  switch (String(node?.kind ?? '')) {
    case 'project':
      return '#38bdf8';
    case 'directory':
      return '#8b5cf6';
    case 'symbol':
      return '#f59e0b';
    case 'external':
      return '#f87171';
    case 'change':
      return '#22c55e';
    case 'file':
      return '#34d399';
    default:
      return '#94a3b8';
  }
}

function getNodeValue(node: GraphCanvasNode, activeNodeId: string | null) {
  const base =
    typeof node?.val === 'number'
      ? node.val
      : typeof node?.size === 'number'
        ? node.size
        : node?.kind === 'project'
          ? 28
          : node?.kind === 'directory'
            ? 10
            : 3.4;

  return String(node?.id) === activeNodeId ? base * 2.05 : base;
}

function getNodeLabel(node: GraphCanvasNode) {
  const displayName = String(node.label ?? node.relativePath ?? node.path ?? node.id ?? 'Unknown node');
  const pathLabel = String(node?.relativePath ?? node?.path ?? '');
  const kindLabel = String(node?.kind ?? '');
  const extensionLabel = String(node?.extension ?? '');

  const lines = [
    displayName,
    kindLabel ? `kind: ${kindLabel}` : null,
    extensionLabel ? `type: ${extensionLabel}` : null,
    pathLabel || null,
  ].filter(Boolean);

  return lines.join('\n');
}

function getNodeHoverLabel(node: GraphCanvasNode) {
  return String(node.label ?? node.relativePath ?? node.path ?? node.id ?? 'Unknown');
}

function getNodeHoverSecondary(node: GraphCanvasNode) {
  const kindLabel = String(node?.kind ?? '');
  const pathLabel = String(node?.relativePath ?? node?.path ?? '');
  const extensionLabel = String(node?.extension ?? '');

  return [kindLabel, extensionLabel, pathLabel].filter(Boolean).join(' · ');
}

function getLinkBaseColor(link: GraphRenderLink): string {
  switch (link.kind) {
    case 'imports':
      return 'rgba(56, 189, 248, 0.92)';
    case 'references':
      return 'rgba(167, 139, 250, 0.9)';
    case 'semantic':
      return 'rgba(45, 212, 191, 0.88)';
    case 'depends_on':
      return 'rgba(250, 204, 21, 0.92)';
    case 'changes':
      return 'rgba(34, 197, 94, 0.84)';
    case 'related':
      return 'rgba(244, 114, 182, 0.9)';
    case 'contains':
      return 'rgba(148, 163, 184, 0.18)';
    default:
      return 'rgba(148, 163, 184, 0.32)';
  }
}

function getLinkWidth(link: GraphRenderLink): number {
  switch (link.kind) {
    case 'imports':
    case 'references':
      return 2.6;
    case 'semantic':
    case 'depends_on':
      return 2.2;
    case 'related':
      return 2.1;
    case 'changes':
      return 1.8;
    case 'contains':
      return 0.45;
    default:
      return 1.2;
  }
}

function hasStableNodeCoords(node: GraphRenderNode) {
  const x = Number(node.x);
  const y = Number(node.y);
  const z = Number(node.z);

  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Math.hypot(x, y, z) > 1;
}

function getLinkEndpointId(endpoint: GraphRenderLink['source'] | GraphRenderLink['target']) {
  if (typeof endpoint === 'string' || typeof endpoint === 'number') {
    return String(endpoint);
  }

  if (endpoint && typeof endpoint === 'object') {
    return String(endpoint.id ?? '');
  }

  return '';
}

function hashString(input: string) {
  let hash = 0;

  for (let index = 0; index < input.length; index += 1) {
    hash = (hash * 31 + input.charCodeAt(index)) % 100000;
  }

  return hash;
}

function withAlpha(color: string, alpha: number) {
  const clampedAlpha = clamp(alpha, 0, 1);
  const rgbaMatch = color.match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i,
  );

  if (rgbaMatch) {
    return `rgba(${rgbaMatch[1]}, ${rgbaMatch[2]}, ${rgbaMatch[3]}, ${clampedAlpha})`;
  }

  const hex = color.replace('#', '');

  if (hex.length === 6) {
    const red = Number.parseInt(hex.slice(0, 2), 16);
    const green = Number.parseInt(hex.slice(2, 4), 16);
    const blue = Number.parseInt(hex.slice(4, 6), 16);

    return `rgba(${red}, ${green}, ${blue}, ${clampedAlpha})`;
  }

  return color;
}

function getAnimatedLinkFactor(link: GraphRenderLink, phase: number) {
  const linkKey = `${getLinkEndpointId(link.source)}:${getLinkEndpointId(link.target)}:${String(
    link.kind ?? '',
  )}`;
  const linkHash = hashString(linkKey);
  const offset = (linkHash % 360) * (Math.PI / 180);
  const speedFactor = clamp(LINE_MOTION_SPEED * 140, 0.2, 2.8);

  return 0.55 + 0.45 * ((Math.sin(phase * speedFactor + offset) + 1) / 2);
}

function getProjectClusterKey(node: GraphRenderNode) {
  const projectId = String(node.projectId ?? '').trim();
  const normalizedPath = String(node.relativePath ?? node.path ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const segments = normalizedPath.split('/').filter(Boolean);
  const rootSegment = segments[0] ?? '';

  if (node.kind === 'project') {
    return projectId || rootSegment || 'workspace';
  }

  if (rootSegment) {
    return projectId ? `${projectId}:${rootSegment}` : rootSegment;
  }

  return projectId || 'workspace';
}

function vectorLength(vector: { x: number; y: number; z: number }) {
  return Math.hypot(vector.x, vector.y, vector.z) || 1;
}

function normalizeVector(vector: { x: number; y: number; z: number }) {
  const length = vectorLength(vector);

  return {
    x: vector.x / length,
    y: vector.y / length,
    z: vector.z / length,
  };
}

function crossProduct(
  left: { x: number; y: number; z: number },
  right: { x: number; y: number; z: number },
) {
  return {
    x: left.y * right.z - left.z * right.y,
    y: left.z * right.x - left.x * right.z,
    z: left.x * right.y - left.y * right.x,
  };
}

function getLocalSphereBasis(anchor: { x: number; y: number; z: number }) {
  const normal = normalizeVector(
    vectorLength(anchor) > 1 ? anchor : { x: 0.35, y: 1, z: 0.28 },
  );
  const reference = Math.abs(normal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const tangentU = normalizeVector(crossProduct(normal, reference));
  const tangentV = normalizeVector(crossProduct(normal, tangentU));

  return { normal, tangentU, tangentV };
}

function getProjectSystemCenter(index: number, total: number) {
  const safeTotal = Math.max(total, 1);
  const y = 1 - ((index + 0.5) / safeTotal) * 2;
  const radial = Math.sqrt(Math.max(1 - y * y, 0));
  const phi = index * Math.PI * (3 - Math.sqrt(5));
  const jitterSeed = total * 17 + index;
  const radius = PROJECT_SYSTEM_RADIUS + ((jitterSeed % 5) - 2) * PROJECT_SYSTEM_JITTER;

  return {
    x: Math.cos(phi) * radial * radius,
    y: y * radius * 0.92 + ((Math.floor(jitterSeed / 11) % 5) - 2) * 8,
    z: Math.sin(phi) * radial * radius + ((Math.floor(jitterSeed / 7) % 5) - 2) * 10,
  };
}

function getFibonacciSpherePoint(index: number, total: number, phase = 0) {
  const safeTotal = Math.max(total, 1);
  const y = 1 - ((index + 0.5) / safeTotal) * 2;
  const radial = Math.sqrt(Math.max(1 - y * y, 0));
  const theta = (index + phase) * Math.PI * (3 - Math.sqrt(5));

  return {
    x: Math.cos(theta) * radial,
    y,
    z: Math.sin(theta) * radial,
  };
}

function getOrbitFrame(
  seedSource: string,
  anchor: { x: number; y: number; z: number },
  systemCenter: { x: number; y: number; z: number },
) {
  const seed = hashString(seedSource);
  const normal = normalizeVector({
    x: anchor.x - systemCenter.x + ((seed % 7) - 3) * 0.21,
    y: anchor.y - systemCenter.y + ((Math.floor(seed / 7) % 7) - 3) * 0.18,
    z: anchor.z - systemCenter.z + ((Math.floor(seed / 13) % 7) - 3) * 0.21,
  });
  const reference = Math.abs(normal.y) < 0.92 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const tangentU = normalizeVector(crossProduct(normal, reference));
  const tangentV = normalizeVector(crossProduct(normal, tangentU));

  return { normal, tangentU, tangentV };
}

function getOrbitShellCapacity(parentNode?: GraphRenderNode) {
  switch (String(parentNode?.kind ?? '')) {
    case 'project':
      return 18;
    case 'directory':
      return 14;
    case 'file':
      return 10;
    default:
      return 12;
  }
}

function getOrbitBaseRadius(node: GraphRenderNode, parentNode: GraphRenderNode | undefined, depth: number) {
  switch (String(parentNode?.kind ?? '')) {
    case 'project':
      return node.kind === 'directory' ? ROOT_ORBIT_RADIUS + depth * 10 : ROOT_ORBIT_RADIUS * 0.76 + depth * 8;
    case 'directory':
      return node.kind === 'directory'
        ? DIRECTORY_ORBIT_RADIUS + depth * 7
        : DIRECTORY_ORBIT_RADIUS * 0.74 + depth * 5;
    case 'file':
      return FILE_ORBIT_RADIUS;
    default:
      return ROOT_ORBIT_RADIUS + depth * 9;
  }
}

function getOrbitShellStep(node: GraphRenderNode, parentNode?: GraphRenderNode) {
  switch (String(parentNode?.kind ?? '')) {
    case 'project':
      return node.kind === 'directory' ? ROOT_ORBIT_SHELL_STEP : DIRECTORY_ORBIT_SHELL_STEP;
    case 'directory':
      return node.kind === 'directory' ? DIRECTORY_ORBIT_SHELL_STEP : FILE_ORBIT_SHELL_STEP;
    default:
      return FILE_ORBIT_SHELL_STEP;
  }
}

function getOrbitAngularSpeed(node: GraphRenderNode, parentNode: GraphRenderNode | undefined, depth: number) {
  const parentKind = String(parentNode?.kind ?? '');
  const baseSpeed =
    parentKind === 'project' ? 0.12 : parentKind === 'directory' ? 0.18 : parentKind === 'file' ? 0.24 : 0.14;
  const kindFactor = node.kind === 'directory' ? 0.72 : node.kind === 'project' ? 0 : 1;
  const depthFactor = 1 + Math.min(depth, 6) * 0.04;

  return baseSpeed * kindFactor * depthFactor;
}

function getOrbitVerticalAmplitude(node: GraphRenderNode, parentNode?: GraphRenderNode) {
  const parentKind = String(parentNode?.kind ?? '');

  if (parentKind === 'project') {
    return node.kind === 'directory' ? 0.32 : 0.2;
  }

  if (parentKind === 'directory') {
    return node.kind === 'directory' ? 0.24 : 0.16;
  }

  return 0.14;
}

function getOrbitPositionAtTime(
  orbitState: NodeOrbitState,
  parentPosition: OrbitVector,
  elapsedSeconds: number,
): OrbitVector {
  const longitude = orbitState.phase + elapsedSeconds * orbitState.speed;
  const latitude = clamp(
    Math.sin(elapsedSeconds * orbitState.speed * 0.65 + orbitState.verticalPhase) * orbitState.verticalAmplitude,
    -0.82,
    0.82,
  );
  const planarRadius = Math.cos(latitude) * orbitState.radius;
  const verticalOffset = Math.sin(latitude) * orbitState.radius;

  return {
    x:
      parentPosition.x +
      orbitState.basis.tangentU.x * Math.cos(longitude) * planarRadius +
      orbitState.basis.tangentV.x * Math.sin(longitude) * planarRadius +
      orbitState.basis.normal.x * verticalOffset,
    y:
      parentPosition.y +
      orbitState.basis.tangentU.y * Math.cos(longitude) * planarRadius +
      orbitState.basis.tangentV.y * Math.sin(longitude) * planarRadius +
      orbitState.basis.normal.y * verticalOffset,
    z:
      parentPosition.z +
      orbitState.basis.tangentU.z * Math.cos(longitude) * planarRadius +
      orbitState.basis.tangentV.z * Math.sin(longitude) * planarRadius +
      orbitState.basis.normal.z * verticalOffset,
  };
}

function getOrbitalNodeLayout(
  node: GraphRenderNode,
  anchor: OrbitVector,
  systemCenter: OrbitVector,
  orbitIndex: number,
  orbitTotal: number,
  parentNode?: GraphRenderNode,
) {
  const seedKey = String(node.id ?? node.relativePath ?? node.path ?? 'node');
  const seed = hashString(seedKey);
  const depth = clamp(Number(node.depth ?? 0), 0, 8);
  const capacity = getOrbitShellCapacity(parentNode);
  const shellIndex = Math.floor(orbitIndex / capacity);
  const shellOffset = orbitIndex % capacity;
  const shellSize = Math.max(Math.min(capacity, orbitTotal - shellIndex * capacity), 1);
  const orbitRadius = getOrbitBaseRadius(node, parentNode, depth) + shellIndex * getOrbitShellStep(node, parentNode);
  const frame = getOrbitFrame(`${String(parentNode?.id ?? 'system')}:${seedKey}`, anchor, systemCenter);
  const point = getFibonacciSpherePoint(shellOffset, shellSize, (seed % 19) * 0.11);
  const phase = Math.atan2(point.z, point.x) + ((seed % 17) - 8) * 0.035;
  const verticalPhase = (point.y + 1) * Math.PI + ((Math.floor(seed / 17) % 9) - 4) * 0.08;
  const orbitState: NodeOrbitState = {
    parentId: parentNode?.id ? String(parentNode.id) : null,
    systemCenter,
    basis: {
      tangentU: frame.tangentU,
      tangentV: frame.tangentV,
      normal: frame.normal,
    },
    radius: orbitRadius,
    phase,
    speed: getOrbitAngularSpeed(node, parentNode, depth),
    verticalPhase,
    verticalAmplitude: getOrbitVerticalAmplitude(node, parentNode),
  };

  return {
    position: getOrbitPositionAtTime(orbitState, anchor, 0),
    orbitState,
  };
}

function getCameraState(graph: GraphCanvasHandle | undefined) {
  const camera = graph?.camera?.();
  const controls = graph?.controls?.();

  if (!camera || !controls) {
    return null;
  }

  return {
    camera,
    controls,
    target: {
      x: Number(controls.target.x ?? 0),
      y: Number(controls.target.y ?? 0),
      z: Number(controls.target.z ?? 0),
    },
  };
}

function getCameraDistance(graph: GraphCanvasHandle | undefined) {
  const state = getCameraState(graph);

  if (!state) {
    return CAMERA_DISTANCE_DEFAULT;
  }

  const dx = Number(state.camera.position.x) - state.target.x;
  const dy = Number(state.camera.position.y) - state.target.y;
  const dz = Number(state.camera.position.z) - state.target.z;

  return clamp(Math.hypot(dx, dy, dz), CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX);
}

function distanceToZoomValue(distance: number) {
  const normalized = (clamp(distance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX) - CAMERA_DISTANCE_MIN) /
    (CAMERA_DISTANCE_MAX - CAMERA_DISTANCE_MIN);

  return Math.round((1 - normalized) * 100);
}

function zoomValueToDistance(value: number) {
  const normalized = clamp(value, 0, 100) / 100;

  return CAMERA_DISTANCE_MAX - normalized * (CAMERA_DISTANCE_MAX - CAMERA_DISTANCE_MIN);
}

function applyCameraDistance(
  graph: GraphCanvasHandle | undefined,
  distance: number,
  transitionMs = 260,
) {
  const state = getCameraState(graph);

  if (!state) {
    return;
  }

  const dx = Number(state.camera.position.x) - state.target.x;
  const dy = Number(state.camera.position.y) - state.target.y;
  const dz = Number(state.camera.position.z) - state.target.z;
  const norm = Math.hypot(dx, dy, dz) || 1;
  const nextDistance = clamp(distance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX);

  graph?.cameraPosition(
    {
      x: state.target.x + (dx / norm) * nextDistance,
      y: state.target.y + (dy / norm) * nextDistance,
      z: state.target.z + (dz / norm) * nextDistance,
    },
    state.target,
    transitionMs,
  );
}

function setAngledCamera(
  graph: GraphCanvasHandle | undefined,
  transitionMs = 720,
  distanceMultiplier = 1.05,
) {
  const state = getCameraState(graph);

  if (!state) {
    return;
  }

  const currentDistance = getCameraDistance(graph);
  const distance = clamp(currentDistance * distanceMultiplier, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX);

  graph?.cameraPosition(
    {
      x: state.target.x + distance * 0.72,
      y: state.target.y + distance * 0.42,
      z: state.target.z + distance * 0.94,
    },
    state.target,
    transitionMs,
  );
}

function rotateCamera(graph: GraphCanvasHandle | undefined, direction: 'left' | 'right') {
  const state = getCameraState(graph);

  if (!state) {
    return;
  }

  const angle = direction === 'left' ? -CAMERA_ROTATION_STEP : CAMERA_ROTATION_STEP;
  const offsetX = Number(state.camera.position.x) - state.target.x;
  const offsetZ = Number(state.camera.position.z) - state.target.z;
  const nextX = offsetX * Math.cos(angle) - offsetZ * Math.sin(angle);
  const nextZ = offsetX * Math.sin(angle) + offsetZ * Math.cos(angle);

  graph?.cameraPosition(
    {
      x: state.target.x + nextX,
      y: Number(state.camera.position.y),
      z: state.target.z + nextZ,
    },
    state.target,
    420,
  );
}

function estimateFocusDistance(selectedNode: GraphRenderNode, relatedNodes: GraphRenderNode[]) {
  const selectedX = Number(selectedNode.x ?? 0);
  const selectedY = Number(selectedNode.y ?? 0);
  const selectedZ = Number(selectedNode.z ?? 0);

  const clusterRadius = relatedNodes.reduce((maxDistance, node) => {
    const dx = Number(node.x ?? 0) - selectedX;
    const dy = Number(node.y ?? 0) - selectedY;
    const dz = Number(node.z ?? 0) - selectedZ;

    return Math.max(maxDistance, Math.hypot(dx, dy, dz));
  }, 0);

  const baseDistance =
    selectedNode.kind === 'project' ? 260 : selectedNode.kind === 'directory' ? 190 : 145;

  return clamp(baseDistance + clusterRadius * 1.35, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX);
}

function centerCameraOnNode(
  graph: GraphCanvasHandle | undefined,
  node: GraphRenderNode,
  distance: number,
  transitionMs = 900,
) {
  const state = getCameraState(graph);

  if (!state || !hasStableNodeCoords(node)) {
    return;
  }

  const target = {
    x: Number(node.x ?? 0),
    y: Number(node.y ?? 0),
    z: Number(node.z ?? 0),
  };
  let dx = Number(state.camera.position.x) - state.target.x;
  let dy = Number(state.camera.position.y) - state.target.y;
  let dz = Number(state.camera.position.z) - state.target.z;
  let norm = Math.hypot(dx, dy, dz);

  if (!Number.isFinite(norm) || norm < 1) {
    dx = 0.72;
    dy = 0.42;
    dz = 0.94;
    norm = Math.hypot(dx, dy, dz);
  }

  const nextDistance = clamp(distance, CAMERA_DISTANCE_MIN, CAMERA_DISTANCE_MAX);

  graph?.cameraPosition(
    {
      x: target.x + (dx / norm) * nextDistance,
      y: target.y + (dy / norm) * nextDistance,
      z: target.z + (dz / norm) * nextDistance,
    },
    target,
    transitionMs,
  );
}

export default function GraphCanvas({
  snapshot,
  selectedNodeId,
  onSelectNode,
  focusLabel,
  connectionAnalysis,
  connectionScopeRelativePath,
  connectionScopeKind,
}: GraphCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const graphRef = useRef<GraphCanvasHandle | undefined>(undefined);
  const isSliderInteractingRef = useRef(false);
  const isOrbitPausedRef = useRef(false);
  const [size, setSize] = useState({ width: 800, height: 600 });
  const [hoveredNode, setHoveredNode] = useState<HoverState | null>(null);
  const [isOrbitPaused, setIsOrbitPaused] = useState(false);
  const [linePhase, setLinePhase] = useState(0);
  const [zoomValue, setZoomValue] = useState(distanceToZoomValue(CAMERA_DISTANCE_DEFAULT));

  useEffect(() => {
    isOrbitPausedRef.current = isOrbitPaused;
  }, [isOrbitPaused]);

  useEffect(() => {
    const element = containerRef.current;

    if (!element) {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];

      if (!entry) {
        return;
      }

      setSize({
        width: Math.max(320, Math.floor(entry.contentRect.width)),
        height: Math.max(320, Math.floor(entry.contentRect.height)),
      });
    });

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, []);

  const graphData = useMemo(() => {
    const normalizePath = (value?: string | null) =>
      String(value ?? '')
        .replace(/\\/g, '/')
        .replace(/^\/+|\/+$/g, '');

    const allNodes = Array.isArray(snapshot?.nodes) ? (snapshot.nodes as GraphRenderNode[]) : [];
    const allLayoutLinks = Array.isArray(snapshot?.edges) ? (snapshot.edges as GraphRenderLink[]) : [];
    const normalizedScopeRelativePath = normalizePath(connectionScopeRelativePath);
    const hasScopedGraph =
      (connectionScopeKind === 'directory' || connectionScopeKind === 'project') &&
      Boolean(normalizedScopeRelativePath);

    const allNodeById = new Map(allNodes.map((node) => [String(node.id ?? ''), node]));
    const nodeIdByRelativePath = new Map<string, string>();
    const parentById = new Map<string, string>();
    const childrenByParent = new Map<string, string[]>();

    allNodes.forEach((node) => {
      const normalizedPath = normalizePath(String(node.relativePath ?? node.path ?? ''));

      if (normalizedPath) {
        nodeIdByRelativePath.set(normalizedPath, String(node.id ?? ''));
      }
    });

    allLayoutLinks.forEach((link) => {
      if (link.kind !== 'contains') {
        return;
      }

      const sourceId = getLinkEndpointId(link.source);
      const targetId = getLinkEndpointId(link.target);

      if (!sourceId || !targetId) {
        return;
      }

      if (!parentById.has(targetId)) {
        parentById.set(targetId, sourceId);
      }

      const siblings = childrenByParent.get(sourceId) ?? [];
      siblings.push(targetId);
      childrenByParent.set(sourceId, siblings);
    });

    for (const [parentId, childIds] of childrenByParent.entries()) {
      childIds.sort((leftId, rightId) => {
        const leftNode = allNodeById.get(leftId);
        const rightNode = allNodeById.get(rightId);
        const leftKind = String(leftNode?.kind ?? '');
        const rightKind = String(rightNode?.kind ?? '');
        const leftPath = String(leftNode?.relativePath ?? leftNode?.path ?? leftId);
        const rightPath = String(rightNode?.relativePath ?? rightNode?.path ?? rightId);

        if (leftKind !== rightKind) {
          return leftKind.localeCompare(rightKind);
        }

        return leftPath.localeCompare(rightPath);
      });

      childrenByParent.set(parentId, childIds);
    }

    const resolvedScopeNodeId = hasScopedGraph
      ? (nodeIdByRelativePath.get(normalizedScopeRelativePath) ?? null)
      : null;

    const visibleNodeIds = new Set<string>();

    if (hasScopedGraph && resolvedScopeNodeId) {
      const queue = [resolvedScopeNodeId];

      while (queue.length > 0) {
        const currentId = queue.shift();

        if (!currentId || visibleNodeIds.has(currentId)) {
          continue;
        }

        visibleNodeIds.add(currentId);

        for (const childId of childrenByParent.get(currentId) ?? []) {
          queue.push(childId);
        }
      }
    } else if (hasScopedGraph) {
      allNodes.forEach((node) => {
        const nodeId = String(node.id ?? '');
        const normalizedPath = normalizePath(String(node.relativePath ?? node.path ?? ''));

        if (
          nodeId &&
          normalizedPath &&
          (normalizedPath === normalizedScopeRelativePath ||
            normalizedPath.startsWith(`${normalizedScopeRelativePath}/`))
        ) {
          visibleNodeIds.add(nodeId);
        }
      });
    } else {
      allNodes.forEach((node) => {
        const nodeId = String(node.id ?? '');

        if (nodeId) {
          visibleNodeIds.add(nodeId);
        }
      });
    }

    const sourceNodes = allNodes.filter((node) => visibleNodeIds.has(String(node.id ?? '')));
    const layoutLinks = allLayoutLinks.filter((link) => {
      const sourceId = getLinkEndpointId(link.source);
      const targetId = getLinkEndpointId(link.target);

      return Boolean(sourceId && targetId && visibleNodeIds.has(sourceId) && visibleNodeIds.has(targetId));
    });

    const systemKeys = Array.from(new Set(sourceNodes.map((node) => getProjectClusterKey(node))));
    const systemCenters = new Map(
      systemKeys.map((clusterKey, index) => [clusterKey, getProjectSystemCenter(index, systemKeys.length)]),
    );
    const nodeById = new Map(sourceNodes.map((node) => [String(node.id ?? ''), node]));

    const rootedClusterNodes = new Map<string, string[]>();

    sourceNodes.forEach((node) => {
      const nodeId = String(node.id ?? '');

      if (!nodeId || node.kind === 'project') {
        return;
      }

      const rawParentId = parentById.get(nodeId);
      const visibleParentId = rawParentId && visibleNodeIds.has(rawParentId) ? rawParentId : null;

      if (visibleParentId) {
        return;
      }

      const clusterKey = getProjectClusterKey(node);
      const rootedNodes = rootedClusterNodes.get(clusterKey) ?? [];
      rootedNodes.push(nodeId);
      rootedClusterNodes.set(clusterKey, rootedNodes);
    });

    for (const [clusterKey, nodeIds] of rootedClusterNodes.entries()) {
      nodeIds.sort((leftId, rightId) => {
        const leftNode = nodeById.get(leftId);
        const rightNode = nodeById.get(rightId);
        const leftPath = String(leftNode?.relativePath ?? leftNode?.path ?? leftId);
        const rightPath = String(rightNode?.relativePath ?? rightNode?.path ?? rightId);

        return leftPath.localeCompare(rightPath);
      });

      rootedClusterNodes.set(clusterKey, nodeIds);
    }

    const seededPositionCache = new Map<string, { x: number; y: number; z: number }>();

    const resolveNodePosition = (node: GraphRenderNode): { x: number; y: number; z: number } => {
      const nodeId = String(node.id ?? '');

      if (seededPositionCache.has(nodeId)) {
        return seededPositionCache.get(nodeId)!;
      }

      const clusterKey = getProjectClusterKey(node);
      const systemCenter = systemCenters.get(clusterKey) ?? { x: 0, y: 0, z: 0 };

      if (node.kind === 'project') {
        seededPositionCache.set(nodeId, systemCenter);
        return systemCenter;
      }

      const rawParentId = parentById.get(nodeId);
      const visibleParentId = rawParentId && visibleNodeIds.has(rawParentId) ? rawParentId : undefined;
      const parentNode = visibleParentId ? nodeById.get(visibleParentId) : undefined;
      const anchor = parentNode ? resolveNodePosition(parentNode) : systemCenter;
      const orbitIds = visibleParentId
        ? (childrenByParent.get(visibleParentId) ?? []).filter((childId) => visibleNodeIds.has(childId))
        : (rootedClusterNodes.get(clusterKey) ?? [nodeId]);
      const normalizedOrbitIds = orbitIds.length > 0 ? orbitIds : [nodeId];
      const orbitIndex = Math.max(normalizedOrbitIds.indexOf(nodeId), 0);
      const orbitTotal = Math.max(normalizedOrbitIds.length, 1);
      const seeded = getOrbitalNodeLayout(node, anchor, systemCenter, orbitIndex, orbitTotal, parentNode).position;

      seededPositionCache.set(nodeId, seeded);
      return seeded;
    };

    const nodes = sourceNodes.map((node) => {
      const seeded = resolveNodePosition(node);
      const nodeId = String(node.id ?? '');
      const clusterKey = getProjectClusterKey(node);
      const systemCenter = systemCenters.get(clusterKey) ?? { x: 0, y: 0, z: 0 };
      const rawParentId = parentById.get(nodeId);
      const visibleParentId = rawParentId && visibleNodeIds.has(rawParentId) ? rawParentId : undefined;
      const parentNode = visibleParentId ? nodeById.get(visibleParentId) : undefined;
      const anchor = parentNode ? resolveNodePosition(parentNode) : systemCenter;
      const orbitIds = visibleParentId
        ? (childrenByParent.get(visibleParentId) ?? []).filter((childId) => visibleNodeIds.has(childId))
        : (rootedClusterNodes.get(clusterKey) ?? [nodeId]);
      const normalizedOrbitIds = orbitIds.length > 0 ? orbitIds : [nodeId];
      const orbitIndex = Math.max(normalizedOrbitIds.indexOf(nodeId), 0);
      const orbitTotal = Math.max(normalizedOrbitIds.length, 1);
      const orbitLayout =
        node.kind === 'project'
          ? null
          : getOrbitalNodeLayout(node, anchor, systemCenter, orbitIndex, orbitTotal, parentNode);

      return {
        ...node,
        x: seeded.x,
        y: seeded.y,
        z: seeded.z,
        fx: seeded.x,
        fy: seeded.y,
        fz: seeded.z,
        __basePosition: seeded,
        __orbitState: orbitLayout?.orbitState,
      };
    });

    const shouldShowConnections =
      hasScopedGraph &&
      Array.isArray(connectionAnalysis?.cards) &&
      Array.isArray(connectionAnalysis?.edges);

    const visibleLinks: GraphRenderLink[] = [];

    if (shouldShowConnections && connectionAnalysis) {
      const cardsById = new Map(connectionAnalysis.cards.map((card) => [card.id, card]));

      for (const edge of connectionAnalysis.edges) {
        const sourceCard = cardsById.get(edge.sourceCardId);
        const targetCard = cardsById.get(edge.targetCardId);

        if (!sourceCard || !targetCard) {
          continue;
        }

        const sourceId = nodeIdByRelativePath.get(normalizePath(String(sourceCard.relativePath ?? '')));
        const targetId = nodeIdByRelativePath.get(normalizePath(String(targetCard.relativePath ?? '')));

        if (
          !sourceId ||
          !targetId ||
          sourceId === targetId ||
          !visibleNodeIds.has(sourceId) ||
          !visibleNodeIds.has(targetId)
        ) {
          continue;
        }

        visibleLinks.push({
          id: `canvas:${edge.id}`,
          source: sourceId,
          target: targetId,
          kind:
            edge.kind === 'impact'
              ? 'related'
              : edge.kind === 'imports'
                ? 'imports'
                : 'semantic',
          weight: edge.strength,
          label: edge.label,
          color:
            edge.kind === 'impact'
              ? 'rgba(244, 114, 182, 0.9)'
              : edge.kind === 'imports'
                ? 'rgba(56, 189, 248, 0.92)'
                : 'rgba(45, 212, 191, 0.88)',
        });
      }
    }

    const renderLinks = [...layoutLinks, ...visibleLinks];

    return { nodes, layoutLinks, visibleLinks, renderLinks, resolvedScopeNodeId };
  }, [connectionAnalysis, connectionScopeKind, connectionScopeRelativePath, snapshot]);

  const effectiveSelectedNodeId = selectedNodeId ?? graphData.resolvedScopeNodeId ?? null;

  useEffect(() => {
    const graph = graphRef.current;

    if (!graph || graphData.nodes.length === 0) {
      return;
    }

    const linkForce = graph.d3Force?.('link') as GraphLinkForceLike | undefined;
    const chargeForce = graph.d3Force?.('charge') as GraphChargeForceLike | undefined;

    if (!linkForce || !chargeForce) {
      return;
    }

    linkForce.distance?.((link) => {
      switch (link.kind) {
        case 'contains':
          return 30;
        case 'imports':
        case 'references':
          return 72;
        case 'semantic':
        case 'depends_on':
          return 110;
        case 'changes':
          return 48;
        case 'related':
          return 82;
        default:
          return 60;
      }
    });

    linkForce.strength?.((link) => {
      switch (link.kind) {
        case 'contains':
          return 0.035;
        case 'imports':
        case 'references':
          return 0.015;
        case 'semantic':
        case 'depends_on':
        case 'related':
          return 0.01;
        case 'changes':
          return 0.015;
        default:
          return 0.01;
      }
    });

    linkForce.iterations?.(1);

    chargeForce.strength?.(() => -1);
    chargeForce.distanceMax?.(120);
  }, [graphData]);

  useEffect(() => {
    const graph = graphRef.current;

    if (!graph || graphData.nodes.length === 0) {
      return;
    }

    const nodeById = new Map(graphData.nodes.map((node) => [String(node.id ?? ''), node]));
    let frameId = 0;
    let lastLineTick = 0;
    let pausedAt: number | null = null;
    let pausedDuration = 0;
    const frameDuration = 1000 / LINE_ANIMATION_FPS;
    const startedAt = performance.now();

    const resolveAnimatedPosition = (
      node: GraphRenderNode,
      elapsedSeconds: number,
      cache: Map<string, OrbitVector>,
    ): OrbitVector => {
      const nodeId = String(node.id ?? '');

      if (cache.has(nodeId)) {
        return cache.get(nodeId)!;
      }

      const orbitState = node.__orbitState as NodeOrbitState | undefined;
      const basePosition = (node.__basePosition as OrbitVector | undefined) ?? {
        x: Number(node.x ?? 0),
        y: Number(node.y ?? 0),
        z: Number(node.z ?? 0),
      };

      if (!orbitState) {
        cache.set(nodeId, basePosition);
        return basePosition;
      }

      const parentPosition = orbitState.parentId
        ? resolveAnimatedPosition(nodeById.get(orbitState.parentId) ?? node, elapsedSeconds, cache)
        : orbitState.systemCenter;
      const animatedPosition = getOrbitPositionAtTime(orbitState, parentPosition, elapsedSeconds);

      cache.set(nodeId, animatedPosition);
      return animatedPosition;
    };

    const animate = (timestamp: number) => {
      if (isOrbitPausedRef.current) {
        if (pausedAt === null) {
          pausedAt = timestamp;
        }

        frameId = window.requestAnimationFrame(animate);
        return;
      }

      if (pausedAt !== null) {
        pausedDuration += timestamp - pausedAt;
        pausedAt = null;
      }

      const elapsedSeconds = (timestamp - startedAt - pausedDuration) / 1000;
      const positionCache = new Map<string, OrbitVector>();

      graphData.nodes.forEach((node) => {
        const animatedPosition = resolveAnimatedPosition(node, elapsedSeconds, positionCache);

        node.x = animatedPosition.x;
        node.y = animatedPosition.y;
        node.z = animatedPosition.z;
        node.fx = animatedPosition.x;
        node.fy = animatedPosition.y;
        node.fz = animatedPosition.z;
      });

      if (timestamp - lastLineTick >= frameDuration) {
        setLinePhase((current) => {
          const speedFactor = clamp(LINE_MOTION_SPEED * 180, 0.18, 2.4);
          return (current + 0.18 * speedFactor) % (Math.PI * 2);
        });

        lastLineTick = timestamp;
      }

      graph.d3ReheatSimulation?.();
      frameId = window.requestAnimationFrame(animate);
    };

    frameId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [graphData.nodes, graphData.visibleLinks.length]);

  const relatedNodeIdsById = useMemo(() => {
    const relatedMap = new Map<string, Set<string>>();

    graphData.nodes.forEach((node) => {
      const nodeId = String(node.id ?? '');

      if (nodeId) {
        relatedMap.set(nodeId, new Set([nodeId]));
      }
    });

    graphData.renderLinks.forEach((link) => {
      const sourceId = getLinkEndpointId(link.source);
      const targetId = getLinkEndpointId(link.target);

      if (!sourceId || !targetId) {
        return;
      }

      if (!relatedMap.has(sourceId)) {
        relatedMap.set(sourceId, new Set([sourceId]));
      }

      if (!relatedMap.has(targetId)) {
        relatedMap.set(targetId, new Set([targetId]));
      }

      relatedMap.get(sourceId)?.add(targetId);
      relatedMap.get(targetId)?.add(sourceId);
    });

    return relatedMap;
  }, [graphData]);

  useEffect(() => {
    const graph = graphRef.current;

    if (!graph || graphData.nodes.length === 0) {
      return;
    }

    const nodes = graphData.nodes;
    const nodeById = new Map(nodes.map((node) => [String(node.id ?? ''), node]));
    const selectedNode = effectiveSelectedNodeId
      ? (nodes.find((node) => String(node.id ?? '') === effectiveSelectedNodeId) ?? null)
      : null;

    const timers: number[] = [];

    if (!selectedNode || !hasStableNodeCoords(selectedNode)) {
      const fitTimerA = window.setTimeout(() => {
        if (graph.zoomToFit) {
          graph.zoomToFit(650, 24);
        }
      }, 180);
      timers.push(fitTimerA);

      const fitTimerB = window.setTimeout(() => {
        if (graph.zoomToFit) {
          graph.zoomToFit(750, 18);
        }
      }, 900);
      timers.push(fitTimerB);

      const cameraTimer = window.setTimeout(() => {
        setAngledCamera(graph, 820, 1.08);
      }, 1320);
      timers.push(cameraTimer);

      const zoomSyncTimer = window.setTimeout(() => {
        setZoomValue(distanceToZoomValue(getCameraDistance(graph)));
      }, 1560);
      timers.push(zoomSyncTimer);

      return () => {
        timers.forEach((timer) => window.clearTimeout(timer));
      };
    }

    const selectedId = String(selectedNode.id ?? '');
    const relatedIds = new Set(relatedNodeIdsById.get(selectedId) ?? [selectedId]);
    const focusNodes: GraphRenderNode[] = [];

    relatedIds.forEach((nodeId) => {
      const relatedNode = nodeById.get(nodeId);

      if (relatedNode && hasStableNodeCoords(relatedNode)) {
        focusNodes.push(relatedNode);
      }
    });

    if (focusNodes.length === 0) {
      focusNodes.push(selectedNode);
    }

    const focusDistance = estimateFocusDistance(selectedNode, focusNodes);
    const focusPadding =
      selectedNode.kind === 'project' ? 42 : selectedNode.kind === 'directory' ? 34 : 28;
    const focusFilter = (node: object) => relatedIds.has(String((node as GraphRenderNode).id ?? ''));

    const focusZoomTimer = window.setTimeout(() => {
      if (graph.zoomToFit) {
        graph.zoomToFit(720, focusPadding, focusFilter);
      }
    }, 120);
    timers.push(focusZoomTimer);

    const focusCenterTimer = window.setTimeout(() => {
      centerCameraOnNode(graph, selectedNode, focusDistance, 980);
    }, 900);
    timers.push(focusCenterTimer);

    const focusZoomSyncTimer = window.setTimeout(() => {
      setZoomValue(distanceToZoomValue(getCameraDistance(graph)));
    }, 1180);
    timers.push(focusZoomSyncTimer);

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [effectiveSelectedNodeId, graphData, relatedNodeIdsById, focusLabel, size.width, size.height]);

  useEffect(() => {
    const graph = graphRef.current;
    const controls = graph?.controls?.();

    if (!controls?.addEventListener) {
      return;
    }

    const syncZoom = () => {
      if (isSliderInteractingRef.current) {
        return;
      }

      setZoomValue(distanceToZoomValue(getCameraDistance(graph)));
    };

    syncZoom();
    controls.addEventListener('change', syncZoom);

    return () => {
      controls.removeEventListener?.('change', syncZoom);
    };
  }, [graphData.nodes.length]);

  const isEmpty = graphData.nodes.length === 0;

  const handleNodeColor = (node: GraphRenderNode) => getNodeColor(node, effectiveSelectedNodeId);
  const handleNodeValue = (node: GraphRenderNode) => getNodeValue(node, effectiveSelectedNodeId);
  const handleLinkColor = (link: GraphRenderLink) => {
    const baseColor =
      typeof link.color === 'string' && link.color ? link.color : getLinkBaseColor(link);
    const motionFactor = getAnimatedLinkFactor(link, linePhase);
    const baseAlpha = link.kind === 'contains' ? 0.22 : 0.18;
    const animatedAlpha = baseAlpha + motionFactor * 0.68;

    return withAlpha(baseColor, animatedAlpha);
  };
  const handleLinkWidth = (link: GraphRenderLink) => {
    const baseWidth = getLinkWidth(link);
    const motionFactor = getAnimatedLinkFactor(link, linePhase);

    return link.kind === 'contains' ? baseWidth : baseWidth * (0.86 + motionFactor * 0.34);
  };
  const handleNodeClick = (node: GraphRenderNode) => onSelectNode(node.id ? String(node.id) : null);
  const handleNodeHover = (node: GraphRenderNode | null, _previousNode: GraphRenderNode | null) => {
    if (!node) {
      setHoveredNode(null);
      setIsOrbitPaused(false);
      return;
    }

    setIsOrbitPaused(node.kind === 'file');

    const coords = graphRef.current?.graph2ScreenCoords(
      Number(node.x ?? 0),
      Number(node.y ?? 0),
      Number(node.z ?? 0),
    );

    if (!coords) {
      setHoveredNode(null);
      return;
    }

    setHoveredNode({
      x: Number(coords.x ?? 0),
      y: Number(coords.y ?? 0),
      label: getNodeHoverLabel(node),
      secondary: getNodeHoverSecondary(node),
    });
  };

  const handleZoomInput = (nextValue: number) => {
    const clampedValue = clamp(nextValue, 0, 100);

    setZoomValue(clampedValue);
    applyCameraDistance(graphRef.current, zoomValueToDistance(clampedValue), 0);
  };

  const handleZoomInteractionStart = () => {
    isSliderInteractingRef.current = true;
  };

  const handleZoomInteractionEnd = () => {
    isSliderInteractingRef.current = false;
    setZoomValue(distanceToZoomValue(getCameraDistance(graphRef.current)));
  };

  const handleZoomStep = (direction: 'in' | 'out') => {
    const delta = direction === 'in' ? 8 : -8;
    const nextValue = clamp(zoomValue + delta, 0, 100);

    handleZoomInput(nextValue);
  };

  const handleFitGraph = () => {
    graphRef.current?.zoomToFit?.(650, 18);

    window.setTimeout(() => {
      setAngledCamera(graphRef.current, 720, 1.06);
      window.setTimeout(() => {
        setZoomValue(distanceToZoomValue(getCameraDistance(graphRef.current)));
      }, 220);
    }, 120);
  };

  return (
    <div
      className="graph-canvas"
      ref={containerRef}
      onMouseLeave={() => {
        setHoveredNode(null);
        setIsOrbitPaused(false);
      }}
    >
      {!isEmpty && focusLabel ? (
        <div className="graph-overlay">
          <span className="graph-overlay__eyebrow">Focused graph</span>
          <strong className="graph-overlay__title">{focusLabel}</strong>
        </div>
      ) : null}

      {!isEmpty ? (
        <div className="graph-controls">
          <div className="graph-controls__row graph-controls__row--zoom">
            <button
              className="graph-control-button"
              onClick={() => handleZoomStep('in')}
              type="button"
              aria-label="Zoom in"
              title="Zoom in"
            >
              <ZoomIn size={14} />
            </button>

            <label className="graph-zoom-slider graph-zoom-slider--vertical">
              <span>Zoom</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={zoomValue}
                onInput={(event) => handleZoomInput(Number((event.target as HTMLInputElement).value))}
                onChange={(event) => handleZoomInput(Number(event.target.value))}
                onMouseDown={handleZoomInteractionStart}
                onMouseUp={handleZoomInteractionEnd}
                onTouchStart={handleZoomInteractionStart}
                onTouchEnd={handleZoomInteractionEnd}
                onPointerDown={handleZoomInteractionStart}
                onPointerUp={handleZoomInteractionEnd}
              />
            </label>

            <button
              className="graph-control-button"
              onClick={() => handleZoomStep('out')}
              type="button"
              aria-label="Zoom out"
              title="Zoom out"
            >
              <ZoomOut size={14} />
            </button>
          </div>

          <div className="graph-controls__row">
            <button
              className="graph-control-button"
              onClick={() => rotateCamera(graphRef.current, 'left')}
              type="button"
              aria-label="Rotate left"
              title="Rotate left"
            >
              <RotateCcw size={14} />
            </button>

            <button
              className="graph-control-button"
              onClick={handleFitGraph}
              type="button"
              aria-label="Fit graph"
              title="Fit graph"
            >
              <LocateFixed size={14} />
            </button>

            <button
              className="graph-control-button"
              onClick={() => rotateCamera(graphRef.current, 'right')}
              type="button"
              aria-label="Rotate right"
              title="Rotate right"
            >
              <RotateCw size={14} />
            </button>
          </div>
        </div>
      ) : null}

      {!isEmpty ? (
        <div className="graph-legend">
          <span className="graph-legend__title">File type colors</span>
          <div className="graph-legend__items">
            {FILE_TYPE_LEGEND.map((item) => (
              <span className="graph-legend__item" key={item.extension}>
                <span
                  className="graph-legend__dot"
                  style={{ backgroundColor: getExtensionColor(item.extension) }}
                />
                <span>{item.label}</span>
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {hoveredNode ? (
        <div
          className="graph-tooltip"
          style={{
            left: Math.min(Math.max(hoveredNode.x + 18, 16), Math.max(size.width - 260, 16)),
            top: Math.min(Math.max(hoveredNode.y + 18, 16), Math.max(size.height - 96, 16)),
          }}
        >
          <strong>{hoveredNode.label}</strong>
          <span>{hoveredNode.secondary}</span>
        </div>
      ) : null}

      {isEmpty ? (
        <div className="empty-state">
          <strong>Waiting for workspace graph</strong>
          <span className="muted">Run the backend scanner to populate nodes and edges.</span>
        </div>
      ) : (
        <ForceGraph3D
          ref={graphRef as never}
          width={size.width}
          height={size.height}
          graphData={{ nodes: graphData.nodes, links: graphData.renderLinks }}
          backgroundColor="rgba(0,0,0,0)"
          nodeLabel={getNodeLabel}
          nodeColor={handleNodeColor}
          nodeVal={handleNodeValue}
          linkColor={handleLinkColor}
          linkWidth={handleLinkWidth}
          linkOpacity={1}
          linkDirectionalParticles={0}
          onNodeClick={handleNodeClick}
          onNodeHover={handleNodeHover}
          onBackgroundClick={() => onSelectNode(null)}
          cooldownTicks={140}
          enableNodeDrag={false}
          showNavInfo={false}
        />
      )}
    </div>
  );
}
