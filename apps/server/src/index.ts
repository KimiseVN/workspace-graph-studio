import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import cors from "cors";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";

import type {
  CanvasExportSaveRequest,
  CanvasExportSaveResponse,
  FolderBrowserResponse,
  FolderPickerResponse,
  RealtimeMessage,
} from "@wgs/shared";

import { CanvasJobService } from "./lib/canvasJobService.js";
import { buildCanvasViewAnalysis } from "./lib/canvasAnalysis.js";
import { WorkspaceGraphService } from "./lib/workspaceGraphService.js";

const execFileAsync = promisify(execFile);

const port = Number(process.env.PORT ?? 8787);
const workspaceRoot = process.env.WGS_WORKSPACE_ROOT ?? "D:/ClaudeKIM/MYWORKSPACE";

const app = express();
app.use(cors());
app.use(express.json());

const service = new WorkspaceGraphService(workspaceRoot);
const canvasJobs = new CanvasJobService();

function parseCanvasScopeQuery(request: express.Request) {
  const relativePath =
    typeof request.query.relativePath === "string" ? request.query.relativePath.trim() : "";

  return {
    relativePath,
    projectId: typeof request.query.projectId === "string" ? request.query.projectId : undefined,
    label: typeof request.query.label === "string" ? request.query.label : undefined,
    nodeKind: typeof request.query.nodeKind === "string" ? request.query.nodeKind : undefined,
  };
}

function normalizeExportFileName(fileName: string): string {
  const trimmed = fileName.trim() || "canvas-view.md";
  const sanitized = trimmed.replace(/[<>:"/\\|?*\x00-\x1f]/g, "-").replace(/\s+/g, " ").trim();
  const withExtension = sanitized.toLowerCase().endsWith(".md") ? sanitized : `${sanitized}.md`;
  return withExtension || "canvas-view.md";
}

function normalizeFolderBrowserPath(inputPath: string): string {
  const trimmed = inputPath.trim().replace(/\\/g, "/");

  if (!trimmed) {
    return process.platform === "win32" ? workspaceRoot : "/";
  }

  if (/^[a-zA-Z]:$/.test(trimmed)) {
    return `${trimmed}/`;
  }

  return trimmed;
}

async function listWindowsRoots(): Promise<string[]> {
  const roots: string[] = [];

  for (let code = 67; code <= 90; code += 1) {
    const drive = `${String.fromCharCode(code)}:/`;

    try {
      const stats = await fs.stat(drive);

      if (stats.isDirectory()) {
        roots.push(drive);
      }
    } catch {
      continue;
    }
  }

  return roots;
}

async function browseFolders(targetPath?: string): Promise<FolderBrowserResponse> {
  const normalizedTarget = normalizeFolderBrowserPath(targetPath || service.getWorkspaceRoot());

  if (process.platform === "win32" && (!targetPath || normalizedTarget === "/")) {
    const roots = await listWindowsRoots();

    return {
      currentPath: "/",
      parentPath: null,
      entries: roots.map((root) => ({
        name: root.replace("/", ""),
        path: root,
      })),
    };
  }

  const resolvedPath = path.resolve(normalizedTarget);
  const stats = await fs.stat(resolvedPath);

  if (!stats.isDirectory()) {
    throw new Error("Selected path is not a directory");
  }

  const entries = await fs.readdir(resolvedPath, { withFileTypes: true });
  const directories = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({
      name: entry.name,
      path: path.join(resolvedPath, entry.name).replace(/\\/g, "/"),
    }))
    .sort((left, right) => left.name.localeCompare(right.name));

  const parsedPath = path.parse(resolvedPath);
  const parentPath =
    resolvedPath === parsedPath.root
      ? process.platform === "win32"
        ? "/"
        : null
      : path.dirname(resolvedPath).replace(/\\/g, "/");

  return {
    currentPath: resolvedPath.replace(/\\/g, "/"),
    parentPath,
    entries: directories,
  };
}

async function showFolderPicker(initialPath: string): Promise<FolderPickerResponse> {
  if (process.platform !== "win32") {
    return { selectedPath: initialPath };
  }

  const escapedInitialPath = initialPath.replace(/'/g, "''");

  const scripts = [
    [
      "$ErrorActionPreference = 'Stop'",
      "$shell = New-Object -ComObject Shell.Application",
      `$folder = $shell.BrowseForFolder(0, 'Select workspace folder', 0, '${escapedInitialPath}')`,
      "if ($folder -and $folder.Self -and $folder.Self.Path) { [Console]::Out.Write($folder.Self.Path) }",
    ].join("; "),
    [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -AssemblyName System.Windows.Forms",
      "[System.Windows.Forms.Application]::EnableVisualStyles()",
      "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
      `$dialog.SelectedPath = '${escapedInitialPath}'`,
      "$dialog.Description = 'Select workspace folder'",
      "$dialog.ShowNewFolderButton = $true",
      "$result = $dialog.ShowDialog()",
      "if ($result -eq [System.Windows.Forms.DialogResult]::OK -and $dialog.SelectedPath) { [Console]::Out.Write($dialog.SelectedPath) }",
    ].join("; "),
  ];

  for (const script of scripts) {
    try {
      const { stdout } = await execFileAsync(
        "powershell.exe",
        [
          "-NoProfile",
          "-STA",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          script,
        ],
        {
          timeout: 120000,
          windowsHide: false,
          maxBuffer: 1024 * 1024,
        },
      );

      const selectedPath = stdout.trim();

      return {
        selectedPath: selectedPath || null,
      };
    } catch {
      continue;
    }
  }

  return {
    selectedPath: null,
  };
}

app.get("/api/health", (_request, response) => {
  response.json({
    ok: true,
    phase: service.getPhase(),
    generatedAt: service.getSnapshot().generatedAt,
  });
});

app.get("/api/graph", (_request, response) => {
  response.json(service.getSnapshot());
});

app.get("/api/projects", (_request, response) => {
  response.json(service.getProjects());
});

app.get("/api/canvas-view", async (request, response) => {
  const scope = parseCanvasScopeQuery(request);

  if (!scope.relativePath) {
    response.status(400).json({
      error: "relativePath is required",
    });
    return;
  }

  try {
    const result = await canvasJobs.build({
      snapshot: service.getSnapshot(),
      workspaceRoot: service.getWorkspaceRoot(),
      ...scope,
    });

    response.json(result);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : "Failed to build canvas view analysis",
    });
  }
});

app.get("/api/canvas-view/progress", (request, response) => {
  const scope = parseCanvasScopeQuery(request);

  if (!scope.relativePath) {
    response.status(400).json({
      error: "relativePath is required",
    });
    return;
  }

  response.json(canvasJobs.getProgress(scope));
});

app.get("/api/canvas-view/export", async (request, response) => {
  const scope = parseCanvasScopeQuery(request);

  if (!scope.relativePath) {
    response.status(400).json({
      error: "relativePath is required",
    });
    return;
  }

  try {
    const analysis = await buildCanvasViewAnalysis({
      snapshot: service.getSnapshot(),
      workspaceRoot: service.getWorkspaceRoot(),
      ...scope,
    });

    response.setHeader("Content-Type", "text/markdown; charset=utf-8");
    response.setHeader("Content-Disposition", `attachment; filename="${analysis.exportFileName}"`);
    response.send(analysis.exportMarkdown);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : "Failed to export canvas view analysis",
    });
  }
});

app.post("/api/canvas-view/save", async (request, response) => {
  const body = request.body as Partial<CanvasExportSaveRequest> | undefined;
  const relativePath = typeof body?.relativePath === "string" ? body.relativePath.trim() : "";
  const saveDirectory = typeof body?.saveDirectory === "string" ? body.saveDirectory.trim() : "";
  const fileName = normalizeExportFileName(typeof body?.fileName === "string" ? body.fileName : "");

  if (!relativePath) {
    response.status(400).json({
      message: "relativePath is required",
    });
    return;
  }

  if (!saveDirectory) {
    response.status(400).json({
      message: "saveDirectory is required",
    });
    return;
  }

  try {
    const analysis = await buildCanvasViewAnalysis({
      snapshot: service.getSnapshot(),
      workspaceRoot: service.getWorkspaceRoot(),
      projectId: typeof body?.projectId === "string" ? body.projectId : undefined,
      relativePath,
      label: typeof body?.label === "string" ? body.label : undefined,
      nodeKind: typeof body?.nodeKind === "string" ? body.nodeKind : undefined,
    });

    await fs.mkdir(saveDirectory, { recursive: true });

    const filePath = path.join(saveDirectory, fileName);
    await fs.writeFile(filePath, analysis.exportMarkdown, "utf8");

    const payload: CanvasExportSaveResponse = {
      filePath,
      fileName,
      savedAt: Date.now(),
    };

    response.json(payload);
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : "Failed to save canvas markdown",
    });
  }
});

app.get("/api/settings", (_request, response) => {
  response.json({
    workspaceRoot: service.getWorkspaceRoot(),
    phase: service.getPhase(),
  });
});

app.get("/api/settings/browse-folders", async (request, response) => {
  try {
    const requestedPath =
      typeof request.query.path === "string" ? request.query.path.trim() : undefined;

    const result = await browseFolders(requestedPath);
    response.json(result);
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : "Failed to browse folders",
    });
  }
});

app.get("/api/settings/select-folder", async (_request, response) => {
  try {
    const result = await showFolderPicker(service.getWorkspaceRoot());
    response.json(result);
  } catch (error) {
    response.status(500).json({
      message: error instanceof Error ? error.message : "Failed to select folder",
    });
  }
});

async function updateWorkspaceSettings(request: express.Request, response: express.Response) {
  const workspaceRoot =
    typeof request.body?.workspaceRoot === "string" ? request.body.workspaceRoot.trim() : "";

  if (!workspaceRoot) {
    response.status(400).json({
      message: "workspaceRoot is required",
    });
    return;
  }

  try {
    await service.setWorkspaceRoot(workspaceRoot);

    response.json({
      workspaceRoot: service.getWorkspaceRoot(),
      phase: service.getPhase(),
      snapshot: service.getSnapshot(),
      projects: service.getProjects(),
    });
  } catch (error) {
    response.status(400).json({
      message: error instanceof Error ? error.message : "Failed to update workspace path",
    });
  }
}

app.put("/api/settings", updateWorkspaceSettings);
app.post("/api/settings", updateWorkspaceSettings);

const server = http.createServer(app);

const wss = new WebSocketServer({
  server,
  path: "/ws",
});

function send(socket: WebSocket, message: RealtimeMessage): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function broadcast(message: RealtimeMessage): void {
  for (const client of wss.clients) {
    send(client as WebSocket, message);
  }
}

const unsubscribe = service.subscribe((message) => {
  broadcast(message);
});

wss.on("connection", (socket) => {
  send(socket, {
    type: "snapshot:full",
    payload: service.getSnapshot(),
  });

  send(socket, {
    type: "project:activity",
    payload: service.getProjects(),
  });

  send(socket, {
    type: "scan:status",
    payload: {
      phase: service.getPhase(),
      message: "Client connected",
      updatedAt: Date.now(),
    },
  });
});

server.listen(port, () => {
  console.log(`[wgs/server] listening on http://localhost:${port}`);
  console.log(`[wgs/server] workspace root: ${workspaceRoot}`);
});

void service.initialize().catch((error) => {
  console.error("[wgs/server] initialization failed", error);
});

async function shutdown(): Promise<void> {
  unsubscribe();
  await service.close();
  wss.close();
  server.close();
}

process.on("SIGINT", () => {
  void shutdown().finally(() => process.exit(0));
});

process.on("SIGTERM", () => {
  void shutdown().finally(() => process.exit(0));
});
