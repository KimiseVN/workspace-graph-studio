export type ProjectType =
    | 'node'
    | 'typescript'
    | 'python'
    | 'rust'
    | 'go'
    | 'dotnet'
    | 'java'
    | 'php'
    | 'unknown';

export type NodeKind =
    | 'project'
    | 'directory'
    | 'file'
    | 'symbol'
    | 'external'
    | 'change';

export type EdgeKind =
    | 'contains'
    | 'imports'
    | 'references'
    | 'semantic'
    | 'depends_on'
    | 'changes'
    | 'related';

export interface WorkspaceProject {
    id: string;
    name: string;
    rootPath: string;
    relativePath: string;
    type: ProjectType;
    manifests: string[];
    score: number;
    isActive: boolean;
    lastModifiedAt: number;
    fileCount: number;
    tags: string[];
}

export interface GraphNode {
    id: string;
    label: string;
    kind: NodeKind;
    path: string;
    relativePath: string;
    projectId?: string;
    extension?: string;
    depth: number;
    size?: number;
    weight?: number;
    color?: string;
    val?: number;
    metadata?: Record<string, string | number | boolean | null>;
    lastModifiedAt?: number;
    isEntry?: boolean;
    isHot?: boolean;
}

export interface GraphEdge {
    id: string;
    source: string;
    target: string;
    kind: EdgeKind;
    weight?: number;
    label?: string;
    metadata?: Record<string, string | number | boolean | null>;
}

export interface ChangeEvent {
    id: string;
    type: 'add' | 'change' | 'unlink' | 'addDir' | 'unlinkDir';
    path: string;
    relativePath: string;
    projectId?: string;
    extension?: string;
    isTextContent?: boolean;
    previousContent?: string | null;
    currentContent?: string | null;
    contentTruncated?: boolean;
    timestamp: number;
}

export interface GraphSnapshot {
    generatedAt: number;
    workspaceRoot: string;
    projects: WorkspaceProject[];
    nodes: GraphNode[];
    edges: GraphEdge[];
    changes: ChangeEvent[];
    stats: {
        projectCount: number;
        fileCount: number;
        edgeCount: number;
        activeProjectCount: number;
        hotFileCount: number;
        lastScanDurationMs: number;
    };
}

export interface GraphFilters {
    search: string;
    projectIds: string[];
    kinds: NodeKind[];
    edgeKinds: EdgeKind[];
    showOnlyActiveProjects: boolean;
    showHotOnly: boolean;
    maxDepth: number;
}

export interface WorkspaceSettings {
    workspaceRoot: string;
    phase: 'idle' | 'scanning' | 'watching' | 'error';
}

export interface UpdateWorkspaceSettingsResponse extends WorkspaceSettings {
    snapshot: GraphSnapshot;
    projects: WorkspaceProject[];
}

export interface RealtimeMessageMap {
    'snapshot:full': GraphSnapshot;
    'snapshot:delta': {
        generatedAt: number;
        changes: ChangeEvent[];
        stats: GraphSnapshot['stats'];
    };
    'project:activity': WorkspaceProject[];
    'scan:status': {
        phase: 'idle' | 'scanning' | 'watching' | 'error';
        message: string;
        updatedAt: number;
    };
}

export type RealtimeMessageType = keyof RealtimeMessageMap;

export type RealtimeMessage<T extends RealtimeMessageType = RealtimeMessageType> = {
    type: T;
    payload: RealtimeMessageMap[T];
};

export const DEFAULT_IGNORES = [
    '**/node_modules/**',
    '**/.git/**',
    '**/dist/**',
    '**/build/**',
    '**/.next/**',
    '**/target/**',
    '**/.turbo/**',
    '**/.cache/**',
    '**/coverage/**',
    '**/.idea/**',
    '**/.vscode/**',
    '**/.DS_Store',
] as const;

export const PROJECT_MARKERS = [
    'package.json',
    'tsconfig.json',
    'Cargo.toml',
    'requirements.txt',
    'pyproject.toml',
    'go.mod',
    'pom.xml',
    'build.gradle',
    '*.csproj',
    '*.sln',
    'composer.json',
] as const;

export const DEFAULT_FILTERS: GraphFilters = {
    search: '',
    projectIds: [],
    kinds: [],
    edgeKinds: [],
    showOnlyActiveProjects: false,
    showHotOnly: false,
    maxDepth: 8,
};

export type CanvasCardKind = 'entry' | 'module' | 'ui' | 'config' | 'data' | 'docs' | 'test' | 'asset';

export type CanvasEdgeKind = 'imports' | 'semantic' | 'impact';

export interface CanvasScope {
    projectId?: string;
    relativePath: string;
    label: string;
    nodeKind: string;
}

export interface CanvasViewCard {
    id: string;
    fileNodeId: string;
    projectId?: string;
    title: string;
    relativePath: string;
    extension?: string;
    kind: CanvasCardKind;
    summary: string;
    highlights: string[];
    symbols: string[];
    imports: string[];
    impacts: string[];
    x: number;
    y: number;
    width: number;
    height: number;
    color: string;
    isEntry: boolean;
    isHot: boolean;
}

export interface CanvasViewEdge {
    id: string;
    sourceCardId: string;
    targetCardId: string;
    kind: CanvasEdgeKind;
    label: string;
    strength: number;
}

export interface CanvasViewSummary {
    fileCount: number;
    edgeCount: number;
    relatedFileCount: number;
    suggestedEntryFiles: string[];
    focusAreas: string[];
}

export interface CanvasViewAnalysis {
    generatedAt: number;
    scope: CanvasScope;
    summary: CanvasViewSummary;
    cards: CanvasViewCard[];
    edges: CanvasViewEdge[];
    exportMarkdown: string;
    exportFileName: string;
}

export interface CanvasBuildProgress {
    scopeKey: string;
    phase: 'idle' | 'building' | 'ready' | 'error';
    progress: number;
    message: string;
    cached: boolean;
    updatedAt: number;
}

export interface CanvasViewResponse {
    analysis: CanvasViewAnalysis;
    progress: CanvasBuildProgress;
}

export interface CanvasExportSaveRequest {
    projectId?: string;
    relativePath: string;
    label?: string;
    nodeKind?: string;
    fileName: string;
    saveDirectory: string;
}

export interface CanvasExportSaveResponse {
    filePath: string;
    fileName: string;
    savedAt: number;
}

export interface FolderPickerResponse {
    selectedPath: string | null;
}

export interface FolderBrowserEntry {
    name: string;
    path: string;
}

export interface FolderBrowserResponse {
    currentPath: string;
    parentPath: string | null;
    entries: FolderBrowserEntry[];
}
