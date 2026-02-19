import type {
  PrismaClientLike,
  PrismaMiddlewareParams,
  QueryTimingController,
  QueryTimingInfo
} from "./types";

const installedClients = new WeakSet<object>();

export function attachQueryTiming(
  db: PrismaClientLike,
  writeLine: (line: string) => void
): QueryTimingController {
  let enabled = false;
  let lastQuery: QueryTimingInfo | null = null;

  const dbObject = db as unknown as object;
  const supportsMiddleware = typeof db.$use === "function";

  if (supportsMiddleware && !installedClients.has(dbObject)) {
    db.$use?.(async (params: PrismaMiddlewareParams, next) => {
      const start = process.hrtime.bigint();
      try {
        return await next(params);
      } finally {
        const end = process.hrtime.bigint();
        const durationMs = Number(end - start) / 1_000_000;
        const model = params.model ?? "UnknownModel";
        const action = params.action ?? "unknownAction";
        lastQuery = {
          model,
          action,
          durationMs,
          timestamp: new Date()
        };

        if (enabled) {
          writeLine(`Query ${model}.${action} ${durationMs.toFixed(1)}ms`);
        }
      }
    });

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
    getLast() {
      return lastQuery;
    }
  };
}
