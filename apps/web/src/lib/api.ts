import type {
  CanvasBuildProgress,
  CanvasExportSaveRequest,
  CanvasExportSaveResponse,
  CanvasViewAnalysis,
  CanvasViewResponse,
  FolderBrowserResponse,
  FolderPickerResponse,
  GraphSnapshot,
  UpdateWorkspaceSettingsResponse,
  WorkspaceProject,
  WorkspaceSettings,
} from '@wgs/shared';

type RealtimeMessage = {
  type?: string;
  event?: string;
  payload?: unknown;
  data?: unknown;
  [key: string]: unknown;
};

type RealtimeHandlers = {
  onOpen?: () => void;
  onClose?: () => void;
  onError?: () => void;
  onMessage?: (message: RealtimeMessage) => void;
};

const jsonHeaders = {
  'Content-Type': 'application/json',
};

async function apiRequest<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);

  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }

  return (await response.json()) as T;
}

function withQuery(
  path: string,
  params: Record<string, string | number | boolean | null | undefined>,
) {
  const searchParams = new URLSearchParams();

  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }

    searchParams.set(key, String(value));
  }

  const query = searchParams.toString();
  return query ? `${path}?${query}` : path;
}

function normalizeCanvasViewResponse(
  payload: CanvasViewAnalysis | CanvasViewResponse,
): CanvasViewResponse {
  if (
    payload &&
    typeof payload === 'object' &&
    'analysis' in payload &&
    'progress' in payload
  ) {
    return payload as CanvasViewResponse;
  }

  return {
    analysis: payload as CanvasViewAnalysis,
    progress: {
      phase: 'ready',
      progress: 100,
      message: 'Canvas analysis ready',
      cached: false,
      scopeKey: 'local',
      updatedAt: Date.now(),
    } satisfies CanvasBuildProgress,
  };
}

export async function fetchGraphSnapshot() {
  return apiRequest<GraphSnapshot>('/api/graph');
}

export async function fetchProjects() {
  return apiRequest<WorkspaceProject[]>('/api/projects');
}

export async function fetchSettings() {
  return apiRequest<WorkspaceSettings>('/api/settings');
}

export async function saveSettings(settings: WorkspaceSettings) {
  return apiRequest<UpdateWorkspaceSettingsResponse>('/api/settings', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(settings),
  });
}

export async function fetchWorkspaceSettings() {
  return fetchSettings();
}

export async function updateWorkspaceSettings(workspaceRoot: string) {
  return saveSettings({
    workspaceRoot,
    phase: 'idle',
  });
}

export async function fetchCanvasViewAnalysis(params: {
  projectId?: string;
  relativePath: string;
  label?: string;
  nodeKind?: string;
}) {
  const response = await apiRequest<CanvasViewAnalysis | CanvasViewResponse>(
    withQuery('/api/canvas-view', params),
  );

  return normalizeCanvasViewResponse(response);
}

export async function downloadCanvasViewMarkdown(params: {
  projectId?: string;
  relativePath: string;
  label?: string;
  nodeKind?: string;
}) {
  const response = await fetch(withQuery('/api/canvas-view/export', params));

  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || `Request failed: ${response.status}`);
  }

  return response.text();
}

export async function saveCanvasViewMarkdown(
  params: CanvasExportSaveRequest,
): Promise<CanvasExportSaveResponse> {
  return apiRequest('/api/canvas-view/save', {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(params),
  });
}

export async function browseWorkspaceFolders(path?: string): Promise<FolderBrowserResponse> {
  return apiRequest(withQuery('/api/settings/browse-folders', { path }));
}

export async function selectWorkspaceFolder(): Promise<FolderPickerResponse> {
  return apiRequest('/api/settings/select-folder');
}

export function connectRealtime({
  onOpen,
  onClose,
  onError,
  onMessage,
}: RealtimeHandlers): WebSocket {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const socket = new WebSocket(`${protocol}//${window.location.host}/ws`);

  socket.addEventListener('open', () => {
    onOpen?.();
  });

  socket.addEventListener('close', () => {
    onClose?.();
  });

  socket.addEventListener('error', () => {
    onError?.();
  });

  socket.addEventListener('message', (event) => {
    try {
      const message = JSON.parse(event.data) as RealtimeMessage;
      onMessage?.(message);
    } catch (error) {
      console.error('Failed to parse realtime message', error);
    }
  });

  return socket;
}
