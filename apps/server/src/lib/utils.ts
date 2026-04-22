import * as fs from "node:fs/promises";
import * as path from "node:path";

import ignore, { type Ignore } from "ignore";

import { DEFAULT_IGNORES, type ProjectType } from "@wgs/shared";

const TEXT_FILE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
  ".txt",
  ".md",
  ".mdx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".php",
  ".cs",
  ".csproj",
  ".sln",
  ".xml",
  ".gradle",
  ".toml",
  ".yml",
  ".yaml",
]);

const IMPORT_ANALYSIS_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".php",
]);

export function normalizePath(value: string): string {
  return value.replace(/\\/g, "/");
}

export function toAbsolutePath(value: string): string {
  return normalizePath(path.resolve(value));
}

export function toRelativePath(workspaceRoot: string, targetPath: string): string {
  const relative = normalizePath(path.relative(workspaceRoot, targetPath));
  return relative === "" ? "." : relative;
}

export function createProjectId(relativePath: string): string {
  return `project:${relativePath}`;
}

export function createFileNodeId(relativePath: string): string {
  return `file:${relativePath}`;
}

export function createEdgeId(kind: string, source: string, target: string): string {
  return `${kind}:${source}->${target}`;
}

export function createIgnoreMatcher(): Ignore {
  const matcher = (ignore as unknown as () => Ignore)();
  for (const pattern of DEFAULT_IGNORES) {
    const normalized = normalizeGlobLikePattern(pattern);
    matcher.add(normalized);
    if (normalized.endsWith("/**")) {
      matcher.add(normalized.slice(0, -3));
    }
  }
  return matcher;
}

function normalizeGlobLikePattern(pattern: string): string {
  return normalizePath(pattern)
    .replace(/^\*\*\//, "")
    .replace(/\/\*\*$/g, "/");
}

export function shouldIgnoreRelativePath(relativePath: string, matcher: Ignore): boolean {
  const normalized = normalizePath(relativePath).replace(/^\.\//, "");

  if (normalized === "." || normalized === "") {
    return false;
  }

  if (matcher.ignores(normalized)) {
    return true;
  }

  const segments = normalized.split("/");
  let current = "";

  for (const segment of segments) {
    current = current ? `${current}/${segment}` : segment;
    if (matcher.ignores(current) || matcher.ignores(`${current}/`)) {
      return true;
    }
  }

  return false;
}

export function shouldIgnoreAbsolutePath(workspaceRoot: string, targetPath: string, matcher: Ignore): boolean {
  return shouldIgnoreRelativePath(toRelativePath(workspaceRoot, targetPath), matcher);
}

export function getDepth(relativePath: string): number {
  if (relativePath === "." || relativePath === "") {
    return 0;
  }

  return normalizePath(relativePath).split("/").length;
}

export function getExtension(filePath: string): string {
  return path.extname(filePath).toLowerCase();
}

export function isTextLikeFile(filePath: string): boolean {
  const extension = getExtension(filePath);
  return extension === "" || TEXT_FILE_EXTENSIONS.has(extension);
}

export function isImportAnalyzableFile(filePath: string): boolean {
  return IMPORT_ANALYSIS_EXTENSIONS.has(getExtension(filePath));
}

export async function safeReadText(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

export async function safeReadJson(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    return JSON.parse(content) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function safeStat(targetPath: string): Promise<import("node:fs").Stats | null> {
  try {
    return await fs.stat(targetPath);
  } catch {
    return null;
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function scoreFromMtime(lastModifiedAt: number): number {
  const ageMs = Date.now() - lastModifiedAt;
  const hour = 1000 * 60 * 60;
  const day = hour * 24;

  if (ageMs <= hour * 6) {
    return 100;
  }
  if (ageMs <= day) {
    return 90;
  }
  if (ageMs <= day * 3) {
    return 75;
  }
  if (ageMs <= day * 7) {
    return 60;
  }
  if (ageMs <= day * 14) {
    return 40;
  }
  if (ageMs <= day * 30) {
    return 25;
  }

  return 10;
}

export function computeProjectScore(lastModifiedAt: number, fileCount: number, recentChangeCount: number): number {
  const recency = scoreFromMtime(lastModifiedAt);
  const sizeWeight = clamp(Math.round(Math.log10(Math.max(fileCount, 1)) * 12), 0, 20);
  const changeWeight = clamp(recentChangeCount * 6, 0, 30);

  return clamp(recency + sizeWeight + changeWeight, 0, 100);
}

export function inferProjectType(manifests: string[]): ProjectType {
  const names = manifests.map((value) => value.toLowerCase());

  if (names.includes("package.json")) {
    return "node";
  }
  if (names.includes("tsconfig.json")) {
    return "typescript";
  }
  if (names.includes("requirements.txt") || names.includes("pyproject.toml")) {
    return "python";
  }
  if (names.includes("cargo.toml")) {
    return "rust";
  }
  if (names.includes("go.mod")) {
    return "go";
  }
  if (names.includes("pom.xml") || names.includes("build.gradle")) {
    return "java";
  }
  if (names.some((name) => name.endsWith(".csproj") || name.endsWith(".sln"))) {
    return "dotnet";
  }
  if (names.includes("composer.json")) {
    return "php";
  }

  return "unknown";
}

export function collectTags(relativePath: string, manifests: string[]): string[] {
  const tags = new Set<string>();

  for (const manifest of manifests) {
    tags.add(manifest.replace(/^\*\./, "").replace(/\.[^.]+$/, "").toLowerCase());
  }

  const normalized = normalizePath(relativePath).toLowerCase();

  if (normalized.includes("/apps/") || normalized.startsWith("apps/")) {
    tags.add("app");
  }
  if (normalized.includes("/packages/") || normalized.startsWith("packages/")) {
    tags.add("package");
  }
  if (normalized.includes("server")) {
    tags.add("server");
  }
  if (normalized.includes("web")) {
    tags.add("web");
  }

  return [...tags].sort();
}

export function findOwningProjectId(
  absolutePath: string,
  projectRoots: Array<{ id: string; rootPath: string }>,
): string | undefined {
  const normalized = toAbsolutePath(absolutePath);

  return projectRoots
    .slice()
    .sort((a, b) => b.rootPath.length - a.rootPath.length)
    .find((project) => normalized === project.rootPath || normalized.startsWith(`${project.rootPath}/`))
    ?.id;
}

export function resolveRelativeImport(fromFilePath: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) {
    return null;
  }

  const basePath = path.resolve(path.dirname(fromFilePath), specifier);
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.js`,
    `${basePath}.jsx`,
    `${basePath}.mjs`,
    `${basePath}.cjs`,
    `${basePath}.mts`,
    `${basePath}.cts`,
    `${basePath}.py`,
    `${basePath}.rs`,
    `${basePath}.go`,
    `${basePath}.java`,
    `${basePath}.php`,
    path.join(basePath, "index.ts"),
    path.join(basePath, "index.tsx"),
    path.join(basePath, "index.js"),
    path.join(basePath, "index.jsx"),
    path.join(basePath, "index.mjs"),
    path.join(basePath, "index.cjs"),
  ];

  return candidates.map(toAbsolutePath).find((candidate) => isTextLikeFile(candidate)) ?? null;
}

export function extractImportSpecifiers(filePath: string, content: string): string[] {
  const extension = getExtension(filePath);
  const values = new Set<string>();

  if ([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"].includes(extension)) {
    const patterns = [
      /import\s+(?:[^"'`]+?\s+from\s+)?["'`]([^"'`]+)["'`]/g,
      /export\s+(?:[^"'`]+?\s+from\s+)?["'`]([^"'`]+)["'`]/g,
      /require\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
      /import\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
    ];

    for (const pattern of patterns) {
      let match: RegExpExecArray | null = pattern.exec(content);
      while (match) {
        values.add(match[1]);
        match = pattern.exec(content);
      }
    }
  }

  if (extension === ".py") {
    const pattern = /(?:from|import)\s+([.\w/]+)/g;
    let match: RegExpExecArray | null = pattern.exec(content);
    while (match) {
      values.add(match[1]);
      match = pattern.exec(content);
    }
  }

  if (extension === ".rs") {
    const pattern = /use\s+crate::([A-Za-z0-9_:]+)/g;
    let match: RegExpExecArray | null = pattern.exec(content);
    while (match) {
      values.add(`./${match[1].replace(/::/g, "/")}`);
      match = pattern.exec(content);
    }
  }

  if (extension === ".go") {
    const pattern = /import\s+(?:\w+\s+)?["`]([^"`]+)["`]/g;
    let match: RegExpExecArray | null = pattern.exec(content);
    while (match) {
      values.add(match[1]);
      match = pattern.exec(content);
    }
  }

  return [...values];
}

export function projectColor(type: ProjectType): string {
  switch (type) {
    case "node":
      return "#7dd3fc";
    case "typescript":
      return "#60a5fa";
    case "python":
      return "#fbbf24";
    case "rust":
      return "#fb923c";
    case "go":
      return "#22d3ee";
    case "dotnet":
      return "#c084fc";
    case "java":
      return "#f87171";
    case "php":
      return "#a78bfa";
    default:
      return "#94a3b8";
  }
}

export function fileColor(filePath: string): string {
  switch (getExtension(filePath)) {
    case ".ts":
    case ".tsx":
    case ".mts":
    case ".cts":
      return "#60a5fa";
    case ".js":
    case ".jsx":
    case ".mjs":
    case ".cjs":
      return "#facc15";
    case ".json":
    case ".toml":
    case ".yaml":
    case ".yml":
      return "#fb7185";
    case ".py":
      return "#fbbf24";
    case ".rs":
      return "#fb923c";
    case ".go":
      return "#22d3ee";
    case ".md":
    case ".mdx":
      return "#cbd5e1";
    default:
      return "#94a3b8";
  }
}
