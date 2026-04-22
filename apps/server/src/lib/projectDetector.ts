import * as path from "node:path";

import fg from "fast-glob";

import { PROJECT_MARKERS, type WorkspaceProject } from "@wgs/shared";

import {
  collectTags,
  computeProjectScore,
  createIgnoreMatcher,
  createProjectId,
  inferProjectType,
  safeStat,
  toAbsolutePath,
  toRelativePath,
} from "./utils.js";

export async function detectProjects(workspaceRoot: string): Promise<WorkspaceProject[]> {
  const root = toAbsolutePath(workspaceRoot);
  const matcher = createIgnoreMatcher();
  const pattern = PROJECT_MARKERS.length > 0 ? `**/{${PROJECT_MARKERS.join(",")}}` : "**/*";

  const markerFiles = await fg(pattern, {
    cwd: root,
    absolute: true,
    onlyFiles: true,
    dot: true,
    unique: true,
    suppressErrors: true,
  });

  const byProjectRoot = new Map<string, Set<string>>();

  for (const markerFile of markerFiles) {
    const absoluteMarker = toAbsolutePath(markerFile);
    const relativeMarker = toRelativePath(root, absoluteMarker);

    if (matcher.ignores(relativeMarker)) {
      continue;
    }

    const projectRoot = toAbsolutePath(path.dirname(absoluteMarker));
    const manifestName = path.basename(absoluteMarker);
    const manifests = byProjectRoot.get(projectRoot) ?? new Set<string>();

    manifests.add(manifestName);
    byProjectRoot.set(projectRoot, manifests);
  }

  const projects: WorkspaceProject[] = [];

  for (const [projectRoot, manifestsSet] of byProjectRoot.entries()) {
    const manifests = [...manifestsSet].sort();
    const relativePath = toRelativePath(root, projectRoot);

    const projectFiles = await fg("**/*", {
      cwd: projectRoot,
      absolute: true,
      onlyFiles: true,
      dot: true,
      unique: true,
      suppressErrors: true,
    });

    let fileCount = 0;
    let lastModifiedAt = 0;

    for (const filePath of projectFiles) {
      const relativeFile = toRelativePath(root, filePath);

      if (matcher.ignores(relativeFile)) {
        continue;
      }

      const stat = await safeStat(filePath);
      if (!stat?.isFile()) {
        continue;
      }

      fileCount += 1;
      if (stat.mtimeMs > lastModifiedAt) {
        lastModifiedAt = stat.mtimeMs;
      }
    }

    const rootStat = await safeStat(projectRoot);
    if (rootStat && rootStat.mtimeMs > lastModifiedAt) {
      lastModifiedAt = rootStat.mtimeMs;
    }

    const score = computeProjectScore(lastModifiedAt || Date.now(), fileCount, 0);

    projects.push({
      id: createProjectId(relativePath),
      name: path.basename(projectRoot) || relativePath,
      rootPath: projectRoot,
      relativePath,
      type: inferProjectType(manifests),
      manifests,
      score,
      isActive: score >= 60,
      lastModifiedAt: Math.round(lastModifiedAt || Date.now()),
      fileCount,
      tags: collectTags(relativePath, manifests),
    });
  }

  projects.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }

    return a.relativePath.localeCompare(b.relativePath);
  });

  return projects;
}