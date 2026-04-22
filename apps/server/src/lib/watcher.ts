import chokidar from "chokidar";
import fg from "fast-glob";

import type { ChangeEvent } from "@wgs/shared";

import {
  createIgnoreMatcher,
  getExtension,
  isTextLikeFile,
  safeReadText,
  shouldIgnoreRelativePath,
  toAbsolutePath,
  toRelativePath,
} from "./utils.js";

type CreateWorkspaceWatcherArgs = {
  workspaceRoot: string;
  onChange: (event: ChangeEvent) => void;
};

const MAX_CHANGE_CONTENT_LENGTH = 50000;

function serializeTextContent(content: string | null): {
  value: string | null;
  truncated: boolean;
} {
  if (typeof content !== "string") {
    return {
      value: content,
      truncated: false,
    };
  }

  if (content.length <= MAX_CHANGE_CONTENT_LENGTH) {
    return {
      value: content,
      truncated: false,
    };
  }

  return {
    value: content.slice(0, MAX_CHANGE_CONTENT_LENGTH),
    truncated: true,
  };
}

export function createWorkspaceWatcher(args: CreateWorkspaceWatcherArgs): { close(): Promise<void> } {
  const workspaceRoot = toAbsolutePath(args.workspaceRoot);
  const matcher = createIgnoreMatcher();
  const textSnapshotByPath = new Map<string, string | null>();

  const watcher = chokidar.watch(workspaceRoot, {
    persistent: true,
    ignoreInitial: true,
    awaitWriteFinish: {
      stabilityThreshold: 200,
      pollInterval: 50,
    },
    ignored: (targetPath) => {
      const relativePath = toRelativePath(workspaceRoot, String(targetPath));
      return shouldIgnoreRelativePath(relativePath, matcher);
    },
  });

  const primeTextSnapshots = async (): Promise<void> => {
    const files = await fg("**/*", {
      cwd: workspaceRoot,
      absolute: true,
      onlyFiles: true,
      dot: true,
      unique: true,
      suppressErrors: true,
    });

    await Promise.all(
      files.map(async (targetPath) => {
        const absolutePath = toAbsolutePath(targetPath);
        const relativePath = toRelativePath(workspaceRoot, absolutePath);

        if (shouldIgnoreRelativePath(relativePath, matcher) || !isTextLikeFile(absolutePath)) {
          return;
        }

        textSnapshotByPath.set(absolutePath, await safeReadText(absolutePath));
      }),
    );
  };

  const emit = async (type: ChangeEvent["type"], targetPath: string): Promise<void> => {
    const absolutePath = toAbsolutePath(targetPath);
    const relativePath = toRelativePath(workspaceRoot, absolutePath);

    if (shouldIgnoreRelativePath(relativePath, matcher)) {
      return;
    }

    const isTextContent = type !== "addDir" && type !== "unlinkDir" && isTextLikeFile(absolutePath);
    const previousRaw = isTextContent ? (textSnapshotByPath.get(absolutePath) ?? null) : null;
    const currentRaw =
      isTextContent && type !== "unlink"
        ? await safeReadText(absolutePath)
        : null;

    if (isTextContent) {
      if (type === "unlink") {
        textSnapshotByPath.delete(absolutePath);
      } else {
        textSnapshotByPath.set(absolutePath, currentRaw);
      }
    }

    const previousContent = serializeTextContent(previousRaw);
    const currentContent = serializeTextContent(currentRaw);

    args.onChange({
      id: `${type}:${relativePath}:${Date.now()}`,
      type,
      path: absolutePath,
      relativePath,
      extension: getExtension(absolutePath),
      isTextContent,
      previousContent: previousContent.value,
      currentContent: currentContent.value,
      contentTruncated: previousContent.truncated || currentContent.truncated,
      timestamp: Date.now(),
    });
  };

  void primeTextSnapshots();

  watcher.on("add", (targetPath) => {
    void emit("add", targetPath);
  });
  watcher.on("change", (targetPath) => {
    void emit("change", targetPath);
  });
  watcher.on("unlink", (targetPath) => {
    void emit("unlink", targetPath);
  });
  watcher.on("addDir", (targetPath) => {
    void emit("addDir", targetPath);
  });
  watcher.on("unlinkDir", (targetPath) => {
    void emit("unlinkDir", targetPath);
  });

  return {
    close: () => watcher.close(),
  };
}
