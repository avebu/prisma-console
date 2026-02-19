import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { PrismaClientLike, ResolveClientOptions, ResolvedPrismaBinding } from "./types";

const SEARCH_BASES = ["src/db", "src/prisma", "src/lib/prisma", "prisma/client", "db", "prisma"];
const EXTENSIONS = [".ts", ".js", ".mts", ".mjs", ".cts", ".cjs"];

let tsLoaderRegistered = false;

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
  if (options.explicitClientPath) {
    const absolutePath = path.resolve(options.cwd, options.explicitClientPath);
    return resolveFromModulePath(options.cwd, absolutePath);
  }

  const fromPackage = await tryResolveFromPrismaPackage(options.cwd);
  if (fromPackage) {
    return fromPackage;
  }

  for (const candidate of getClientCandidates(options.cwd)) {
    if (!fs.existsSync(candidate)) {
      continue;
    }

    try {
      return await resolveFromModulePath(options.cwd, candidate);
    } catch {
      // Ignore and continue searching.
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

  const moduleValue = await loadModule(requireFromCwd, resolvedPath);
  const resolved = await resolveModuleExports(moduleValue);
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

function getClientCandidates(cwd: string): string[] {
  const candidates: string[] = [];
  for (const base of SEARCH_BASES) {
    for (const extension of EXTENSIONS) {
      candidates.push(path.join(cwd, `${base}${extension}`));
    }
  }
  return candidates;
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
