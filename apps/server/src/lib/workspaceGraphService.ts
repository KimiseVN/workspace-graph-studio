import type { ChangeEvent, GraphSnapshot, RealtimeMessage, WorkspaceProject } from "@wgs/shared";

import { buildGraphSnapshot } from "./fileGraphBuilder.js";
import { detectProjects } from "./projectDetector.js";
import { createWorkspaceWatcher } from "./watcher.js";
import { computeProjectScore, safeStat, toAbsolutePath } from "./utils.js";

type Phase = "idle" | "scanning" | "watching" | "error";

const MAX_RECENT_CHANGES = 150;

export class WorkspaceGraphService {
  private workspaceRoot: string;
  private phase: Phase = "idle";
  private projects: WorkspaceProject[] = [];
  private snapshot: GraphSnapshot;
  private recentChanges: ChangeEvent[] = [];
  private watcher: { close(): Promise<void> } | null = null;
  private readonly listeners = new Set<(message: RealtimeMessage) => void>();
  private pendingScan: NodeJS.Timeout | null = null;
  private isScanning = false;

  constructor(workspaceRoot: string) {
    this.workspaceRoot = toAbsolutePath(workspaceRoot);
    this.snapshot = {
      generatedAt: Date.now(),
      workspaceRoot: this.workspaceRoot,
      projects: [],
      nodes: [],
      edges: [],
      changes: [],
      stats: {
        projectCount: 0,
        fileCount: 0,
        edgeCount: 0,
        activeProjectCount: 0,
        hotFileCount: 0,
        lastScanDurationMs: 0,
      },
    };
  }

  getSnapshot(): GraphSnapshot {
    return this.snapshot;
  }

  getProjects(): WorkspaceProject[] {
    return this.projects;
  }

  getPhase(): Phase {
    return this.phase;
  }

  getWorkspaceRoot(): string {
    return this.workspaceRoot;
  }

  subscribe(listener: (message: RealtimeMessage) => void): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  async initialize(): Promise<void> {
    await this.rescan(true);
    this.startWatcher();
    this.phase = "watching";
    this.emitStatus("Watching workspace");
  }

  async setWorkspaceRoot(nextWorkspaceRoot: string): Promise<void> {
    const normalizedWorkspaceRoot = toAbsolutePath(nextWorkspaceRoot);
    const stats = await safeStat(normalizedWorkspaceRoot);

    if (!stats?.isDirectory()) {
      throw new Error("Workspace path must point to an existing directory.");
    }

    if (normalizedWorkspaceRoot === this.workspaceRoot) {
      await this.rescan(true);
      await this.restartWatcher();
      return;
    }

    if (this.pendingScan) {
      clearTimeout(this.pendingScan);
      this.pendingScan = null;
    }

    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }

    this.workspaceRoot = normalizedWorkspaceRoot;
    this.phase = "idle";
    this.projects = [];
    this.recentChanges = [];
    this.snapshot = {
      generatedAt: Date.now(),
      workspaceRoot: this.workspaceRoot,
      projects: [],
      nodes: [],
      edges: [],
      changes: [],
      stats: {
        projectCount: 0,
        fileCount: 0,
        edgeCount: 0,
        activeProjectCount: 0,
        hotFileCount: 0,
        lastScanDurationMs: 0,
      },
    };

    await this.rescan(true);
    this.startWatcher();
    this.phase = "watching";
    this.emitStatus("Watching workspace");
  }

  async close(): Promise<void> {
    if (this.pendingScan) {
      clearTimeout(this.pendingScan);
      this.pendingScan = null;
    }

    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
  }

  private startWatcher(): void {
    this.watcher = createWorkspaceWatcher({
      workspaceRoot: this.workspaceRoot,
      onChange: (event) => {
        this.onWorkspaceChange(event);
      },
    });
  }

  private async restartWatcher(): Promise<void> {
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }

    this.startWatcher();
  }

  private emit(message: RealtimeMessage): void {
    for (const listener of this.listeners) {
      listener(message);
    }
  }

  private emitStatus(message: string): void {
    this.emit({
      type: "scan:status",
      payload: {
        phase: this.phase,
        message,
        updatedAt: Date.now(),
      },
    });
  }

  private onWorkspaceChange(event: ChangeEvent): void {
    const project = this.findProjectForChange(event);
    if (project) {
      event.projectId = project.id;
    }

    this.recentChanges.unshift(event);
    this.recentChanges = this.recentChanges.slice(0, MAX_RECENT_CHANGES);

    if (this.pendingScan) {
      clearTimeout(this.pendingScan);
    }

    this.pendingScan = setTimeout(() => {
      void this.rescan(false);
    }, 250);
  }

  private findProjectForChange(change: ChangeEvent): WorkspaceProject | undefined {
    return this.projects
      .slice()
      .sort((a, b) => b.rootPath.length - a.rootPath.length)
      .find((project) => change.path === project.rootPath || change.path.startsWith(`${project.rootPath}/`));
  }

  private applyActivityScores(projects: WorkspaceProject[]): WorkspaceProject[] {
    return projects
      .map((project) => {
        const recentChangeCount = this.recentChanges.filter((change) => {
          return change.path === project.rootPath || change.path.startsWith(`${project.rootPath}/`);
        }).length;

        const score = computeProjectScore(project.lastModifiedAt, project.fileCount, recentChangeCount);

        return {
          ...project,
          score,
          isActive: score >= 60,
        };
      })
      .sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }

        return a.relativePath.localeCompare(b.relativePath);
      });
  }

  private async rescan(isInitial: boolean): Promise<void> {
    if (this.isScanning) {
      return;
    }

    this.isScanning = true;
    this.phase = "scanning";
    this.emitStatus(isInitial ? "Initial workspace scan" : "Rescanning workspace");

    const startedAt = Date.now();

    try {
      const detectedProjects = await detectProjects(this.workspaceRoot);
      this.projects = this.applyActivityScores(detectedProjects);

      this.snapshot = await buildGraphSnapshot({
        workspaceRoot: this.workspaceRoot,
        projects: this.projects,
        recentChanges: this.recentChanges,
        lastScanDurationMs: Date.now() - startedAt,
      });

      if (isInitial) {
        this.emit({
          type: "snapshot:full",
          payload: this.snapshot,
        });
      } else {
        this.emit({
          type: "snapshot:delta",
          payload: {
            generatedAt: this.snapshot.generatedAt,
            changes: this.recentChanges.slice(0, 20),
            stats: this.snapshot.stats,
          },
        });
      }

      this.emit({
        type: "project:activity",
        payload: this.projects,
      });

      this.phase = "watching";
      this.emitStatus("Watching workspace");
    } catch (error) {
      this.phase = "error";
      this.emitStatus(error instanceof Error ? error.message : "Unknown scan error");
      console.error("[WorkspaceGraphService] scan failed", error);
    } finally {
      this.isScanning = false;
    }
  }
}
