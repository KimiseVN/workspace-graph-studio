import type {
  CanvasBuildProgress,
  CanvasViewAnalysis,
  CanvasViewResponse,
  GraphSnapshot,
} from "@wgs/shared";

import { buildCanvasViewAnalysis } from "./canvasAnalysis.js";

export interface CanvasAnalysisRequest {
  snapshot: GraphSnapshot;
  workspaceRoot: string;
  projectId?: string;
  relativePath: string;
  label?: string;
  nodeKind?: string;
}

type ScopeInput = Pick<CanvasAnalysisRequest, "projectId" | "relativePath" | "label" | "nodeKind">;

type CachedCanvasAnalysis = {
  analysis: CanvasViewAnalysis;
  snapshotGeneratedAt: number;
};

const IDLE_PROGRESS: Omit<CanvasBuildProgress, "scopeKey"> = {
  phase: "idle",
  progress: 0,
  message: "Canvas job has not started",
  cached: false,
  updatedAt: Date.now(),
};

function normalizeScopeValue(value?: string): string {
  return value?.trim() ?? "";
}

export class CanvasJobService {
  private readonly cache = new Map<string, CachedCanvasAnalysis>();
  private readonly progressByScope = new Map<string, CanvasBuildProgress>();
  private readonly inFlight = new Map<string, Promise<CanvasViewResponse>>();

  getScopeKey(input: ScopeInput): string {
    return [
      normalizeScopeValue(input.projectId) || "workspace",
      normalizeScopeValue(input.relativePath) || ".",
      normalizeScopeValue(input.label) || "-",
      normalizeScopeValue(input.nodeKind) || "directory",
    ].join("::");
  }

  getProgress(input: ScopeInput): CanvasBuildProgress {
    const scopeKey = this.getScopeKey(input);

    return (
      this.progressByScope.get(scopeKey) ?? {
        scopeKey,
        ...IDLE_PROGRESS,
      }
    );
  }

  async build(input: CanvasAnalysisRequest): Promise<CanvasViewResponse> {
    const scopeKey = this.getScopeKey(input);
    const cached = this.cache.get(scopeKey);

    if (cached && cached.snapshotGeneratedAt === input.snapshot.generatedAt) {
      const readyProgress: CanvasBuildProgress = {
        scopeKey,
        phase: "ready",
        progress: 100,
        message: "Canvas analysis loaded from cache",
        cached: true,
        updatedAt: Date.now(),
      };

      this.progressByScope.set(scopeKey, readyProgress);

      return {
        analysis: cached.analysis,
        progress: readyProgress,
      };
    }

    const existing = this.inFlight.get(scopeKey);
    if (existing) {
      return existing;
    }

    this.setProgress(scopeKey, {
      phase: "building",
      progress: 6,
      message: "Preparing canvas scope",
      cached: false,
    });

    const job = this.runBuild(scopeKey, input);
    this.inFlight.set(scopeKey, job);

    try {
      return await job;
    } finally {
      this.inFlight.delete(scopeKey);
    }
  }

  private async runBuild(scopeKey: string, input: CanvasAnalysisRequest): Promise<CanvasViewResponse> {
    try {
      this.setProgress(scopeKey, {
        phase: "building",
        progress: 22,
        message: "Collecting scoped files",
        cached: false,
      });

      this.setProgress(scopeKey, {
        phase: "building",
        progress: 48,
        message: "Analyzing imports and semantic links",
        cached: false,
      });

      const analysis = await buildCanvasViewAnalysis({
        snapshot: input.snapshot,
        workspaceRoot: input.workspaceRoot,
        projectId: input.projectId,
        relativePath: input.relativePath,
        label: input.label,
        nodeKind: input.nodeKind,
      });

      this.setProgress(scopeKey, {
        phase: "building",
        progress: 84,
        message: "Arranging canvas cards and edges",
        cached: false,
      });

      this.cache.set(scopeKey, {
        analysis,
        snapshotGeneratedAt: input.snapshot.generatedAt,
      });

      const readyProgress: CanvasBuildProgress = {
        scopeKey,
        phase: "ready",
        progress: 100,
        message:
          analysis.cards.length > 120
            ? "Canvas cached and ready for fast loading"
            : "Canvas analysis ready",
        cached: false,
        updatedAt: Date.now(),
      };

      this.progressByScope.set(scopeKey, readyProgress);

      return {
        analysis,
        progress: readyProgress,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to build canvas analysis";

      this.progressByScope.set(scopeKey, {
        scopeKey,
        phase: "error",
        progress: 100,
        message,
        cached: false,
        updatedAt: Date.now(),
      });

      throw error;
    }
  }

  private setProgress(
    scopeKey: string,
    progress: Omit<CanvasBuildProgress, "scopeKey" | "updatedAt">,
  ): void {
    const previous = this.progressByScope.get(scopeKey);

    this.progressByScope.set(scopeKey, {
      scopeKey,
      phase: progress.phase,
      progress: Math.max(previous?.progress ?? 0, progress.progress),
      message: progress.message,
      cached: progress.cached,
      updatedAt: Date.now(),
    });
  }
}
