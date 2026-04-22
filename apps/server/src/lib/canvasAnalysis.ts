import * as path from "node:path";

import type {
  CanvasCardKind,
  CanvasEdgeKind,
  CanvasScope,
  CanvasViewAnalysis,
  CanvasViewCard,
  CanvasViewEdge,
  CanvasViewSummary,
  GraphNode,
  GraphSnapshot,
} from "@wgs/shared";

import { safeReadText } from "./utils.js";

type FileAnalysis = {
  fileNodeId: string;
  projectId?: string;
  title: string;
  relativePath: string;
  extension?: string;
  kind: CanvasCardKind;
  summary: string;
  highlights: string[];
  symbols: string[];
  semanticTokens: string[];
  imports: string[];
  impacts: string[];
  color: string;
  isEntry: boolean;
  hotScore: number;
  width: number;
  height: number;
};

const LANE_ORDER: CanvasCardKind[] = [
  "entry",
  "ui",
  "module",
  "data",
  "config",
  "docs",
  "test",
  "asset",
];

const KIND_COLORS: Record<CanvasCardKind, string> = {
  entry: "#f59e0b",
  ui: "#8b5cf6",
  module: "#38bdf8",
  data: "#14b8a6",
  config: "#64748b",
  docs: "#f97316",
  test: "#ef4444",
  asset: "#22c55e",
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "this",
  "that",
  "these",
  "those",
  "true",
  "false",
  "null",
  "undefined",
  "const",
  "let",
  "var",
  "function",
  "return",
  "class",
  "type",
  "interface",
  "export",
  "default",
  "import",
  "await",
  "async",
  "public",
  "private",
  "protected",
  "value",
  "data",
  "item",
  "items",
  "props",
  "state",
  "node",
  "edge",
  "file",
  "path",
  "string",
  "number",
  "boolean",
  "void",
  "object",
  "array",
  "json",
  "react",
  "component",
  "module",
  "utils",
  "helper",
  "helpers",
  "index",
]);

function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}

function normalizeRelativePath(value: string): string {
  const normalized = toPosixPath(value.trim())
    .replace(/^\.\/+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+/g, "/");
  return normalized === "" ? "." : normalized.replace(/\/$/, "") || ".";
}

function normalizeScopeLabel(label?: string, relativePath?: string): string {
  if (label?.trim()) {
    return label.trim();
  }

  if (!relativePath || relativePath === ".") {
    return "Workspace";
  }

  const parts = normalizeRelativePath(relativePath).split("/");
  return parts[parts.length - 1] || "Scope";
}

function sanitizeFileNamePart(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "scope"
  );
}

function truncate(value: string, maxLength = 160): string {
  const compact = value.replace(/\s+/g, " ").trim();
  if (compact.length <= maxLength) {
    return compact;
  }

  return `${compact.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

function uniqueStrings(values: string[], limit?: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }

    seen.add(trimmed);
    result.push(trimmed);

    if (limit && result.length >= limit) {
      break;
    }
  }

  return result;
}

function normalizeSymbolName(value: string): string {
  return value.replace(/\s+as\s+.+$/i, "").replace(/[{}]/g, "").trim();
}

function splitIdentifierTokens(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-./]/g, " ")
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
}

function collectTextTokens(text: string, limit = 24): string[] {
  const frequencies = new Map<string, number>();

  for (const match of text.matchAll(/\b[A-Za-z][A-Za-z0-9_]{2,}\b/g)) {
    const token = match[0].toLowerCase();
    if (STOP_WORDS.has(token)) {
      continue;
    }

    frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
  }

  return Array.from(frequencies.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([token]) => token);
}

function extractSymbols(text: string, fallbackTitle: string): string[] {
  const symbols: string[] = [];

  for (const match of text.matchAll(
    /export\s+(?:async\s+)?(?:function|class|interface|type|const|let|var|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/g,
  )) {
    symbols.push(match[1]);
  }

  for (const match of text.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const entry of match[1].split(",")) {
      const cleaned = normalizeSymbolName(entry);
      if (cleaned) {
        symbols.push(cleaned);
      }
    }
  }

  for (const match of text.matchAll(
    /(?:function|class|interface|type|const|let|var|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/g,
  )) {
    symbols.push(match[1]);
    if (symbols.length > 32) {
      break;
    }
  }

  if (symbols.length === 0 && /^[A-Z]/.test(fallbackTitle)) {
    symbols.push(fallbackTitle);
  }

  return uniqueStrings(symbols.map(normalizeSymbolName).filter(Boolean), 10);
}

function extractInterestingLines(text: string): string[] {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const interesting = lines.filter((line) =>
    /^(export\s+default|export\s+(async\s+)?(function|class|const|type|interface|enum)|async\s+function|function\s+|class\s+|const\s+[A-Za-z_][A-Za-z0-9_]*\s*=|router\.|app\.(get|post|put|patch|delete)|describe\(|it\(|test\(|#\s+)/.test(
      line,
    ),
  );

  return uniqueStrings(interesting.map((line) => truncate(line.replace(/[;{]+$/, ""), 96)), 4);
}

function classifyCardKind(
  relativePath: string,
  extension: string | undefined,
  text: string,
  title: string,
): CanvasCardKind {
  const normalizedPath = relativePath.toLowerCase();
  const normalizedTitle = title.toLowerCase();
  const normalizedExt = (extension ?? "").toLowerCase();

  if (/\.(png|jpg|jpeg|gif|svg|webp|ico|mp4|mp3|woff2?|ttf|otf)$/i.test(relativePath)) {
    return "asset";
  }

  if (
    /(^|\/)(readme|changelog|notes|docs?)(\.|\/|$)/i.test(normalizedPath) ||
    [".md", ".mdx", ".txt"].includes(normalizedExt)
  ) {
    return "docs";
  }

  if (
    /(^|\/)(test|tests|__tests__|spec|specs|fixtures)(\/|$)/i.test(normalizedPath) ||
    /\.(test|spec)\./i.test(relativePath)
  ) {
    return "test";
  }

  if (
    /(tsconfig|vite\.config|vitest\.config|jest\.config|eslint|prettier|babel|postcss|tailwind|package\.json|dockerfile|compose|env|config|settings)/i.test(
      normalizedPath,
    ) ||
    /(export\s+default\s+defineConfig|module\.exports|process\.env|import\.meta\.env)/.test(text)
  ) {
    return "config";
  }

  if (
    /(schema|model|types|constants|seed|fixture|mock|store|state|query|repository|api|service|client|data)/i.test(
      normalizedPath,
    ) ||
    /\b(zod|schema|interface|type|enum|json)\b/i.test(text)
  ) {
    return "data";
  }

  if (
    /(component|components|page|pages|layout|layouts|screen|screens|view|views|modal|dialog|form|button|card|panel|canvas|header|footer|nav)/i.test(
      normalizedPath,
    ) ||
    /\buseState\b|\buseEffect\b|from\s+["']react["']|jsx|tsx|return\s*\(\s*</.test(text)
  ) {
    return "ui";
  }

  if (
    /(main|app|server|index|entry|bootstrap|start|routes?|router)/i.test(normalizedTitle) ||
    /\b(createRoot|ReactDOM|express\(|app\.listen|router\s*=|new\s+WebSocketServer|createBrowserRouter)\b/.test(text)
  ) {
    return "entry";
  }

  return "module";
}

function inferEntry(relativePath: string, text: string, kind: CanvasCardKind): boolean {
  if (kind === "entry") {
    return true;
  }

  return (
    /(main|app|server|index|bootstrap|routes?|router)/i.test(path.basename(relativePath)) ||
    /\b(createRoot|app\.listen|express\(|createBrowserRouter)\b/.test(text)
  );
}

function buildSummaryText(args: {
  kind: CanvasCardKind;
  relativePath: string;
  text: string;
  title: string;
  symbols: string[];
  importCount: number;
  impactCount: number;
}): string {
  const { kind, relativePath, text, title, symbols, importCount, impactCount } = args;

  if (kind === "docs") {
    const heading = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.startsWith("#"));
    if (heading) {
      return truncate(`${heading.replace(/^#+\s*/, "")}. Reference documentation for ${title}.`, 150);
    }
  }

  const interestingLine = extractInterestingLines(text)[0];
  if (interestingLine) {
    return truncate(interestingLine.replace(/^#\s*/, ""), 150);
  }

  const subject = symbols[0] ? `${title} (${symbols[0]})` : title;
  const kindLabel =
    kind === "ui"
      ? "UI layer"
      : kind === "data"
        ? "data/model layer"
        : kind === "config"
          ? "configuration"
          : kind === "test"
            ? "test coverage"
            : kind === "docs"
              ? "documentation"
              : kind === "asset"
                ? "asset"
                : kind === "entry"
                  ? "entry module"
                  : "module";

  return truncate(
    `${subject} is a ${kindLabel} file in ${
      path.dirname(relativePath) === "." ? "the current scope" : path.dirname(relativePath)
    } with ${importCount} imports and ${impactCount} reverse dependents.`,
    150,
  );
}

function buildHighlights(args: {
  kind: CanvasCardKind;
  text: string;
  symbols: string[];
  importCount: number;
  impactCount: number;
  relativePath: string;
}): string[] {
  const { kind, text, symbols, importCount, impactCount, relativePath } = args;
  const highlights: string[] = [];

  if (symbols.length) {
    highlights.push(`Symbols: ${symbols.slice(0, 4).join(", ")}`);
  }

  if (importCount > 0) {
    highlights.push(`${importCount} import${importCount === 1 ? "" : "s"} into this file`);
  }

  if (impactCount > 0) {
    highlights.push(`${impactCount} dependent file${impactCount === 1 ? "" : "s"} would be impacted by edits`);
  }

  if (kind === "ui" && /\buseState\b|\buseEffect\b|return\s*\(\s*</.test(text)) {
    highlights.push("Contains active UI rendering logic");
  }

  if (kind === "entry") {
    highlights.push("Likely execution or routing entry point");
  }

  if (kind === "config") {
    highlights.push("Controls tooling or runtime configuration");
  }

  if (kind === "test") {
    highlights.push("Validation or regression coverage");
  }

  if (/\binterface\b|\btype\b|\benum\b/.test(text)) {
    highlights.push("Declares shared types/contracts");
  }

  highlights.push(...extractInterestingLines(text));

  if (relativePath.toLowerCase().includes("/api/") || /\bapp\.(get|post|put|patch|delete)|router\./.test(text)) {
    highlights.push("Touches API or route surface");
  }

  return uniqueStrings(highlights, 5);
}

function calculateCardHeight(card: Pick<FileAnalysis, "highlights" | "symbols" | "imports" | "impacts">): number {
  const lines =
    3 +
    Math.min(card.highlights.length, 5) +
    Math.min(card.symbols.length, 5) +
    Math.min(card.imports.length, 4) +
    Math.min(card.impacts.length, 4);

  return Math.max(200, Math.min(360, 144 + lines * 18));
}

function semanticStrength(sourceTokens: string[], targetTokens: string[]): number {
  if (sourceTokens.length === 0 || targetTokens.length === 0) {
    return 0;
  }

  const targetSet = new Set(targetTokens);
  const overlap = sourceTokens.filter((token) => targetSet.has(token));

  if (overlap.length >= 3) {
    return Math.min(1, 0.45 + overlap.length * 0.12);
  }

  if (overlap.length === 2) {
    return 0.5;
  }

  if (overlap.length === 1 && overlap[0].length >= 7) {
    return 0.35;
  }

  return 0;
}

function edgeLabel(kind: CanvasEdgeKind, sourcePath: string, targetPath: string): string {
  if (kind === "imports") {
    return `${path.basename(sourcePath)} imports ${path.basename(targetPath)}`;
  }

  if (kind === "impact") {
    return `Changes in ${path.basename(sourcePath)} impact ${path.basename(targetPath)}`;
  }

  return `${path.basename(sourcePath)} shares concepts with ${path.basename(targetPath)}`;
}

function compareCards(a: CanvasViewCard, b: CanvasViewCard): number {
  if (a.isEntry !== b.isEntry) {
    return a.isEntry ? -1 : 1;
  }

  if (a.isHot !== b.isHot) {
    return a.isHot ? -1 : 1;
  }

  return a.relativePath.localeCompare(b.relativePath);
}

function layoutCards(cards: CanvasViewCard[]): CanvasViewCard[] {
  const laneWidth = 380;
  const leftPadding = 48;
  const topPadding = 48;
  const verticalGap = 28;
  const grouped = new Map<CanvasCardKind, CanvasViewCard[]>();

  for (const kind of LANE_ORDER) {
    grouped.set(kind, []);
  }

  for (const card of cards) {
    grouped.get(card.kind)?.push(card);
  }

  for (const laneCards of grouped.values()) {
    laneCards.sort(compareCards);
  }

  const positioned: CanvasViewCard[] = [];

  LANE_ORDER.forEach((kind, laneIndex) => {
    let cursorY = topPadding;
    const laneCards = grouped.get(kind) ?? [];

    for (const card of laneCards) {
      positioned.push({
        ...card,
        x: leftPadding + laneIndex * laneWidth,
        y: cursorY,
      });
      cursorY += card.height + verticalGap;
    }
  });

  return positioned.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

function buildEmptyAnalysis(scope: CanvasScope): CanvasViewAnalysis {
  const analysis: CanvasViewAnalysis = {
    generatedAt: Date.now(),
    scope,
    summary: {
      fileCount: 0,
      edgeCount: 0,
      relatedFileCount: 0,
      suggestedEntryFiles: [],
      focusAreas: [],
    },
    cards: [],
    edges: [],
    exportMarkdown: "",
    exportFileName: `agent-context-${sanitizeFileNamePart(scope.relativePath)}.md`,
  };

  analysis.exportMarkdown = buildCanvasViewMarkdown(analysis);
  return analysis;
}

function isNodeInScope(node: GraphNode, scopeRelativePath: string, nodeKind?: string): boolean {
  const normalizedScope = normalizeRelativePath(scopeRelativePath);

  if (nodeKind === "file") {
    return node.relativePath === normalizedScope;
  }

  if (normalizedScope === ".") {
    return true;
  }

  return node.relativePath === normalizedScope || node.relativePath.startsWith(`${normalizedScope}/`);
}

function buildAbsoluteFilePath(
  node: GraphNode,
  workspaceRoot: string,
  selectedProjectId?: string,
): string {
  if (path.isAbsolute(node.path)) {
    return node.path;
  }

  if (node.projectId && selectedProjectId && node.projectId === selectedProjectId) {
    return path.join(workspaceRoot, node.relativePath);
  }

  return path.join(workspaceRoot, node.relativePath);
}

function resolveScopeRelativePath(args: {
  snapshot: GraphSnapshot;
  projectId?: string;
  relativePath: string;
}): string {
  const normalizedRelativePath = normalizeRelativePath(args.relativePath);

  const exactNode = args.snapshot.nodes.find(
    (node) =>
      node.relativePath === normalizedRelativePath &&
      (!args.projectId || node.projectId === args.projectId),
  );

  if (exactNode) {
    return exactNode.relativePath;
  }

  const projectRoot = args.projectId?.startsWith("project:")
    ? normalizeRelativePath(args.projectId.slice("project:".length))
    : "";

  if (
    projectRoot &&
    normalizedRelativePath !== "." &&
    normalizedRelativePath !== projectRoot &&
    !normalizedRelativePath.startsWith(`${projectRoot}/`)
  ) {
    const prefixedRelativePath = normalizeRelativePath(`${projectRoot}/${normalizedRelativePath}`);
    const prefixedMatch = args.snapshot.nodes.some(
      (node) =>
        (!args.projectId || node.projectId === args.projectId) &&
        (node.relativePath === prefixedRelativePath ||
          node.relativePath.startsWith(`${prefixedRelativePath}/`)),
    );

    if (prefixedMatch) {
      return prefixedRelativePath;
    }
  }

  const suffixMatches = args.snapshot.nodes.filter(
    (node) =>
      (!args.projectId || node.projectId === args.projectId) &&
      node.relativePath.endsWith(`/${normalizedRelativePath}`),
  );

  if (suffixMatches.length === 1) {
    return suffixMatches[0].relativePath;
  }

  return normalizedRelativePath;
}

function inferScopeNodeKind(args: {
  snapshot: GraphSnapshot;
  projectId?: string;
  relativePath: string;
  nodeKind?: string;
}): string {
  const explicitKind = args.nodeKind?.trim();

  if (explicitKind) {
    return explicitKind;
  }

  const resolvedRelativePath = resolveScopeRelativePath({
    snapshot: args.snapshot,
    projectId: args.projectId,
    relativePath: args.relativePath,
  });

  const exactNode = args.snapshot.nodes.find(
    (node) =>
      node.relativePath === resolvedRelativePath &&
      (!args.projectId || node.projectId === args.projectId),
  );

  if (exactNode?.kind) {
    return exactNode.kind;
  }

  if (/\.[A-Za-z0-9]+$/.test(path.basename(resolvedRelativePath))) {
    return "file";
  }

  return "directory";
}

export async function buildCanvasViewAnalysis(args: {
  snapshot: GraphSnapshot;
  workspaceRoot: string;
  projectId?: string;
  relativePath: string;
  label?: string;
  nodeKind?: string;
}): Promise<CanvasViewAnalysis> {
  const scopeRelativePath = resolveScopeRelativePath({
    snapshot: args.snapshot,
    projectId: args.projectId,
    relativePath: args.relativePath,
  });
  const inferredNodeKind = inferScopeNodeKind({
    snapshot: args.snapshot,
    projectId: args.projectId,
    relativePath: scopeRelativePath,
    nodeKind: args.nodeKind,
  });

  const scope: CanvasScope = {
    projectId: args.projectId,
    relativePath: scopeRelativePath,
    label: normalizeScopeLabel(args.label, scopeRelativePath),
    nodeKind: inferredNodeKind,
  };

  const allFileNodes = args.snapshot.nodes.filter((node) => node.kind === "file");
  const scopedNodes = allFileNodes.filter((node) => {
    const projectMatch = !args.projectId || node.projectId === args.projectId;
    return projectMatch && isNodeInScope(node, scopeRelativePath, inferredNodeKind);
  });

  if (scopedNodes.length === 0) {
    return buildEmptyAnalysis(scope);
  }

  const nodeById = new Map(allFileNodes.map((node) => [node.id, node]));
  const scopedNodeIds = new Set(scopedNodes.map((node) => node.id));
  const importEdges = args.snapshot.edges.filter((edge) => edge.kind === "imports");
  const outgoingImports = new Map<string, string[]>();
  const incomingImports = new Map<string, string[]>();

  for (const edge of importEdges) {
    outgoingImports.set(edge.source, [...(outgoingImports.get(edge.source) ?? []), edge.target]);
    incomingImports.set(edge.target, [...(incomingImports.get(edge.target) ?? []), edge.source]);
  }

  const relatedOutsideScope = new Set<string>();

  const fileAnalyses = await Promise.all(
    scopedNodes.map(async (node) => {
      const absolutePath = buildAbsoluteFilePath(node, args.workspaceRoot, args.projectId);
      const text = (await safeReadText(absolutePath)) ?? "";
      const importTargetIds = outgoingImports.get(node.id) ?? [];
      const impactSourceIds = incomingImports.get(node.id) ?? [];

      const imports = uniqueStrings(
        importTargetIds
          .map((targetId) => nodeById.get(targetId))
          .filter((targetNode): targetNode is GraphNode => Boolean(targetNode))
          .map((targetNode) => targetNode.relativePath),
        6,
      );

      const impacts = uniqueStrings(
        impactSourceIds
          .map((sourceId) => nodeById.get(sourceId))
          .filter((sourceNode): sourceNode is GraphNode => Boolean(sourceNode))
          .map((sourceNode) => sourceNode.relativePath),
        6,
      );

      for (const targetId of importTargetIds) {
        if (!scopedNodeIds.has(targetId) && nodeById.has(targetId)) {
          relatedOutsideScope.add(targetId);
        }
      }

      for (const sourceId of impactSourceIds) {
        if (!scopedNodeIds.has(sourceId) && nodeById.has(sourceId)) {
          relatedOutsideScope.add(sourceId);
        }
      }

      const symbols = extractSymbols(text, node.label);
      const kind = classifyCardKind(node.relativePath, node.extension, text, node.label);
      const isEntry = inferEntry(node.relativePath, text, kind) || Boolean(node.isEntry);
      const highlights = buildHighlights({
        kind,
        text,
        symbols,
        importCount: imports.length,
        impactCount: impacts.length,
        relativePath: node.relativePath,
      });
      const summary = buildSummaryText({
        kind,
        relativePath: node.relativePath,
        text,
        title: node.label,
        symbols,
        importCount: imports.length,
        impactCount: impacts.length,
      });

      const semanticTokens = uniqueStrings(
        [
          ...symbols.flatMap(splitIdentifierTokens),
          ...splitIdentifierTokens(node.label),
          ...splitIdentifierTokens(node.relativePath),
          ...collectTextTokens(text, 20),
        ],
        20,
      );

      const baseAnalysis = {
        fileNodeId: node.id,
        projectId: node.projectId,
        title: node.label,
        relativePath: node.relativePath,
        extension: node.extension,
        kind,
        summary,
        highlights,
        symbols,
        semanticTokens,
        imports,
        impacts,
        color: KIND_COLORS[kind],
        isEntry,
        hotScore: imports.length + impacts.length * 1.3 + (isEntry ? 1.25 : 0) + (node.isHot ? 1 : 0),
      };

      return {
        ...baseAnalysis,
        width: 320,
        height: calculateCardHeight(baseAnalysis),
      } satisfies FileAnalysis;
    }),
  );

  const analysisByNodeId = new Map(fileAnalyses.map((item) => [item.fileNodeId, item]));
  const canvasEdges: CanvasViewEdge[] = [];
  const edgeIds = new Set<string>();

  for (const edge of importEdges) {
    if (!scopedNodeIds.has(edge.source) || !scopedNodeIds.has(edge.target)) {
      continue;
    }

    const sourceAnalysis = analysisByNodeId.get(edge.source);
    const targetAnalysis = analysisByNodeId.get(edge.target);

    if (!sourceAnalysis || !targetAnalysis) {
      continue;
    }

    const importEdgeId = `imports:${edge.source}:${edge.target}`;
    if (!edgeIds.has(importEdgeId)) {
      edgeIds.add(importEdgeId);
      canvasEdges.push({
        id: importEdgeId,
        sourceCardId: `card:${edge.source}`,
        targetCardId: `card:${edge.target}`,
        kind: "imports",
        label: edgeLabel("imports", sourceAnalysis.relativePath, targetAnalysis.relativePath),
        strength: 1,
      });
    }

    const impactEdgeId = `impact:${edge.target}:${edge.source}`;
    if (!edgeIds.has(impactEdgeId)) {
      edgeIds.add(impactEdgeId);
      canvasEdges.push({
        id: impactEdgeId,
        sourceCardId: `card:${edge.target}`,
        targetCardId: `card:${edge.source}`,
        kind: "impact",
        label: edgeLabel("impact", targetAnalysis.relativePath, sourceAnalysis.relativePath),
        strength: Math.min(1, 0.5 + (sourceAnalysis.impacts.length > 2 ? 0.2 : 0)),
      });
    }
  }

  const semanticCandidates: Array<{ source: FileAnalysis; target: FileAnalysis; strength: number }> = [];

  for (let index = 0; index < fileAnalyses.length; index += 1) {
    for (let targetIndex = index + 1; targetIndex < fileAnalyses.length; targetIndex += 1) {
      const source = fileAnalyses[index];
      const target = fileAnalyses[targetIndex];
      const strength = semanticStrength(source.semanticTokens, target.semanticTokens);

      if (strength < 0.35) {
        continue;
      }

      const hasImportRelation =
        edgeIds.has(`imports:${source.fileNodeId}:${target.fileNodeId}`) ||
        edgeIds.has(`imports:${target.fileNodeId}:${source.fileNodeId}`);

      if (hasImportRelation && strength < 0.55) {
        continue;
      }

      semanticCandidates.push({ source, target, strength });
    }
  }

  semanticCandidates
    .sort(
      (a, b) =>
        b.strength - a.strength ||
        a.source.relativePath.localeCompare(b.source.relativePath) ||
        a.target.relativePath.localeCompare(b.target.relativePath),
    )
    .slice(0, Math.min(24, Math.max(8, fileAnalyses.length * 2)))
    .forEach(({ source, target, strength }) => {
      const id = `semantic:${source.fileNodeId}:${target.fileNodeId}`;
      if (edgeIds.has(id)) {
        return;
      }

      edgeIds.add(id);
      canvasEdges.push({
        id,
        sourceCardId: `card:${source.fileNodeId}`,
        targetCardId: `card:${target.fileNodeId}`,
        kind: "semantic",
        label: edgeLabel("semantic", source.relativePath, target.relativePath),
        strength: Number(strength.toFixed(2)),
      });
    });

  const degreeMap = new Map<string, number>();

  for (const edge of canvasEdges) {
    degreeMap.set(edge.sourceCardId, (degreeMap.get(edge.sourceCardId) ?? 0) + edge.strength);
    degreeMap.set(edge.targetCardId, (degreeMap.get(edge.targetCardId) ?? 0) + edge.strength);
  }

  const averageDegree =
    fileAnalyses.length === 0
      ? 0
      : Array.from(degreeMap.values()).reduce((total, value) => total + value, 0) / fileAnalyses.length;

  const cards = layoutCards(
    fileAnalyses.map((item) => ({
      id: `card:${item.fileNodeId}`,
      fileNodeId: item.fileNodeId,
      projectId: item.projectId,
      title: item.title,
      relativePath: item.relativePath,
      extension: item.extension,
      kind: item.kind,
      summary: item.summary,
      highlights: item.highlights,
      symbols: item.symbols,
      imports: item.imports,
      impacts: item.impacts,
      x: 0,
      y: 0,
      width: item.width,
      height: item.height,
      color: item.color,
      isEntry: item.isEntry,
      isHot: (degreeMap.get(`card:${item.fileNodeId}`) ?? item.hotScore) >= Math.max(2.5, averageDegree),
    })),
  );

  const hotCards = [...cards]
    .sort((a, b) => {
      const aScore = (degreeMap.get(a.id) ?? 0) + (a.isEntry ? 0.5 : 0);
      const bScore = (degreeMap.get(b.id) ?? 0) + (b.isEntry ? 0.5 : 0);
      return bScore - aScore || a.relativePath.localeCompare(b.relativePath);
    })
    .slice(0, Math.min(6, cards.length));

  const summary: CanvasViewSummary = {
    fileCount: cards.length,
    edgeCount: canvasEdges.length,
    relatedFileCount: relatedOutsideScope.size,
    suggestedEntryFiles: uniqueStrings(
      (cards.filter((card) => card.isEntry).length ? cards.filter((card) => card.isEntry) : hotCards).map(
        (card) => card.relativePath,
      ),
      5,
    ),
    focusAreas: hotCards.map((card) => {
      const incoming = incomingImports.get(card.fileNodeId)?.length ?? 0;
      const outgoing = outgoingImports.get(card.fileNodeId)?.length ?? 0;
      const semanticCount = canvasEdges.filter(
        (edge) => edge.kind === "semantic" && (edge.sourceCardId === card.id || edge.targetCardId === card.id),
      ).length;
      const parts: string[] = [];

      if (card.isEntry) {
        parts.push("entry");
      }
      if (incoming) {
        parts.push(`${incoming} dependents`);
      }
      if (outgoing) {
        parts.push(`${outgoing} imports`);
      }
      if (semanticCount) {
        parts.push(`${semanticCount} semantic links`);
      }

      return parts.length ? `${card.relativePath} — ${parts.join(", ")}` : card.relativePath;
    }),
  };

  const analysis: CanvasViewAnalysis = {
    generatedAt: Date.now(),
    scope,
    summary,
    cards,
    edges: canvasEdges.sort(
      (a, b) =>
        a.kind.localeCompare(b.kind) ||
        a.sourceCardId.localeCompare(b.sourceCardId) ||
        a.targetCardId.localeCompare(b.targetCardId),
    ),
    exportMarkdown: "",
    exportFileName: `agent-context-${sanitizeFileNamePart(
      args.projectId ? `${args.projectId}-${scopeRelativePath}` : scopeRelativePath,
    )}.md`,
  };

  analysis.exportMarkdown = buildCanvasViewMarkdown(analysis);
  return analysis;
}

export function buildCanvasViewMarkdown(analysis: CanvasViewAnalysis): string {
  const lines: string[] = [];
  const scopeLabel = analysis.scope.label || analysis.scope.relativePath;
  const scopedProject = analysis.scope.projectId ? `Project: \`${analysis.scope.projectId}\`` : "Project: workspace";
  const generatedAt = new Date(analysis.generatedAt).toISOString();

  lines.push(`# Agent Context: ${scopeLabel}`);
  lines.push("");
  lines.push(`- Generated: ${generatedAt}`);
  lines.push(`- Scope: \`${analysis.scope.relativePath}\` (${analysis.scope.nodeKind})`);
  lines.push(`- ${scopedProject}`);
  lines.push(`- Files in scope: ${analysis.summary.fileCount}`);
  lines.push(`- Canvas edges: ${analysis.summary.edgeCount}`);
  lines.push(`- Related external files: ${analysis.summary.relatedFileCount}`);
  lines.push("");

  if (analysis.cards.length === 0) {
    lines.push("## Scope status");
    lines.push("");
    lines.push(
      "No file nodes were found for this scope. Treat this as a placeholder context and inspect the folder selection or graph scan if files are expected here.",
    );
    lines.push("");
    lines.push("## Suggested next steps");
    lines.push("");
    lines.push("- Verify the selected folder contains source files tracked by the workspace graph.");
    lines.push("- Re-scan the workspace if the folder was recently added.");
    lines.push("- If this is an intentionally empty folder, expand to a parent scope for a broader agent context.");
    return lines.join("\n");
  }

  if (analysis.summary.suggestedEntryFiles.length > 0) {
    lines.push("## Suggested entry files");
    lines.push("");
    for (const entry of analysis.summary.suggestedEntryFiles) {
      lines.push(`- \`${entry}\``);
    }
    lines.push("");
  }

  if (analysis.summary.focusAreas.length > 0) {
    lines.push("## Focus areas / likely hotspots");
    lines.push("");
    for (const area of analysis.summary.focusAreas) {
      lines.push(`- ${area}`);
    }
    lines.push("");
  }

  const importEdges = analysis.edges.filter((edge) => edge.kind === "imports");
  const impactEdges = analysis.edges.filter((edge) => edge.kind === "impact");
  const semanticEdges = analysis.edges.filter((edge) => edge.kind === "semantic");
  const cardsById = new Map(analysis.cards.map((card) => [card.id, card]));

  lines.push("## Relationship snapshot");
  lines.push("");
  lines.push(`- Import edges in scope: ${importEdges.length}`);
  lines.push(`- Reverse impact edges in scope: ${impactEdges.length}`);
  lines.push(`- Semantic overlap edges in scope: ${semanticEdges.length}`);
  lines.push("");

  const strongestImpacts = [...impactEdges]
    .sort((a, b) => b.strength - a.strength || a.sourceCardId.localeCompare(b.sourceCardId))
    .slice(0, 8);

  if (strongestImpacts.length > 0) {
    lines.push("### Likely impact chains");
    lines.push("");
    for (const edge of strongestImpacts) {
      const source = cardsById.get(edge.sourceCardId);
      const target = cardsById.get(edge.targetCardId);
      if (!source || !target) {
        continue;
      }

      lines.push(`- Editing \`${source.relativePath}\` is likely to impact \`${target.relativePath}\``);
    }
    lines.push("");
  }

  const keyCards = [...analysis.cards]
    .sort((a, b) => {
      if (a.isEntry !== b.isEntry) {
        return a.isEntry ? -1 : 1;
      }
      if (a.isHot !== b.isHot) {
        return a.isHot ? -1 : 1;
      }
      return a.relativePath.localeCompare(b.relativePath);
    })
    .slice(0, Math.min(14, analysis.cards.length));

  lines.push("## Key files");
  lines.push("");
  for (const card of keyCards) {
    lines.push(`### \`${card.relativePath}\``);
    lines.push(`- Kind: ${card.kind}${card.isEntry ? " · entry" : ""}${card.isHot ? " · hot" : ""}`);
    lines.push(`- Summary: ${card.summary}`);
    if (card.highlights.length > 0) {
      lines.push(`- Highlights: ${card.highlights.join(" | ")}`);
    }
    if (card.symbols.length > 0) {
      lines.push(`- Symbols: ${card.symbols.join(", ")}`);
    }
    if (card.imports.length > 0) {
      lines.push(`- Imports: ${card.imports.join(", ")}`);
    }
    if (card.impacts.length > 0) {
      lines.push(`- Impacted dependents: ${card.impacts.join(", ")}`);
    }
    lines.push("");
  }

  lines.push("## Suggested edit targets");
  lines.push("");
  const suggestedTargets = [...analysis.cards]
    .sort((a, b) => {
      const aScore = (a.isEntry ? 2 : 0) + (a.isHot ? 1 : 0) + a.impacts.length + a.imports.length * 0.5;
      const bScore = (b.isEntry ? 2 : 0) + (b.isHot ? 1 : 0) + b.impacts.length + b.imports.length * 0.5;
      return bScore - aScore || a.relativePath.localeCompare(b.relativePath);
    })
    .slice(0, Math.min(8, analysis.cards.length));

  for (const card of suggestedTargets) {
    const reasons: string[] = [];
    if (card.isEntry) {
      reasons.push("entry");
    }
    if (card.isHot) {
      reasons.push("highly connected");
    }
    if (card.impacts.length) {
      reasons.push(`${card.impacts.length} dependents`);
    }
    if (card.imports.length) {
      reasons.push(`${card.imports.length} imports`);
    }

    lines.push(`- \`${card.relativePath}\`${reasons.length ? ` — ${reasons.join(", ")}` : ""}`);
  }
  lines.push("");

  lines.push("## Compact file inventory");
  lines.push("");
  for (const card of [...analysis.cards].sort((a, b) => a.relativePath.localeCompare(b.relativePath))) {
    lines.push(`- \`${card.relativePath}\` (${card.kind})`);
  }
  lines.push("");

  lines.push("## Preload guidance for coding agents");
  lines.push("");
  lines.push("- Start with the suggested entry files and hottest modules before broad searching.");
  lines.push("- If editing shared contracts, also inspect files listed in each card's impacted dependents.");
  lines.push("- Use the compact inventory above as the initial preload list for focused context windows.");

  return lines.join("\n");
}
