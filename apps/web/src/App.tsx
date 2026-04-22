import { useEffect, useMemo, useRef, useState, type FormEventHandler } from 'react';
import {
  Activity,
  Boxes,
  FolderOpen,
  RefreshCw,
  Save,
  Settings,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  CanvasViewAnalysis,
  FolderBrowserEntry,
  GraphNode,
  GraphSnapshot,
  WorkspaceProject,
  WorkspaceSettings,
} from '@wgs/shared';
import './App.css';
import CanvasView from './components/CanvasView';
import GraphCanvas from './components/GraphCanvas';
import InspectorPanel from './components/InspectorPanel';
import ProjectsPanel, { type ProjectFolderTreeItem } from './components/ProjectsPanel';
import TimelinePanel from './components/TimelinePanel';
import {
  browseWorkspaceFolders,
  connectRealtime,
  fetchCanvasViewAnalysis,
  fetchGraphSnapshot,
  fetchProjects,
  fetchSettings,
  saveCanvasViewMarkdown,
  saveSettings,
} from './lib/api';

type ConnectionState = 'connecting' | 'open' | 'closed' | 'error';
type PrimaryTab = 'graph' | 'canvas' | 'activity';

type BuildProgressState = {
  progress: number;
  phase: string;
  message: string;
  cached?: boolean;
} | null;

type CanvasScopeState = {
  projectId: string;
  relativePath: string;
  label: string;
  nodeKind: string;
};

type ExportDraftState = {
  fileName: string;
  saveDirectory: string;
};

type RealtimeMessageLike = {
  type?: string;
  event?: string;
  payload?: unknown;
  data?: unknown;
};

type TreeIndex = {
  roots: ProjectFolderTreeItem[];
  byGraphNodeId: Map<string, string>;
  byItemId: Map<string, ProjectFolderTreeItem>;
  totalProjects: number;
};

function normalizeRelativePath(value?: string) {
  return (value ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/^\/+|\/+$/g, '')
    .trim();
}

function deriveFileName(relativePath: string, label: string, fallback?: string) {
  if (fallback?.trim()) {
    return fallback.trim();
  }

  const source = relativePath || label || 'canvas-view';
  const sanitized = source
    .split(/[\\/]/)
    .pop()
    ?.replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '');

  return `${sanitized || 'canvas-view'}.md`;
}

function cleanCanvasScope(scope: CanvasScopeState) {
  return {
    projectId: scope.projectId || undefined,
    relativePath: normalizeRelativePath(scope.relativePath),
    label: scope.label.trim() || undefined,
    nodeKind: scope.nodeKind.trim() || undefined,
  };
}

function getNodeScopeSeed(node: GraphNode | null) {
  if (!node) {
    return null;
  }

  return {
    projectId: node.projectId ?? '',
    relativePath: normalizeRelativePath(node.relativePath ?? node.path ?? ''),
    label: node.label ?? '',
    nodeKind: node.kind ?? '',
  };
}

function matchesTreeSearch(item: ProjectFolderTreeItem, query: string) {
  const haystack = [
    item.label,
    item.relativePath,
    item.projectName,
    item.typeLabel,
    item.nodeKind,
    item.extension,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  return haystack.includes(query);
}

function filterTree(items: ProjectFolderTreeItem[], rawQuery: string): ProjectFolderTreeItem[] {
  const query = rawQuery.trim().toLowerCase();

  if (!query) {
    return items;
  }

  return items
    .map((item) => {
      const children = filterTree(item.children, query);
      const isMatch = matchesTreeSearch(item, query);

      if (!isMatch && children.length === 0) {
        return null;
      }

      return {
        ...item,
        children,
      };
    })
    .filter((item): item is ProjectFolderTreeItem => Boolean(item));
}

function sortTree(items: ProjectFolderTreeItem[]) {
  items.sort((left, right) => {
    const leftIsFile = left.nodeKind === 'file';
    const rightIsFile = right.nodeKind === 'file';

    if (leftIsFile !== rightIsFile) {
      return leftIsFile ? 1 : -1;
    }

    return left.label.localeCompare(right.label);
  });

  for (const item of items) {
    sortTree(item.children);
  }

  return items;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function buildTreeIndex(snapshot: GraphSnapshot | null, projectList: WorkspaceProject[]): TreeIndex {
  const nodes = Array.isArray(snapshot?.nodes) ? snapshot.nodes : [];
  const normalizedProjects = projectList.map((project) => ({
    ...project,
    relativePath: normalizeRelativePath(project.relativePath),
  }));

  const roots: ProjectFolderTreeItem[] = [];
  const byGraphNodeId = new Map<string, string>();
  const byItemId = new Map<string, ProjectFolderTreeItem>();
  const itemById = new Map<string, ProjectFolderTreeItem>();
  const itemByPath = new Map<string, ProjectFolderTreeItem>();

  const directoryNodeIds = new Map<string, string>();

  for (const node of nodes) {
    const pathValue = normalizeRelativePath(node.relativePath ?? node.path);

    if (!pathValue) {
      continue;
    }

    if (node.kind === 'directory' || node.kind === 'project') {
      if (!directoryNodeIds.has(pathValue) || node.kind === 'project') {
        directoryNodeIds.set(pathValue, node.id);
      }
    }
  }

  const projectsByPath = new Map(
    normalizedProjects
      .filter((project) => project.relativePath)
      .map((project) => [project.relativePath, project] as const),
  );

  const sortedProjects = [...normalizedProjects]
    .filter((project) => project.relativePath)
    .sort((left, right) => right.relativePath.length - left.relativePath.length);

  const findOwningProject = (pathValue: string) => {
    const normalizedPath = normalizeRelativePath(pathValue);

    for (const project of sortedProjects) {
      if (
        normalizedPath === project.relativePath ||
        normalizedPath.startsWith(`${project.relativePath}/`)
      ) {
        return project;
      }
    }

    return null;
  };

  const registerItem = (item: ProjectFolderTreeItem) => {
    itemById.set(item.id, item);
    byItemId.set(item.id, item);

    if (item.graphNodeId) {
      byGraphNodeId.set(item.graphNodeId, item.id);
    }
  };

  const ensureDirectory = (pathValue: string): ProjectFolderTreeItem | null => {
    const normalizedPath = normalizeRelativePath(pathValue);

    if (!normalizedPath) {
      return null;
    }

    const existing = itemByPath.get(normalizedPath);

    if (existing) {
      return existing;
    }

    const segments = normalizedPath.split('/').filter(Boolean);
    const parentPath = segments.slice(0, -1).join('/');
    const parent = parentPath ? ensureDirectory(parentPath) : null;
    const projectRoot = projectsByPath.get(normalizedPath) ?? null;
    const owningProject = projectRoot ?? findOwningProject(normalizedPath);

    const directoryItem: ProjectFolderTreeItem = {
      id: `tree:${normalizedPath}:dir`,
      label: segments[segments.length - 1] ?? normalizedPath,
      relativePath: normalizedPath,
      projectId: owningProject?.id ?? 'workspace',
      projectName: owningProject?.name ?? 'Workspace',
      graphNodeId: directoryNodeIds.get(normalizedPath) ?? null,
      children: [],
      isProjectRoot: Boolean(projectRoot),
      typeLabel: projectRoot?.type,
      isActive: projectRoot?.isActive ?? false,
      nodeKind: 'directory',
      parentId: parent?.id ?? null,
    };

    if (parent) {
      parent.children.push(directoryItem);
    } else {
      roots.push(directoryItem);
    }

    itemByPath.set(normalizedPath, directoryItem);
    registerItem(directoryItem);
    return directoryItem;
  };

  const directoryPaths = Array.from(
    new Set(
      nodes
        .filter((node) => node.kind === 'directory' || node.kind === 'project')
        .map((node) => normalizeRelativePath(node.relativePath ?? node.path))
        .filter(Boolean),
    ),
  ).sort((left, right) => left.split('/').length - right.split('/').length);

  for (const directoryPath of directoryPaths) {
    ensureDirectory(directoryPath);
  }

  const fileNodes = nodes
    .filter((node) => node.kind === 'file')
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath));

  for (const node of fileNodes) {
    const fullPath = normalizeRelativePath(node.relativePath ?? node.path);

    if (!fullPath) {
      continue;
    }

    const segments = fullPath.split('/').filter(Boolean);
    const parentPath = segments.slice(0, -1).join('/');
    const parent = parentPath ? ensureDirectory(parentPath) : null;
    const owningProject =
      normalizedProjects.find((project) => project.id === node.projectId) ??
      findOwningProject(fullPath);

    const fileItemId = `tree:${fullPath}:file`;

    if (itemById.has(fileItemId)) {
      continue;
    }

    const fileItem: ProjectFolderTreeItem = {
      id: fileItemId,
      label: node.label || segments[segments.length - 1] || fullPath,
      relativePath: fullPath,
      projectId: owningProject?.id ?? node.projectId ?? 'workspace',
      projectName: owningProject?.name ?? 'Workspace',
      graphNodeId: node.id,
      children: [],
      isProjectRoot: false,
      isActive: Boolean(node.isHot),
      nodeKind: 'file',
      extension: node.extension,
      parentId: parent?.id ?? null,
    };

    if (parent) {
      parent.children.push(fileItem);
    } else {
      roots.push(fileItem);
    }

    registerItem(fileItem);
  }

  sortTree(roots);

  return {
    roots,
    byGraphNodeId,
    byItemId,
    totalProjects: normalizedProjects.length,
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<PrimaryTab>('graph');

  const [graphSnapshot, setGraphSnapshot] = useState<GraphSnapshot | null>(null);
  const [projects, setProjects] = useState<WorkspaceProject[]>([]);
  const [settings, setSettings] = useState<WorkspaceSettings | null>(null);

  const [graphLoading, setGraphLoading] = useState(true);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [projectsError, setProjectsError] = useState<string | null>(null);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedTreeItemId, setSelectedTreeItemId] = useState<string | null>(null);
  const [graphScopeTreeItemId, setGraphScopeTreeItemId] = useState<string | null>(null);
  const [treeSearch, setTreeSearch] = useState('');

  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [scanMessage, setScanMessage] = useState('Watching workspace for changes');

  const [settingsOpen, setSettingsOpen] = useState(false);
  const [workspaceRootDraft, setWorkspaceRootDraft] = useState('');
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [folderPicking, setFolderPicking] = useState(false);
  const [folderBrowserOpen, setFolderBrowserOpen] = useState(false);
  const [folderBrowserTarget, setFolderBrowserTarget] = useState<'workspace' | 'export'>(
    'workspace',
  );
  const [folderBrowserCurrentPath, setFolderBrowserCurrentPath] = useState('');
  const [folderBrowserParentPath, setFolderBrowserParentPath] = useState<string | null>(null);
  const [folderBrowserEntries, setFolderBrowserEntries] = useState<FolderBrowserEntry[]>([]);
  const [folderBrowserError, setFolderBrowserError] = useState<string | null>(null);

  const [canvasScope, setCanvasScope] = useState<CanvasScopeState>({
    projectId: '',
    relativePath: '',
    label: '',
    nodeKind: '',
  });
  const [canvasAnalysis, setCanvasAnalysis] = useState<CanvasViewAnalysis | null>(null);
  const [graphScopeAnalysis, setGraphScopeAnalysis] = useState<CanvasViewAnalysis | null>(null);
  const [canvasLoading, setCanvasLoading] = useState(false);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [canvasProgress, setCanvasProgress] = useState<BuildProgressState>(null);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportDraft, setExportDraft] = useState<ExportDraftState>({
    fileName: 'canvas-view.md',
    saveDirectory: '',
  });
  const [exportSaving, setExportSaving] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);

  const canvasRequestVersionRef = useRef(0);
  const graphScopeRequestVersionRef = useRef(0);

  const selectedGraphNode = useMemo(() => {
    if (!graphSnapshot?.nodes || !selectedNodeId) {
      return null;
    }

    return graphSnapshot.nodes.find((node) => node.id === selectedNodeId) ?? null;
  }, [graphSnapshot, selectedNodeId]);

  const selectedGraphNodeScope = useMemo(
    () => getNodeScopeSeed(selectedGraphNode),
    [selectedGraphNode],
  );

  const selectedGraphNodeLabel = useMemo(() => {
    if (!selectedGraphNode) {
      return undefined;
    }

    return selectedGraphNode.label || selectedGraphNode.relativePath || selectedGraphNode.path;
  }, [selectedGraphNode]);

  const treeIndex = useMemo(
    () => buildTreeIndex(graphSnapshot, projects),
    [graphSnapshot, projects],
  );

  const filteredTreeRoots = useMemo(
    () => filterTree(treeIndex.roots, treeSearch),
    [treeIndex.roots, treeSearch],
  );

  const selectedTreeItem = useMemo(() => {
    if (!selectedTreeItemId) {
      return null;
    }

    return treeIndex.byItemId.get(selectedTreeItemId) ?? null;
  }, [selectedTreeItemId, treeIndex.byItemId]);

  const focusedGraphTreeItem = useMemo(() => {
    if (!graphScopeTreeItemId) {
      return null;
    }

    return treeIndex.byItemId.get(graphScopeTreeItemId) ?? null;
  }, [graphScopeTreeItemId, treeIndex.byItemId]);

  const selectedGraphFolderScope = useMemo(() => {
    if (!focusedGraphTreeItem) {
      return null;
    }

    if (focusedGraphTreeItem.nodeKind !== 'directory' && focusedGraphTreeItem.nodeKind !== 'project') {
      return null;
    }

    return {
      projectId:
        focusedGraphTreeItem.projectId === 'workspace' ? '' : focusedGraphTreeItem.projectId,
      relativePath: normalizeRelativePath(focusedGraphTreeItem.relativePath),
      label: focusedGraphTreeItem.label,
      nodeKind: focusedGraphTreeItem.nodeKind ?? 'directory',
    };
  }, [focusedGraphTreeItem]);

  const activeTreeItemId = useMemo(() => {
    if (!selectedNodeId) {
      return null;
    }

    return treeIndex.byGraphNodeId.get(selectedNodeId) ?? null;
  }, [selectedNodeId, treeIndex.byGraphNodeId]);

  const canvasProjectLabel = useMemo(() => {
    if (!canvasScope.projectId) {
      return 'Workspace';
    }

    return projects.find((project) => project.id === canvasScope.projectId)?.name ?? canvasScope.projectId;
  }, [canvasScope.projectId, projects]);

  const refreshWorkspaceData = async () => {
    setGraphLoading(true);
    setGraphError(null);
    setProjectsError(null);

    try {
      const [graph, projectList, currentSettings] = await Promise.all([
        fetchGraphSnapshot(),
        fetchProjects(),
        fetchSettings(),
      ]);

      setGraphSnapshot(graph);
      setProjects(projectList);
      setSettings(currentSettings);
      setWorkspaceRootDraft(currentSettings.workspaceRoot ?? '');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to refresh workspace data';
      setGraphError(message);
      setProjectsError(message);
    } finally {
      setGraphLoading(false);
    }
  };

  const runCanvasAnalysis = async (scopeOverride?: CanvasScopeState) => {
    const request = cleanCanvasScope(scopeOverride ?? canvasScope);
    const requestVersion = ++canvasRequestVersionRef.current;

    if (!request.relativePath) {
      setCanvasError('Choose a folder or file in the tree to build the canvas view.');
      setCanvasAnalysis(null);
      setCanvasProgress(null);
      return;
    }

    setCanvasLoading(true);
    setCanvasError(null);
    setCanvasAnalysis(null);
    setCanvasProgress({
      phase: 'building',
      progress: 8,
      message: 'Preparing canvas scope…',
      cached: false,
    });

    const progressTimer = window.setInterval(() => {
      setCanvasProgress((current) => {
        if (!current || current.phase === 'ready' || current.phase === 'error') {
          return current;
        }

        return {
          ...current,
          progress: Math.min(current.progress + 7, 92),
          message:
            current.progress > 58
              ? 'Arranging related cards and caching results…'
              : 'Collecting notes, imports, and impacts…',
        };
      });
    }, 380);

    try {
      const response = await fetchCanvasViewAnalysis(request);

      if (requestVersion !== canvasRequestVersionRef.current) {
        return;
      }

      const nextProgress = {
        progress: Math.max(response.progress?.progress ?? 100, 100),
        phase: response.progress?.phase ?? 'ready',
        message: response.progress?.message ?? 'Canvas ready',
        cached: response.progress?.cached ?? false,
      };

      setCanvasProgress(nextProgress);

      if ((response.progress?.phase ?? 'ready') === 'ready' && (response.progress?.progress ?? 100) >= 100) {
        setCanvasAnalysis(response.analysis);
      }
    } catch (error) {
      if (requestVersion !== canvasRequestVersionRef.current) {
        return;
      }

      const message = error instanceof Error ? error.message : 'Failed to build canvas view';

      setCanvasError(message);
      setCanvasAnalysis(null);
      setCanvasProgress({
        progress: 100,
        phase: 'error',
        message,
        cached: false,
      });
    } finally {
      window.clearInterval(progressTimer);

      if (requestVersion === canvasRequestVersionRef.current) {
        setCanvasLoading(false);
      }
    }
  };

  const applyTreeSelection = (item: ProjectFolderTreeItem) => {
    const isGraphScopeCandidate = item.nodeKind === 'directory' || item.nodeKind === 'project';
    const isTogglingFocusedFolderOff = isGraphScopeCandidate && graphScopeTreeItemId === item.id;

    setSelectedTreeItemId(isTogglingFocusedFolderOff ? null : item.id);
    setCanvasError(null);

    setCanvasScope({
      projectId: item.projectId === 'workspace' ? '' : item.projectId,
      relativePath: normalizeRelativePath(item.relativePath),
      label: item.label,
      nodeKind: item.nodeKind ?? 'directory',
    });

    if (isGraphScopeCandidate) {
      setGraphScopeTreeItemId(isTogglingFocusedFolderOff ? null : item.id);
      setSelectedNodeId(isTogglingFocusedFolderOff ? null : (item.graphNodeId ?? null));
      return;
    }

    setSelectedNodeId(item.graphNodeId ?? null);
  };

  useEffect(() => {
    void refreshWorkspaceData();
  }, []);

  useEffect(() => {
    function handleRealtimeMessage(message: RealtimeMessageLike) {
      const eventType = String(message.type ?? message.event ?? '').toLowerCase();
      const payload = asRecord(message.payload ?? message.data);

      const nextPhase =
        payload.phase === 'idle' ||
        payload.phase === 'scanning' ||
        payload.phase === 'watching' ||
        payload.phase === 'error'
          ? payload.phase
          : null;

      if (eventType.includes('scan')) {
        const nextMessage =
          typeof payload.message === 'string'
            ? payload.message
            : nextPhase ?? 'Scanning workspace…';

        setScanMessage(nextMessage);

        if (nextPhase) {
          setSettings((current) => {
            if (!current) {
              return current;
            }

            return {
              ...current,
              phase: nextPhase,
            };
          });
        }
      }

      if (
        eventType.includes('snapshot') ||
        eventType.includes('project') ||
        eventType.includes('workspace')
      ) {
        void refreshWorkspaceData();
      }
    }

    const socket = connectRealtime({
      onOpen: () => setConnectionState('open'),
      onClose: () => setConnectionState('closed'),
      onError: () => setConnectionState('error'),
      onMessage: handleRealtimeMessage,
    });

    return () => {
      socket.close();
    };
  }, []);

  useEffect(() => {
    if (!selectedGraphNodeScope || !selectedNodeId) {
      return;
    }

    setCanvasScope((current) => ({
      projectId: selectedGraphNodeScope.projectId || current.projectId,
      relativePath: selectedGraphNodeScope.relativePath || current.relativePath,
      label: selectedGraphNodeScope.label || current.label,
      nodeKind: selectedGraphNodeScope.nodeKind || current.nodeKind,
    }));

    const nextTreeItemId = treeIndex.byGraphNodeId.get(selectedNodeId);

    if (nextTreeItemId) {
      setSelectedTreeItemId(nextTreeItemId);
    }
  }, [selectedGraphNodeScope, selectedNodeId, treeIndex.byGraphNodeId]);

  useEffect(() => {
    const requestVersion = ++graphScopeRequestVersionRef.current;
    setGraphScopeAnalysis(null);

    if (!selectedGraphFolderScope?.relativePath) {
      return;
    }

    const timer = window.setTimeout(() => {
      void fetchCanvasViewAnalysis(cleanCanvasScope(selectedGraphFolderScope))
        .then((response) => {
          if (requestVersion !== graphScopeRequestVersionRef.current) {
            return;
          }

          setGraphScopeAnalysis(response.analysis);
        })
        .catch(() => {
          if (requestVersion !== graphScopeRequestVersionRef.current) {
            return;
          }

          setGraphScopeAnalysis(null);
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    selectedGraphFolderScope?.label,
    selectedGraphFolderScope?.nodeKind,
    selectedGraphFolderScope?.projectId,
    selectedGraphFolderScope?.relativePath,
  ]);

  useEffect(() => {
    const fallbackDirectory = workspaceRootDraft || settings?.workspaceRoot || '';

    setExportDraft((current) => ({
      fileName:
        current.fileName && current.fileName !== 'canvas-view.md'
          ? current.fileName
          : deriveFileName(
              canvasScope.relativePath,
              canvasScope.label,
              canvasAnalysis?.exportFileName,
            ),
      saveDirectory: current.saveDirectory || fallbackDirectory,
    }));
  }, [
    canvasAnalysis,
    canvasScope.label,
    canvasScope.relativePath,
    settings,
    workspaceRootDraft,
  ]);

  useEffect(() => {
    if (activeTab !== 'canvas') {
      return;
    }

    if (!canvasScope.relativePath.trim()) {
      return;
    }

    const timer = window.setTimeout(() => {
      void runCanvasAnalysis();
    }, 180);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    activeTab,
    canvasScope.projectId,
    canvasScope.relativePath,
    canvasScope.label,
    canvasScope.nodeKind,
  ]);

  const openExportModal = () => {
    if (!canvasAnalysis) {
      return;
    }

    setExportError(null);
    setExportSuccess(null);
    setExportDraft((current) => ({
      fileName:
        current.fileName ||
        deriveFileName(
          canvasScope.relativePath,
          canvasScope.label,
          canvasAnalysis.exportFileName,
        ),
      saveDirectory: current.saveDirectory || workspaceRootDraft || settings?.workspaceRoot || '',
    }));
    setExportOpen(true);
  };

  const handleExportSubmit: FormEventHandler<HTMLFormElement> = async (event) => {
    event.preventDefault();
    setExportSaving(true);
    setExportError(null);
    setExportSuccess(null);

    try {
      const request = cleanCanvasScope(canvasScope);
      const fileName = exportDraft.fileName.trim();
      const saveDirectory = exportDraft.saveDirectory.trim();

      if (!request.relativePath) {
        throw new Error('A relative path is required before exporting.');
      }

      if (!fileName) {
        throw new Error('File name is required.');
      }

      if (!saveDirectory) {
        throw new Error('Save directory is required.');
      }

      const result = await saveCanvasViewMarkdown({
        ...request,
        fileName,
        saveDirectory,
      });

      setExportSuccess(`Saved ${result.fileName} to ${result.filePath}`);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Failed to save canvas markdown');
    } finally {
      setExportSaving(false);
    }
  };

  const loadFolderBrowser = async (targetPath?: string) => {
    setFolderPicking(true);
    setFolderBrowserError(null);

    try {
      const response = await browseWorkspaceFolders(targetPath);
      setFolderBrowserCurrentPath(response.currentPath);
      setFolderBrowserParentPath(response.parentPath);
      setFolderBrowserEntries(response.entries);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to browse folders';
      setFolderBrowserError(message);
      throw error;
    } finally {
      setFolderPicking(false);
    }
  };

  const openFolderBrowser = async (target: 'workspace' | 'export') => {
    setFolderBrowserTarget(target);
    setFolderBrowserOpen(true);

    const preferredPath =
      target === 'workspace'
        ? workspaceRootDraft || settings?.workspaceRoot || ''
        : exportDraft.saveDirectory || workspaceRootDraft || settings?.workspaceRoot || '';

    try {
      await loadFolderBrowser(preferredPath);
    } catch {
      // Error state is already handled in loadFolderBrowser.
    }
  };

  const applyFolderBrowserSelection = () => {
    if (!folderBrowserCurrentPath || folderBrowserCurrentPath === '/') {
      return;
    }

    if (folderBrowserTarget === 'workspace') {
      setWorkspaceRootDraft(folderBrowserCurrentPath);
    } else {
      setExportDraft((current) => ({
        ...current,
        saveDirectory: folderBrowserCurrentPath,
      }));
    }

    setFolderBrowserOpen(false);
  };

  const handleWorkspaceFolderPick = async () => {
    setSettingsError(null);
    await openFolderBrowser('workspace');
  };

  const handleExportFolderPick = async () => {
    setExportError(null);
    await openFolderBrowser('export');
  };

  const handleSettingsSubmit: FormEventHandler<HTMLFormElement> = async (event) => {
    event.preventDefault();
    setSettingsSaving(true);
    setSettingsError(null);

    try {
      const nextSettings = await saveSettings({
        workspaceRoot: workspaceRootDraft.trim(),
        phase: settings?.phase ?? 'idle',
      });

      setSettings({
        workspaceRoot: nextSettings.workspaceRoot,
        phase: nextSettings.phase,
      });
      setGraphSnapshot(nextSettings.snapshot);
      setProjects(nextSettings.projects);
      setWorkspaceRootDraft(nextSettings.workspaceRoot);
      setSettingsOpen(false);
    } catch (error) {
      setSettingsError(error instanceof Error ? error.message : 'Failed to save settings');
    } finally {
      setSettingsSaving(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-brand">
          <Boxes size={18} />
          <div>
            <strong>Workspace Graph Studio</strong>
            <span>Explore graph and canvas views</span>
          </div>
        </div>

        <div className="topbar-tabs" role="tablist" aria-label="Primary views">
          <button
            type="button"
            className={`topbar-tab ${activeTab === 'graph' ? 'topbar-tab--active' : ''}`}
            onClick={() => setActiveTab('graph')}
            role="tab"
            aria-selected={activeTab === 'graph'}
          >
            Graph
          </button>
          <button
            type="button"
            className={`topbar-tab ${activeTab === 'canvas' ? 'topbar-tab--active' : ''}`}
            onClick={() => setActiveTab('canvas')}
            role="tab"
            aria-selected={activeTab === 'canvas'}
          >
            Canvas
          </button>
          <button
            type="button"
            className={`topbar-tab ${activeTab === 'activity' ? 'topbar-tab--active' : ''}`}
            onClick={() => setActiveTab('activity')}
            role="tab"
            aria-selected={activeTab === 'activity'}
          >
            Activity
          </button>
        </div>

        <div className="topbar-controls">
          <button
            type="button"
            className={`topbar-icon-button topbar-icon-button--status ${
              connectionState === 'open'
                ? 'topbar-icon-button--healthy'
                : connectionState === 'connecting'
                  ? 'topbar-icon-button--pending'
                  : 'topbar-icon-button--alert'
            }`}
            aria-label={`Connection status: ${connectionState}`}
            title={`Connection status: ${connectionState}`}
          >
            {connectionState === 'open' ? <Wifi size={16} /> : <WifiOff size={16} />}
          </button>

          <button
            type="button"
            className={`topbar-icon-button topbar-icon-button--status ${
              settings?.phase === 'scanning' ? 'topbar-icon-button--pulse' : ''
            }`}
            aria-label={scanMessage}
            title={scanMessage}
          >
            <Activity size={16} />
          </button>

          <button
            type="button"
            className="topbar-icon-button"
            onClick={() => setSettingsOpen(true)}
            aria-label="Open workspace settings"
            title="Open workspace settings"
          >
            <Settings size={16} />
          </button>

          <button
            type="button"
            className={`topbar-icon-button ${graphLoading ? 'topbar-icon-button--spin' : ''}`}
            onClick={() => {
              void refreshWorkspaceData();
            }}
            aria-label="Refresh workspace"
            title="Refresh workspace"
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>

      <main className="app-main">
        <div className="workspace-layout">
          <aside className="workspace-sidebar workspace-sidebar--left">
            <ProjectsPanel
              projectRoots={filteredTreeRoots}
              totalProjects={treeIndex.totalProjects}
              selectedFolderId={graphScopeTreeItemId}
              activeItemId={activeTreeItemId}
              onSelectFolder={applyTreeSelection}
              onJumpToMatch={applyTreeSelection}
              search={treeSearch}
              onSearchChange={setTreeSearch}
            />
          </aside>

          {activeTab === 'graph' ? (
            <section className="panel app-panel">
              <header className="section-header">
                <div>
                  <h2>Graph Overview</h2>
                  <p>{graphError ?? projectsError ?? 'Select a node or folder in the tree to inspect scope.'}</p>
                </div>
              </header>

              <GraphCanvas
                snapshot={graphSnapshot}
                selectedNodeId={selectedNodeId}
                onSelectNode={setSelectedNodeId}
                focusLabel={selectedGraphNodeLabel}
                connectionAnalysis={graphScopeAnalysis}
                connectionScopeRelativePath={selectedGraphFolderScope?.relativePath ?? null}
                connectionScopeKind={selectedGraphFolderScope?.nodeKind ?? null}
              />
            </section>
          ) : null}

          {activeTab === 'canvas' ? (
            <div className="workspace-center workspace-center--canvas">
              <section className="panel">
                <header className="section-header">
                  <div>
                    <h2>Canvas Scope</h2>
                    <p>
                      Select any folder or file from the tree. Canvas will build to cache automatically,
                      then render when progress reaches 100%.
                    </p>
                  </div>
                </header>

                <div className="canvas-scope-summary">
                  <div className="canvas-scope-summary__item">
                    <span>Project</span>
                    <strong>{canvasProjectLabel}</strong>
                  </div>
                  <div className="canvas-scope-summary__item">
                    <span>Scope</span>
                    <strong>{canvasScope.relativePath || 'Choose a folder or file in the tree'}</strong>
                  </div>
                  <div className="canvas-scope-summary__item">
                    <span>Kind</span>
                    <strong>{canvasScope.nodeKind || 'directory'}</strong>
                  </div>
                  <div className="canvas-scope-summary__item">
                    <span>Selection</span>
                    <strong>{selectedTreeItem?.label || canvasScope.label || 'None'}</strong>
                  </div>
                  <div className="canvas-scope-summary__item">
                    <span>Status</span>
                    <strong>
                      {canvasProgress
                        ? `${canvasProgress.phase} · ${canvasProgress.message}`
                        : 'Waiting for a tree selection'}
                    </strong>
                  </div>
                </div>

                <div className="canvas-scope-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={canvasLoading || !canvasScope.relativePath}
                    onClick={() => {
                      void runCanvasAnalysis();
                    }}
                  >
                    {canvasLoading ? 'Building…' : 'Rebuild scope'}
                  </button>
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={openExportModal}
                    disabled={!canvasAnalysis}
                  >
                    Export…
                  </button>
                </div>
              </section>

              <CanvasView
                analysis={canvasAnalysis}
                loading={canvasLoading}
                error={canvasError}
                onExport={openExportModal}
                buildProgress={canvasProgress}
              />
            </div>
          ) : null}

          {activeTab === 'activity' ? (
            <section className="panel app-panel">
              <header className="section-header">
                <div>
                  <h2>Recent Activity</h2>
                  <p>Workspace change stream and recently touched files.</p>
                </div>
              </header>
              <TimelinePanel changes={graphSnapshot?.changes ?? []} />
            </section>
          ) : null}

          <aside className="workspace-sidebar workspace-sidebar--right">
            <InspectorPanel snapshot={graphSnapshot} selectedNodeId={selectedNodeId} />
          </aside>
        </div>
      </main>

      {settingsOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setSettingsOpen(false)}>
          <div
            className="modal-card settings-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="settings-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="settings-dialog-title">Workspace Settings</h2>
                <p>Choose the workspace root used by the scanner and canvas builder.</p>
              </div>
              <button
                type="button"
                className="topbar-icon-button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close settings"
                title="Close settings"
              >
                <X size={16} />
              </button>
            </div>

            <form className="settings-form" onSubmit={handleSettingsSubmit}>
              <label className="field">
                <span>Workspace root</span>
                <input
                  type="text"
                  value={workspaceRootDraft}
                  onChange={(event) => setWorkspaceRootDraft(event.target.value)}
                  placeholder="D:/Workspace/project"
                />
              </label>

              <div className="settings-picker-row">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    void handleWorkspaceFolderPick();
                  }}
                  disabled={folderPicking}
                >
                  <FolderOpen size={16} />
                  <span>{folderPicking ? 'Choosing…' : 'Quick select folder'}</span>
                </button>
                <span className="settings-picker-path">
                  {workspaceRootDraft || settings?.workspaceRoot || 'No workspace folder selected yet'}
                </span>
              </div>

              {settingsError ? (
                <p className="form-message form-message--error">{settingsError}</p>
              ) : null}

              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setSettingsOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="button" disabled={settingsSaving}>
                  <Save size={16} />
                  <span>{settingsSaving ? 'Saving…' : 'Save settings'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {folderBrowserOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setFolderBrowserOpen(false)}>
          <div
            className="modal-card export-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="folder-browser-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="folder-browser-dialog-title">
                  {folderBrowserTarget === 'workspace' ? 'Choose workspace folder' : 'Choose save folder'}
                </h2>
                <p>Browse folders directly inside the app. You can also paste a path manually.</p>
              </div>
              <button
                type="button"
                className="topbar-icon-button"
                onClick={() => setFolderBrowserOpen(false)}
                aria-label="Close folder browser"
                title="Close folder browser"
              >
                <X size={16} />
              </button>
            </div>

            <div className="settings-form">
              <label className="field">
                <span>Current path</span>
                <input
                  type="text"
                  value={folderBrowserCurrentPath}
                  onChange={(event) => setFolderBrowserCurrentPath(event.target.value)}
                  placeholder="D:/ClaudeKIM/MYWORKSPACE"
                />
              </label>

              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    void loadFolderBrowser(folderBrowserParentPath ?? '/');
                  }}
                  disabled={folderPicking || !folderBrowserParentPath}
                >
                  Up one level
                </button>
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    void loadFolderBrowser(folderBrowserCurrentPath);
                  }}
                  disabled={folderPicking || !folderBrowserCurrentPath}
                >
                  {folderPicking ? 'Loading…' : 'Open path'}
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={applyFolderBrowserSelection}
                  disabled={!folderBrowserCurrentPath || folderBrowserCurrentPath === '/'}
                >
                  Use this folder
                </button>
              </div>

              {folderBrowserError ? (
                <p className="form-message form-message--error">{folderBrowserError}</p>
              ) : null}

              <div className="canvas-scope-summary">
                <div className="canvas-scope-summary__item">
                  <span>Browsing</span>
                  <strong>{folderBrowserCurrentPath || 'No path loaded'}</strong>
                </div>
                <div className="canvas-scope-summary__item">
                  <span>Subfolders</span>
                  <strong>{folderBrowserEntries.length}</strong>
                </div>
              </div>

              <div className="settings-picker-row" style={{ alignItems: 'stretch', flexDirection: 'column' }}>
                {folderBrowserEntries.length > 0 ? (
                  folderBrowserEntries.map((entry) => (
                    <button
                      key={entry.path}
                      type="button"
                      className="button button-secondary"
                      style={{ justifyContent: 'flex-start' }}
                      onClick={() => {
                        void loadFolderBrowser(entry.path);
                      }}
                      disabled={folderPicking}
                    >
                      <FolderOpen size={16} />
                      <span>{entry.name}</span>
                    </button>
                  ))
                ) : (
                  <span className="settings-picker-path">
                    {folderPicking ? 'Loading folders…' : 'No subfolders found in this location.'}
                  </span>
                )}
              </div>

              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setFolderBrowserOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="button"
                  onClick={applyFolderBrowserSelection}
                  disabled={!folderBrowserCurrentPath || folderBrowserCurrentPath === '/'}
                >
                  Select current folder
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {exportOpen ? (
        <div className="modal-backdrop" role="presentation" onClick={() => setExportOpen(false)}>
          <div
            className="modal-card export-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="export-dialog-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h2 id="export-dialog-title">Export Canvas Markdown</h2>
                <p>Save the generated canvas markdown directly to a local folder.</p>
              </div>
              <button
                type="button"
                className="topbar-icon-button"
                onClick={() => setExportOpen(false)}
                aria-label="Close export dialog"
                title="Close export dialog"
              >
                <X size={16} />
              </button>
            </div>

            <form className="export-form" onSubmit={handleExportSubmit}>
              <div className="export-meta">
                <span>Scope</span>
                <strong>{canvasScope.relativePath || canvasScope.label || 'Workspace selection'}</strong>
              </div>

              <label className="field">
                <span>File name</span>
                <input
                  type="text"
                  value={exportDraft.fileName}
                  onChange={(event) =>
                    setExportDraft((current) => ({
                      ...current,
                      fileName: event.target.value,
                    }))
                  }
                  placeholder="canvas-view.md"
                />
              </label>

              <label className="field">
                <span>Save directory</span>
                <input
                  type="text"
                  value={exportDraft.saveDirectory}
                  onChange={(event) =>
                    setExportDraft((current) => ({
                      ...current,
                      saveDirectory: event.target.value,
                    }))
                  }
                  placeholder={settings?.workspaceRoot ?? 'D:/Workspace/exports'}
                />
              </label>

              <div className="settings-picker-row">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => {
                    void handleExportFolderPick();
                  }}
                  disabled={folderPicking}
                >
                  <FolderOpen size={16} />
                  <span>{folderPicking ? 'Choosing…' : 'Choose save folder'}</span>
                </button>
                <span className="settings-picker-path">
                  {exportDraft.saveDirectory || 'Choose a folder for the markdown export'}
                </span>
              </div>

              {exportError ? <p className="form-message form-message--error">{exportError}</p> : null}
              {exportSuccess ? (
                <p className="form-message form-message--success">{exportSuccess}</p>
              ) : null}

              <div className="modal-actions">
                <button
                  type="button"
                  className="button button-secondary"
                  onClick={() => setExportOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className="button" disabled={exportSaving}>
                  <Save size={16} />
                  <span>{exportSaving ? 'Saving…' : 'Save markdown'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
