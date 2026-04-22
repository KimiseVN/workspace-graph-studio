import fg from "fast-glob";

import type { ChangeEvent, GraphEdge, GraphNode, GraphSnapshot, WorkspaceProject } from "@wgs/shared";

import {
  createEdgeId,
  createFileNodeId,
  createIgnoreMatcher,
  extractImportSpecifiers,
  fileColor,
  findOwningProjectId,
  getDepth,
  getExtension,
  isImportAnalyzableFile,
  isTextLikeFile,
  projectColor,
  resolveRelativeImport,
  safeReadText,
  safeStat,
  toAbsolutePath,
  toRelativePath,
} from "./utils.js";

type BuildGraphSnapshotArgs = {
  workspaceRoot: string;
  projects: WorkspaceProject[];
  recentChanges: ChangeEvent[];
  lastScanDurationMs: number;
};

const ENTRY_NAMES = new Set([
  "index.ts",
  "index.tsx",
  "index.js",
  "index.jsx",
  "main.ts",
  "main.tsx",
  "main.js",
  "app.ts",
  "app.tsx",
  "server.ts",
  "server.js",
  "package.json",
]);

export async function buildGraphSnapshot(args: BuildGraphSnapshotArgs): Promise<GraphSnapshot> {
  const workspaceRoot = toAbsolutePath(args.workspaceRoot);
  const matcher = createIgnoreMatcher();
  const hotPaths = new Set(args.recentChanges.map((change) => change.relativePath));

  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeById = new Map<string, GraphNode>();
  const edgeIds = new Set<string>();
  const fileNodeByAbsolutePath = new Map<string, GraphNode>();
  const directoryNodeByAbsolutePath = new Map<string, GraphNode>();
  const projectRoots = args.projects.map((project) => ({ id: project.id, rootPath: project.rootPath }));
  const projectDependencyWeights = new Map<string, number>();

  for (const project of args.projects) {
    const node: GraphNode = {
      id: project.id,
      label: project.name,
      kind: "project",
      path: project.rootPath,
      relativePath: project.relativePath,
      projectId: project.id,
      depth: getDepth(project.relativePath),
      size: 24,
      weight: project.score,
      color: projectColor(project.type),
      val: Math.max(8, Math.min(20, 8 + Math.round(project.fileCount / 10))),
      metadata: {
        type: project.type,
        manifests: project.manifests.join(", "),
        score: project.score,
        fileCount: project.fileCount,
      },
      lastModifiedAt: project.lastModifiedAt,
      isEntry: true,
      isHot: project.isActive,
    };

    nodes.push(node);
    nodeById.set(node.id, node);
  }

  function pushEdge(edge: GraphEdge): void {
    if (edgeIds.has(edge.id)) {
      return;
    }

    edgeIds.add(edge.id);
    edges.push(edge);
  }

  async function ensureDirectoryNode(
    absoluteDirectoryPath: string,
    preferredProjectId?: string,
  ): Promise<GraphNode | null> {
    const normalized = toAbsolutePath(absoluteDirectoryPath);
    const existing = directoryNodeByAbsolutePath.get(normalized);

    if (existing) {
      return existing;
    }

    if (normalized === workspaceRoot) {
      return null;
    }

    const relativePath = toRelativePath(workspaceRoot, normalized);
    if (matcher.ignores(relativePath)) {
      return null;
    }

    const stat = await safeStat(normalized);
    if (!stat?.isDirectory()) {
      return null;
    }

    const projectMatch = args.projects.find((project) => project.rootPath === normalized);
    if (projectMatch) {
      return nodeById.get(projectMatch.id) ?? null;
    }

    const projectId = preferredProjectId ?? findOwningProjectId(normalized, projectRoots);
    const node: GraphNode = {
      id: createFileNodeId(`${relativePath}/`),
      label: relativePath.split("/").pop() ?? relativePath,
      kind: "directory",
      path: normalized,
      relativePath,
      projectId,
      depth: getDepth(relativePath),
      size: 8,
      weight: Math.max(2, Math.min(18, 3 + Math.max(0, 8 - getDepth(relativePath)))),
      color: projectId ? nodeById.get(projectId)?.color ?? "#8b5cf6" : "#8b5cf6",
      val: Math.max(3, Math.min(8, 6 - Math.floor(getDepth(relativePath) / 2))),
      metadata: {
        nodeType: "directory",
      },
      lastModifiedAt: Math.round(stat.mtimeMs),
      isEntry: false,
      isHot: hotPaths.has(relativePath),
    };

    nodes.push(node);
    nodeById.set(node.id, node);
    directoryNodeByAbsolutePath.set(normalized, node);

    const parentDirectoryPath = normalized.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]+$/, "");
    const parentNode = await ensureDirectoryNode(parentDirectoryPath, projectId);
    const parentProject = projectId ? nodeById.get(projectId) : null;
    const sourceId =
      parentNode?.kind === "directory"
        ? parentNode.id
        : parentProject?.kind === "project"
          ? parentProject.id
          : null;

    if (sourceId) {
      pushEdge({
        id: createEdgeId("contains", sourceId, node.id),
        source: sourceId,
        target: node.id,
        kind: "contains",
        weight: 1,
      });
    }

    return node;
  }

  async function ensureFileNode(absolutePath: string): Promise<GraphNode | null> {
    const normalized = toAbsolutePath(absolutePath);
    const existing = fileNodeByAbsolutePath.get(normalized);

    if (existing) {
      return existing;
    }

    const relativePath = toRelativePath(workspaceRoot, normalized);
    if (matcher.ignores(relativePath) || !isTextLikeFile(normalized)) {
      return null;
    }

    const stat = await safeStat(normalized);
    if (!stat?.isFile()) {
      return null;
    }

    const projectId = findOwningProjectId(normalized, projectRoots);
    const node: GraphNode = {
      id: createFileNodeId(relativePath),
      label: relativePath.split("/").pop() ?? relativePath,
      kind: "file",
      path: normalized,
      relativePath,
      projectId,
      extension: getExtension(normalized),
      depth: getDepth(relativePath),
      size: 5,
      weight: Math.max(1, Math.min(20, Math.round(stat.size / 500))),
      color: fileColor(normalized),
      val: Math.max(1, Math.min(6, 1 + Math.round(Math.log10(stat.size + 10)))),
      metadata: {
        size: stat.size,
      },
      lastModifiedAt: Math.round(stat.mtimeMs),
      isEntry: ENTRY_NAMES.has(relativePath.split("/").pop() ?? ""),
      isHot: hotPaths.has(relativePath),
    };

    nodes.push(node);
    nodeById.set(node.id, node);
    fileNodeByAbsolutePath.set(normalized, node);

    const parentDirectoryPath = normalized.replace(/[\\/][^\\/]+$/, "");
    const parentDirectoryNode = await ensureDirectoryNode(parentDirectoryPath, projectId);
    const parentProject = projectId ? nodeById.get(projectId) : null;
    const sourceId =
      parentDirectoryNode?.kind === "directory"
        ? parentDirectoryNode.id
        : parentProject?.kind === "project"
          ? parentProject.id
          : null;

    if (sourceId) {
      pushEdge({
        id: createEdgeId("contains", sourceId, node.id),
        source: sourceId,
        target: node.id,
        kind: "contains",
        weight: 1,
      });
    }

    return node;
  }

  for (const project of args.projects) {
    const files = await fg("**/*", {
      cwd: project.rootPath,
      absolute: true,
      onlyFiles: true,
      dot: true,
      unique: true,
      suppressErrors: true,
    });

    for (const filePath of files) {
      const relativePath = toRelativePath(workspaceRoot, filePath);
      if (matcher.ignores(relativePath)) {
        continue;
      }

      await ensureFileNode(filePath);
    }
  }

  for (const node of nodes) {
    if (node.kind !== "file" || !isImportAnalyzableFile(node.path)) {
      continue;
    }

    const content = await safeReadText(node.path);
    if (!content) {
      continue;
    }

    for (const specifier of extractImportSpecifiers(node.path, content)) {
      const resolved = resolveRelativeImport(node.path, specifier);
      if (!resolved) {
        continue;
      }

      const targetNode = await ensureFileNode(resolved);
      if (!targetNode) {
        continue;
      }

      const edgeId = createEdgeId("imports", node.id, targetNode.id);
      pushEdge({
        id: edgeId,
        source: node.id,
        target: targetNode.id,
        kind: "imports",
        weight: 1,
        label: specifier,
      });

      if (node.projectId && targetNode.projectId && node.projectId !== targetNode.projectId) {
        const key = `${node.projectId}->${targetNode.projectId}`;
        projectDependencyWeights.set(key, (projectDependencyWeights.get(key) ?? 0) + 1);
      }
    }
  }

  for (const [key, weight] of projectDependencyWeights.entries()) {
    const [source, target] = key.split("->");
    pushEdge({
      id: createEdgeId("depends_on", source, target),
      source,
      target,
      kind: "depends_on",
      weight,
      label: `${weight} imports`,
    });
  }

  const hotFileCount = nodes.filter((node) => node.kind === "file" && node.isHot).length;

  return {
    generatedAt: Date.now(),
    workspaceRoot,
    projects: args.projects,
    nodes,
    edges,
    changes: args.recentChanges,
    stats: {
      projectCount: args.projects.length,
      fileCount: nodes.filter((node) => node.kind === "file").length,
      edgeCount: edges.length,
      activeProjectCount: args.projects.filter((project) => project.isActive).length,
      hotFileCount,
      lastScanDurationMs: args.lastScanDurationMs,
    },
  };
}
