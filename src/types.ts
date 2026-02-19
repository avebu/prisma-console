export type PrismaMiddlewareParams = {
  model?: string;
  action?: string;
  args?: unknown;
};

export type PrismaMiddleware = (
  params: PrismaMiddlewareParams,
  next: (params: PrismaMiddlewareParams) => Promise<unknown>
) => Promise<unknown>;

export type PrismaClientLike = {
  $connect?: () => Promise<unknown> | unknown;
  $disconnect?: () => Promise<unknown> | unknown;
  $use?: (middleware: PrismaMiddleware) => void;
  [key: string]: unknown;
};

export type ResolveClientOptions = {
  cwd: string;
  explicitClientPath?: string;
  databaseUrl?: string;
  schemaPath?: string;
};

export type ResolvedPrismaBinding = {
  db: PrismaClientLike;
  Prisma?: Record<string, unknown>;
  source: string;
  reload: () => Promise<ResolvedPrismaBinding>;
};

export type QueryTimingInfo = {
  model: string;
  action: string;
  durationMs: number;
  timestamp: Date;
  query?: string;
  params?: string;
  target?: string;
};

export type QueryTimingController = {
  enabled: boolean;
  supported: boolean;
  debugQueryEventsAvailable: boolean;
  getLast: () => QueryTimingInfo | null;
};

export type CliOptions = {
  cwd: string;
  client?: string;
  db?: string;
  schema?: string;
  noColor: boolean;
  quiet: boolean;
  help: boolean;
  version: boolean;
};
