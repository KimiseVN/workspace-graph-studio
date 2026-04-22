import {
  DEFAULT_FILTERS,
  type ChangeEvent,
  type GraphFilters,
  type GraphSnapshot,
  type RealtimeMessage,
  type WorkspaceProject,
} from '@wgs/shared';
import { create } from 'zustand';

import {
  fetchGraphSnapshot,
  fetchProjects,
  fetchWorkspaceSettings,
  updateWorkspaceSettings,
} from '../lib/api';

type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error';
type ScanStatus = 'idle' | 'scanning' | 'watching' | 'error';

interface WorkspaceStoreState {
  snapshot: GraphSnapshot | null;
  projects: WorkspaceProject[];
  workspaceRoot: string;
  filters: GraphFilters;
  selectedNodeId: string | null;
  connectionStatus: ConnectionStatus;
  scanStatus: ScanStatus;
  recentChanges: ChangeEvent[];
  loading: boolean;
  error: string | null;
  applyFilters: (partial: Partial<GraphFilters>) => void;
  setSearch: (value: string) => void;
  toggleProject: (projectId: string) => void;
  selectNode: (nodeId: string | null) => void;
  setConnectionStatus: (status: ConnectionStatus) => void;
  refreshState: () => Promise<void>;
  updateWorkspaceRoot: (workspaceRoot: string) => Promise<void>;
  handleRealtimeMessage: (message: RealtimeMessage) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeScanStatus(value: unknown): ScanStatus {
  if (value === 'scanning' || value === 'watching' || value === 'error') {
    return value;
  }

  return 'idle';
}

function mergeRecentChanges(
  incoming: unknown,
  existing: ChangeEvent[],
  limit = 150,
): ChangeEvent[] {
  const incomingList = Array.isArray(incoming) ? (incoming as ChangeEvent[]) : [];
  const existingList = Array.isArray(existing) ? existing : [];

  return [...incomingList, ...existingList].slice(0, limit);
}

function mergeProjectsById(existing: WorkspaceProject[], incoming: unknown): WorkspaceProject[] {
  const items = Array.isArray(incoming) ? incoming : incoming ? [incoming] : [];
  const map = new Map(existing.map((project) => [project.id, project]));

  for (const item of items) {
    if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) {
      continue;
    }

    const previous = map.get(item.id);
    map.set(item.id, { ...(previous ?? {}), ...item } as WorkspaceProject);
  }

  return Array.from(map.values());
}

function mergeFilters(current: GraphFilters, partial: Partial<GraphFilters>): GraphFilters {
  return {
    ...current,
    ...partial,
  };
}

export const useWorkspaceStore = create<WorkspaceStoreState>((set) => ({
  snapshot: null,
  projects: [],
  workspaceRoot: '',
  filters: DEFAULT_FILTERS,
  selectedNodeId: null,
  connectionStatus: 'disconnected',
  scanStatus: 'idle',
  recentChanges: [],
  loading: false,
  error: null,

  applyFilters: (partial) => {
    set((state) => ({
      filters: mergeFilters(state.filters, partial),
    }));
  },

  setSearch: (value) => {
    set((state) => ({
      filters: mergeFilters(state.filters, { search: value }),
    }));
  },

  toggleProject: (projectId) => {
    set((state) => {
      const projectIds = new Set(state.filters.projectIds);

      if (projectIds.has(projectId)) {
        projectIds.delete(projectId);
      } else {
        projectIds.add(projectId);
      }

      return {
        filters: mergeFilters(state.filters, {
          projectIds: Array.from(projectIds),
        }),
      };
    });
  },

  selectNode: (nodeId) => {
    set({ selectedNodeId: nodeId });
  },

  setConnectionStatus: (status) => {
    set({ connectionStatus: status });
  },

  refreshState: async () => {
    set({ loading: true, error: null });

    try {
      const [snapshot, projects, settings] = await Promise.all([
        fetchGraphSnapshot(),
        fetchProjects(),
        fetchWorkspaceSettings(),
      ]);

      set({
        snapshot,
        projects,
        workspaceRoot: settings.workspaceRoot || snapshot.workspaceRoot,
        scanStatus: normalizeScanStatus(settings.phase),
        recentChanges: Array.isArray(snapshot.changes) ? snapshot.changes : [],
        loading: false,
        error: null,
      });
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Failed to load workspace data',
      });
    }
  },

  updateWorkspaceRoot: async (workspaceRoot) => {
    set({ loading: true, error: null });

    try {
      const result = await updateWorkspaceSettings(workspaceRoot);

      set({
        snapshot: result.snapshot,
        projects: result.projects,
        workspaceRoot: result.workspaceRoot,
        scanStatus: normalizeScanStatus(result.phase),
        recentChanges: Array.isArray(result.snapshot.changes) ? result.snapshot.changes : [],
        selectedNodeId: null,
        loading: false,
        error: null,
      });
    } catch (error) {
      set({
        loading: false,
        error: error instanceof Error ? error.message : 'Failed to update workspace path',
      });

      throw error;
    }
  },

  handleRealtimeMessage: (message) => {
    const envelope = message as unknown;
    const type = isRecord(envelope) && typeof envelope.type === 'string' ? envelope.type : '';
    const payload = isRecord(envelope) ? envelope.payload : undefined;

    if (type === 'snapshot:full') {
      const snapshot = payload as GraphSnapshot;

      set((state) => ({
        snapshot,
        projects: mergeProjectsById(state.projects, snapshot.projects),
        workspaceRoot: snapshot.workspaceRoot,
        recentChanges: Array.isArray(snapshot.changes)
          ? snapshot.changes
          : state.recentChanges,
      }));
      return;
    }

    if (type === 'snapshot:delta') {
      set((state) => {
        const payloadRecord = isRecord(payload) ? payload : {};
        const embeddedSnapshot = payloadRecord.snapshot as GraphSnapshot | undefined;

        let nextSnapshot = state.snapshot;

        if (embeddedSnapshot) {
          nextSnapshot = embeddedSnapshot;
        } else if (state.snapshot) {
          nextSnapshot = {
            ...state.snapshot,
            ...payloadRecord,
            changes: mergeRecentChanges(payloadRecord.changes, state.recentChanges),
          } as GraphSnapshot;
        }

        return {
          snapshot: nextSnapshot,
          workspaceRoot: nextSnapshot?.workspaceRoot ?? state.workspaceRoot,
          recentChanges: mergeRecentChanges(payloadRecord.changes, state.recentChanges),
          scanStatus: normalizeScanStatus(payloadRecord.phase ?? state.scanStatus),
          projects: mergeProjectsById(
            state.projects,
            embeddedSnapshot?.projects ?? payloadRecord.projects,
          ),
        };
      });
      return;
    }

    if (type === 'project:activity') {
      set((state) => ({
        projects: mergeProjectsById(state.projects, payload),
        recentChanges: mergeRecentChanges(
          isRecord(payload) ? payload.changes : undefined,
          state.recentChanges,
        ),
      }));
      return;
    }

    if (type === 'scan:status') {
      set((state) => {
        const nextStatus = isRecord(payload)
          ? payload.phase ?? payload.status ?? state.scanStatus
          : state.scanStatus;

        return {
          scanStatus: normalizeScanStatus(nextStatus),
        };
      });
    }
  },
}));
