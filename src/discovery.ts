import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { PrismaClientLike, ResolveClientOptions, ResolvedPrismaBinding } from "./types";

const SEARCH_BASES = ["src/db", "src/prisma", "src/lib/prisma", "prisma/client", "db", "prisma"];
const EXTENSIONS = [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"];
const DISCOVERY_IGNORE_DIRS = new Set([
  ".git",
  ".next",
  ".nuxt",
  ".turbo",
  ".yarn",
  "node_modules",
  "dist",
  "build",
  "coverage"
]);
const ALIAS_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];

let tsLoaderRegistered = false;
let tsPathAliasesInitialized = false;
let tsPathAliasResolver: TsPathAliasResolver | null = null;

type TsPathAliasResolver = (request: string) => string | null;
type AliasMapping =
  | {
      kind: "exact";
      key: string;
      targets: string[];
    }
  | {
      kind: "wildcard";
      prefix: string;
      suffix: string;
      targets: string[];
    };

export class ClientResolutionError extends Error {
  constructor(cwd: string) {
    super(
      [
        `Could not resolve a Prisma Client in ${cwd}.`,
        "Suggestions:",
        "- Install @prisma/client",
        "- Run prisma generate",
        "- Use --client path/to/db.ts"
      ].join("\n")
    );
    this.name = "ClientResolutionError";
  }
}

export async function resolvePrismaBinding(options: ResolveClientOptions): Promise<ResolvedPrismaBinding> {
  if (options.databaseUrl) {
    return resolveFromDatabaseUrl(options.cwd, options.databaseUrl);
  }

  if (options.explicitClientPath) {
    const absolutePath = path.resolve(options.cwd, options.explicitClientPath);
    return resolveFromModulePath(options.cwd, absolutePath);
  }

  const fromPackage = await tryResolveFromPrismaPackage(options.cwd);
  if (fromPackage) {
    return fromPackage;
  }

  for (const candidate of getClientCandidates(options.cwd)) {
    const binding = await tryResolveFromCandidate(options.cwd, candidate);
    if (binding) {
      return binding;
    }
  }

  for (const candidate of discoverClientCandidates(options.cwd)) {
    const binding = await tryResolveFromCandidate(options.cwd, candidate);
    if (binding) {
      return binding;
    }
  }

  throw new ClientResolutionError(options.cwd);
}

async function tryResolveFromPrismaPackage(cwd: string): Promise<ResolvedPrismaBinding | null> {
  const requireFromCwd = createRequire(path.join(cwd, "package.json"));
  let resolvedPath: string;
  try {
    resolvedPath = requireFromCwd.resolve("@prisma/client");
  } catch {
    return null;
  }

  let moduleValue: unknown;
  try {
    moduleValue = await loadModule(requireFromCwd, resolvedPath);
  } catch {
    return null;
  }

  let resolved: { db: PrismaClientLike | null; Prisma?: Record<string, unknown> };
  try {
    resolved = await resolveModuleExports(moduleValue);
  } catch {
    return null;
  }

  if (!resolved.db) {
    return null;
  }

  return {
    db: resolved.db,
    Prisma: resolved.Prisma,
    source: "@prisma/client",
    reload: async () => {
      const refreshed = await tryResolveFromPrismaPackage(cwd);
      if (!refreshed) {
        throw new ClientResolutionError(cwd);
      }
      return refreshed;
    }
  };
}

async function resolveFromModulePath(cwd: string, modulePath: string): Promise<ResolvedPrismaBinding> {
  const requireFromCwd = createRequire(path.join(cwd, "package.json"));
  const moduleValue = await loadModuleFromFile(requireFromCwd, modulePath);
  const resolved = await resolveModuleExports(moduleValue);

  if (!resolved.db) {
    throw new Error(`No Prisma client export found in ${modulePath}`);
  }

  return {
    db: resolved.db,
    Prisma: resolved.Prisma,
    source: modulePath,
    reload: async () => resolveFromModulePath(cwd, modulePath)
  };
}

async function resolveFromDatabaseUrl(cwd: string, databaseUrl: string): Promise<ResolvedPrismaBinding> {
  const requireFromCwd = createRequire(path.join(cwd, "package.json"));
  let resolvedPath: string;

  try {
    resolvedPath = requireFromCwd.resolve("@prisma/client");
  } catch {
    throw new ClientResolutionError(cwd);
  }

  const moduleValue = await loadModule(requireFromCwd, resolvedPath);
  const moduleRecord = normalizeModuleRecord(moduleValue);
  const Prisma = asObject(moduleRecord.Prisma);
  const PrismaClient = moduleRecord.PrismaClient;

  if (typeof PrismaClient !== "function") {
    throw new Error("Could not find PrismaClient constructor in @prisma/client");
  }

  const db = instantiateClientWithDatabaseUrl(
    PrismaClient as new (options?: Record<string, unknown>) => PrismaClientLike,
    databaseUrl
  );
  if (!db) {
    throw new Error("Could not create PrismaClient from --db value");
  }

  return {
    db,
    Prisma,
    source: "@prisma/client (--db)",
    reload: async () => resolveFromDatabaseUrl(cwd, databaseUrl)
  };
}

function getClientCandidates(cwd: string): string[] {
  const candidates: string[] = [];
  for (const base of SEARCH_BASES) {
    for (const extension of EXTENSIONS) {
      candidates.push(path.join(cwd, `${base}${extension}`));
    }
  }
  return candidates;
}

function discoverClientCandidates(cwd: string): string[] {
  const sourceFiles = listSourceFiles(cwd);
  const ranked: Array<{ filePath: string; score: number }> = [];

  for (const filePath of sourceFiles) {
    const content = safeReadTextFile(filePath);
    if (!content) {
      continue;
    }

    let score = 0;
    if (/\bnew\s+PrismaClient\s*\(/.test(content)) {
      score += 100;
    }
    if (/from\s*["']@prisma\/client["']/.test(content)) {
      score += 80;
    }
    if (/\bexport\s+(const|let|var)\s+(db|prisma|client)\b/.test(content)) {
      score += 60;
    }
    if (/\bexport\s+default\b/.test(content)) {
      score += 20;
    }
    if (/\bPrismaClient\b/.test(content)) {
      score += 15;
    }

    if (score > 0) {
      ranked.push({ filePath, score });
    }
  }

  ranked.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.filePath.localeCompare(b.filePath);
  });

  return ranked.map((entry) => entry.filePath);
}

async function resolveModuleExports(moduleValue: unknown): Promise<{
  db: PrismaClientLike | null;
  Prisma?: Record<string, unknown>;
}> {
  const moduleRecord = normalizeModuleRecord(moduleValue);

  const directCandidates = [moduleRecord.default, moduleRecord.db, moduleRecord.prisma, moduleRecord.client];
  for (const candidate of directCandidates) {
    if (isClientLike(candidate)) {
      return { db: candidate, Prisma: asObject(moduleRecord.Prisma) };
    }
  }

  const constructorCandidates = [moduleRecord.PrismaClient, moduleRecord.default];
  for (const candidate of constructorCandidates) {
    if (typeof candidate === "function") {
      const instance = instantiateClient(candidate as new () => PrismaClientLike);
      if (instance) {
        return { db: instance, Prisma: asObject(moduleRecord.Prisma) };
      }
    }
  }

  return { db: null, Prisma: asObject(moduleRecord.Prisma) };
}

function instantiateClient(ctor: new () => PrismaClientLike): PrismaClientLike | null {
  try {
    const instance = new ctor();
    return isClientLike(instance) ? instance : null;
  } catch {
    return null;
  }
}

function instantiateClientWithDatabaseUrl(
  ctor: new (options?: Record<string, unknown>) => PrismaClientLike,
  databaseUrl: string
): PrismaClientLike | null {
  process.env.DATABASE_URL = databaseUrl;

  const constructorOptions: Array<Record<string, unknown> | undefined> = [
    { datasourceUrl: databaseUrl },
    { datasources: { db: { url: databaseUrl } } },
    undefined
  ];

  for (const options of constructorOptions) {
    try {
      const instance = new ctor(options);
      if (isClientLike(instance)) {
        return instance;
      }
    } catch {
      // Continue trying alternate constructor options.
    }
  }

  return null;
}

function normalizeModuleRecord(moduleValue: unknown): Record<string, unknown> {
  if (moduleValue && typeof moduleValue === "object") {
    return moduleValue as Record<string, unknown>;
  }

  return { default: moduleValue };
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === "object") {
    return value as Record<string, unknown>;
  }
  return undefined;
}

function isClientLike(value: unknown): value is PrismaClientLike {
  if (!value || typeof value !== "object") {
    return false;
  }

  const record = value as Record<string, unknown>;
  const hasLifecycle =
    typeof record.$connect === "function" ||
    typeof record.$disconnect === "function" ||
    typeof record.$use === "function";

  const hasDelegate = Object.values(record).some((entry) => {
    if (!entry || typeof entry !== "object") {
      return false;
    }
    const delegate = entry as Record<string, unknown>;
    return ["findFirst", "findMany", "findUnique", "create", "update", "delete"].some(
      (key) => typeof delegate[key] === "function"
    );
  });

  return hasLifecycle || hasDelegate;
}

async function loadModuleFromFile(requireFromCwd: NodeRequire, modulePath: string): Promise<unknown> {
  registerTsPathAliases(path.dirname(requireFromCwd.resolve("./package.json")), modulePath);

  if (isTypeScriptModule(modulePath)) {
    await registerTsLoader();
  }

  try {
    return requireFromCwd(modulePath);
  } catch (error) {
    if (!isRequireEsmError(error)) {
      throw error;
    }
    return import(pathToFileURL(modulePath).href);
  }
}

async function loadModule(requireFromCwd: NodeRequire, moduleSpecifier: string): Promise<unknown> {
  try {
    return requireFromCwd(moduleSpecifier);
  } catch (error) {
    if (!isRequireEsmError(error)) {
      throw error;
    }
    return import(pathToFileURL(moduleSpecifier).href);
  }
}

function isTypeScriptModule(filePath: string): boolean {
  return [".ts", ".mts", ".cts", ".tsx"].includes(path.extname(filePath));
}

async function registerTsLoader(): Promise<void> {
  if (tsLoaderRegistered) {
    return;
  }

  const mod = await import("esbuild-register/dist/node");
  mod.register({ target: "node18", format: "cjs" });
  tsLoaderRegistered = true;
}

function isRequireEsmError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = (error as { code?: string }).code;
  return code === "ERR_REQUIRE_ESM";
}

async function tryResolveFromCandidate(cwd: string, candidate: string): Promise<ResolvedPrismaBinding | null> {
  if (!fs.existsSync(candidate)) {
    return null;
  }

  try {
    return await resolveFromModulePath(cwd, candidate);
  } catch {
    return null;
  }
}

function listSourceFiles(root: string): string[] {
  const results: string[] = [];
  walkDirectory(root, results);
  return results;
}

function walkDirectory(dirPath: string, results: string[]): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const absolutePath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (!DISCOVERY_IGNORE_DIRS.has(entry.name)) {
        walkDirectory(absolutePath, results);
      }
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }

    if (EXTENSIONS.includes(path.extname(entry.name))) {
      results.push(absolutePath);
    }
  }
}

function safeReadTextFile(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function registerTsPathAliases(cwd: string, modulePath: string): void {
  const resolver = createTsPathAliasResolver(cwd, modulePath);
  if (!resolver) {
    return;
  }

  tsPathAliasResolver = resolver;
  if (tsPathAliasesInitialized) {
    return;
  }

  const requireFromHere = createRequire(import.meta.url);
  const nodeModule = requireFromHere("module") as {
    _resolveFilename: (
      request: string,
      parent: { filename?: string } | null | undefined,
      isMain?: boolean,
      options?: unknown
    ) => string;
  };

  const originalResolveFilename = nodeModule._resolveFilename.bind(nodeModule);
  nodeModule._resolveFilename = (
    request: string,
    parent: { filename?: string } | null | undefined,
    isMain?: boolean,
    options?: unknown
  ): string => {
    if (!tsPathAliasResolver || !shouldTryAliasResolution(request)) {
      return originalResolveFilename(request, parent, isMain, options);
    }

    const mappedRequest = tsPathAliasResolver(request);
    if (!mappedRequest) {
      return originalResolveFilename(request, parent, isMain, options);
    }

    try {
      return originalResolveFilename(mappedRequest, parent, isMain, options);
    } catch {
      return originalResolveFilename(request, parent, isMain, options);
    }
  };

  tsPathAliasesInitialized = true;
}

function shouldTryAliasResolution(request: string): boolean {
  if (request.startsWith("node:")) {
    return false;
  }
  if (request.startsWith(".") || request.startsWith("/") || request.startsWith("file:")) {
    return false;
  }
  return !/^[a-zA-Z]+:/.test(request);
}

function createTsPathAliasResolver(cwd: string, modulePath: string): TsPathAliasResolver | null {
  const configPath = findTsConfigPath(cwd, modulePath);
  if (!configPath) {
    return null;
  }

  const config = readTsConfig(configPath);
  const compilerOptions = asObject(config.compilerOptions);
  if (!compilerOptions) {
    return null;
  }
  const paths = asObject(compilerOptions.paths);
  if (!paths) {
    return null;
  }

  const baseUrlValue = compilerOptions.baseUrl;
  const baseDir = path.resolve(path.dirname(configPath), typeof baseUrlValue === "string" ? baseUrlValue : ".");
  const mappings = parseAliasMappings(paths);
  if (mappings.length === 0) {
    return null;
  }

  return (request: string): string | null => {
    for (const mapping of mappings) {
      if (mapping.kind === "exact") {
        if (request !== mapping.key) {
          continue;
        }

        const resolved = resolveAliasTargetCandidates(baseDir, mapping.targets, null);
        if (resolved) {
          return resolved;
        }
        continue;
      }

      if (!request.startsWith(mapping.prefix) || !request.endsWith(mapping.suffix)) {
        continue;
      }

      const wildcardValue = request.slice(mapping.prefix.length, request.length - mapping.suffix.length);
      const resolved = resolveAliasTargetCandidates(baseDir, mapping.targets, wildcardValue);
      if (resolved) {
        return resolved;
      }
    }

    return null;
  };
}

function findTsConfigPath(cwd: string, modulePath: string): string | null {
  const preferred = findConfigUpwards(path.dirname(modulePath), cwd);
  if (preferred) {
    return preferred;
  }
  return findConfigUpwards(cwd);
}

function findConfigUpwards(startDir: string, stopAtDir?: string): string | null {
  let currentDir = path.resolve(startDir);
  const stopAt = stopAtDir ? path.resolve(stopAtDir) : null;

  while (true) {
    const directCandidates = [path.join(currentDir, "tsconfig.json"), path.join(currentDir, "jsconfig.json")];
    for (const candidate of directCandidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    if (stopAt && currentDir === stopAt) {
      return null;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }
    currentDir = parentDir;
  }
}

function readTsConfig(configPath: string): Record<string, unknown> {
  return readTsConfigWithExtends(configPath, new Set<string>());
}

function readTsConfigWithExtends(configPath: string, seen: Set<string>): Record<string, unknown> {
  const normalizedPath = path.normalize(configPath);
  if (seen.has(normalizedPath)) {
    return {};
  }
  seen.add(normalizedPath);

  const raw = safeReadTextFile(configPath);
  if (!raw) {
    return {};
  }

  const stripped = stripJsonComments(raw).replace(/,\s*([}\]])/g, "$1");
  try {
    const parsed = JSON.parse(stripped);
    if (!parsed || typeof parsed !== "object") {
      return {};
    }

    const current = parsed as Record<string, unknown>;
    const extendsValue = current.extends;
    if (typeof extendsValue !== "string") {
      return current;
    }

    const extendedPath = resolveTsConfigExtends(configPath, extendsValue);
    if (!extendedPath) {
      return current;
    }

    const base = readTsConfigWithExtends(extendedPath, seen);
    return mergeTsConfig(base, current);
  } catch {
    return {};
  }
}

function stripJsonComments(content: string): string {
  const input = content.replace(/^\uFEFF/, "");
  let result = "";
  let i = 0;
  let inString = false;
  let quoteChar = "";
  let escaping = false;

  while (i < input.length) {
    const char = input[i];
    const next = input[i + 1];

    if (inString) {
      result += char;
      if (escaping) {
        escaping = false;
      } else if (char === "\\") {
        escaping = true;
      } else if (char === quoteChar) {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      inString = true;
      quoteChar = char;
      result += char;
      i += 1;
      continue;
    }

    if (char === "/" && next === "/") {
      i += 2;
      while (i < input.length && input[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    if (char === "/" && next === "*") {
      i += 2;
      while (i < input.length && !(input[i] === "*" && input[i + 1] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    result += char;
    i += 1;
  }

  return result;
}

function parseAliasMappings(paths: Record<string, unknown>): AliasMapping[] {
  const mappings: AliasMapping[] = [];

  for (const [key, value] of Object.entries(paths)) {
    if (!Array.isArray(value)) {
      continue;
    }

    const targets = value.filter((entry): entry is string => typeof entry === "string");
    if (targets.length === 0) {
      continue;
    }

    const wildcardIndex = key.indexOf("*");
    if (wildcardIndex >= 0) {
      mappings.push({
        kind: "wildcard",
        prefix: key.slice(0, wildcardIndex),
        suffix: key.slice(wildcardIndex + 1),
        targets
      });
      continue;
    }

    mappings.push({
      kind: "exact",
      key,
      targets
    });
  }

  return mappings;
}

function resolveAliasTargetCandidates(baseDir: string, targets: string[], wildcardValue: string | null): string | null {
  for (const target of targets) {
    const mapped = wildcardValue === null ? target : target.replace(/\*/g, wildcardValue);
    const absolute = path.resolve(baseDir, mapped);
    const resolved = resolveExistingPath(absolute);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

function resolveExistingPath(absolutePath: string): string | null {
  if (fs.existsSync(absolutePath)) {
    return absolutePath;
  }

  for (const extension of ALIAS_EXTENSIONS) {
    const withExtension = `${absolutePath}${extension}`;
    if (fs.existsSync(withExtension)) {
      return withExtension;
    }
  }

  for (const extension of ALIAS_EXTENSIONS) {
    const indexPath = path.join(absolutePath, `index${extension}`);
    if (fs.existsSync(indexPath)) {
      return indexPath;
    }
  }

  return null;
}

function resolveTsConfigExtends(configPath: string, extendsValue: string): string | null {
  const configDir = path.dirname(configPath);
  const pathCandidates: string[] = [];

  if (extendsValue.startsWith(".") || path.isAbsolute(extendsValue)) {
    pathCandidates.push(path.resolve(configDir, extendsValue));
  } else {
    try {
      const requireFromConfig = createRequire(path.join(configDir, "package.json"));
      pathCandidates.push(requireFromConfig.resolve(extendsValue));
    } catch {
      // Continue trying path-based candidates below.
    }
    pathCandidates.push(path.resolve(configDir, extendsValue));
  }

  for (const candidate of pathCandidates) {
    const resolved = resolveTsConfigFile(candidate);
    if (resolved) {
      return resolved;
    }
  }

  return null;
}

function resolveTsConfigFile(candidatePath: string): string | null {
  if (fs.existsSync(candidatePath) && fs.statSync(candidatePath).isFile()) {
    return candidatePath;
  }

  const withJson = `${candidatePath}.json`;
  if (fs.existsSync(withJson) && fs.statSync(withJson).isFile()) {
    return withJson;
  }

  const indexJson = path.join(candidatePath, "tsconfig.json");
  if (fs.existsSync(indexJson) && fs.statSync(indexJson).isFile()) {
    return indexJson;
  }

  return null;
}

function mergeTsConfig(base: Record<string, unknown>, current: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base, ...current };
  const baseCompiler = asObject(base.compilerOptions);
  const currentCompiler = asObject(current.compilerOptions);

  if (baseCompiler || currentCompiler) {
    merged.compilerOptions = mergeCompilerOptions(baseCompiler ?? {}, currentCompiler ?? {});
  }

  return merged;
}

function mergeCompilerOptions(
  baseCompiler: Record<string, unknown>,
  currentCompiler: Record<string, unknown>
): Record<string, unknown> {
  const mergedCompiler: Record<string, unknown> = { ...baseCompiler, ...currentCompiler };
  const basePaths = asObject(baseCompiler.paths);
  const currentPaths = asObject(currentCompiler.paths);

  if (basePaths || currentPaths) {
    mergedCompiler.paths = { ...(basePaths ?? {}), ...(currentPaths ?? {}) };
  }

  return mergedCompiler;
}
