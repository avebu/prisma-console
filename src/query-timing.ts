import { Chalk } from "chalk";
import type {
  PrismaClientLike,
  PrismaMiddlewareParams,
  QueryTimingController,
  QueryTimingInfo
} from "./types";

const installedClients = new WeakSet<object>();
const guardedClients = new WeakSet<object>();

type QueryEvent = {
  timestamp?: Date | string;
  query?: string;
  params?: string;
  duration?: number;
  target?: string;
};

export function attachQueryTiming(
  db: PrismaClientLike,
  options: {
    noColor: boolean;
    writeLine: (line: string) => void;
  }
): QueryTimingController {
  const chalk = new Chalk({ level: options.noColor ? 0 : 1 });
  let enabled = false;
  let lastQuery: QueryTimingInfo | null = null;
  let lastModelAction: { model: string; action: string } | null = null;
  let debugQueryEventsAvailable = false;

  const dbObject = db as unknown as object;
  const supportsMiddleware = typeof db.$use === "function";

  if (!installedClients.has(dbObject)) {
    if (supportsMiddleware) {
      db.$use?.(async (params: PrismaMiddlewareParams, next) => {
        const start = process.hrtime.bigint();
        const model = params.model ?? "UnknownModel";
        const action = params.action ?? "unknownAction";
        lastModelAction = { model, action };

        try {
          return await next(params);
        } finally {
          const end = process.hrtime.bigint();
          const durationMs = Number(end - start) / 1_000_000;
          lastQuery = {
            model,
            action,
            durationMs,
            timestamp: new Date(),
            query: lastQuery?.query,
            params: lastQuery?.params,
            target: lastQuery?.target
          };

          if (enabled) {
            options.writeLine(`Query ${chalk.cyan(`${model}.${action}`)} ${chalk.yellow(`${durationMs.toFixed(1)}ms`)}`);
          }
        }
      });
    }

    const onHandler = (db as { $on?: (event: string, callback: (event: QueryEvent) => void) => void }).$on;
    if (typeof onHandler === "function") {
      debugQueryEventsAvailable = true;
      try {
        // Remove any existing external query listeners to avoid duplicate noisy debug output.
        removeExternalQueryListeners(db);

        const internalQueryListener = (event: QueryEvent) => {
          const fallback = lastModelAction ?? { model: "UnknownModel", action: "query" };
          const durationMs = typeof event.duration === "number" ? event.duration : lastQuery?.durationMs ?? 0;
          const queryText = normalizeSql(event.query);
          const timestamp = toDate(event.timestamp) ?? new Date();

          lastQuery = {
            model: fallback.model,
            action: fallback.action,
            durationMs,
            timestamp,
            query: queryText,
            params: event.params,
            target: event.target
          };

          // If query debug events are emitted by Prisma, print pretty SQL lines automatically.
          options.writeLine(
            `${chalk.magenta("SQL")} ${chalk.yellow(`${durationMs.toFixed(1)}ms`)} ${chalk.dim(`(${fallback.model}.${fallback.action})`)}`
          );
          options.writeLine(chalk.gray(queryText));
        };

        onHandler.call(db, "query", internalQueryListener);
        installQueryListenerGuard(db, internalQueryListener);
      } catch {
        // Ignore clients that don't support this event API.
      }
    }

    installedClients.add(dbObject);
  }

  return {
    get enabled() {
      return enabled;
    },
    set enabled(value: boolean) {
      enabled = value;
    },
    supported: supportsMiddleware,
    get debugQueryEventsAvailable() {
      return debugQueryEventsAvailable;
    },
    getLast() {
      return lastQuery;
    }
  };
}

function normalizeSql(query: string | undefined): string {
  if (!query) {
    return "<query unavailable>";
  }
  return query.replace(/\s+/g, " ").trim();
}

function toDate(value: Date | string | undefined): Date | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return value;
  }
  const asDate = new Date(value);
  return Number.isNaN(asDate.getTime()) ? null : asDate;
}

function removeExternalQueryListeners(db: PrismaClientLike): void {
  const visited = new WeakSet<object>();
  traverseAndRemoveQueryListeners(db as unknown as object, visited, 0);
}

function installQueryListenerGuard(
  db: PrismaClientLike,
  internalQueryListener: (event: QueryEvent) => void
): void {
  const dbObject = db as unknown as object;
  if (guardedClients.has(dbObject)) {
    return;
  }

  const originalOn = (db as { $on?: (event: string, callback: (event: QueryEvent) => unknown) => unknown }).$on;
  if (typeof originalOn !== "function") {
    return;
  }

  (db as Record<string, unknown>).$on = (
    event: string,
    callback: ((event: QueryEvent) => unknown) | undefined
  ) => {
    if (event === "query" && callback && callback !== internalQueryListener) {
      return db;
    }
    if (!callback) {
      return db;
    }
    return originalOn.call(db, event, callback);
  };

  guardedClients.add(dbObject);
}

function asEmitter(value: unknown): { removeAllListeners: (event: string) => void } | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const removeAllListeners = (value as { removeAllListeners?: unknown }).removeAllListeners;
  if (typeof removeAllListeners !== "function") {
    return null;
  }
  return { removeAllListeners: removeAllListeners as (event: string) => void };
}

function traverseAndRemoveQueryListeners(
  value: object,
  visited: WeakSet<object>,
  depth: number
): void {
  if (depth > 5 || visited.has(value)) {
    return;
  }
  visited.add(value);

  const emitter = asEmitter(value);
  if (emitter) {
    try {
      emitter.removeAllListeners("query");
    } catch {
      // Ignore inaccessible internal emitters.
    }
  }

  const keys = getObjectKeys(value);
  for (const key of keys) {
    let child: unknown;
    try {
      child = (value as Record<PropertyKey, unknown>)[key];
    } catch {
      continue;
    }
    if (!child || typeof child !== "object") {
      continue;
    }
    traverseAndRemoveQueryListeners(child as object, visited, depth + 1);
  }
}

function getObjectKeys(value: object): PropertyKey[] {
  const ownKeys = Reflect.ownKeys(value);
  const prototype = Object.getPrototypeOf(value);
  if (!prototype || prototype === Object.prototype) {
    return ownKeys;
  }
  return [...ownKeys, ...Reflect.ownKeys(prototype)];
}
