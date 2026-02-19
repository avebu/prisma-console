import type { PrismaClientLike } from "./types";

export function getModelNames(db: PrismaClientLike, prismaNamespace?: Record<string, unknown>): string[] {
  const fromDmmf = extractDmmfModelNames(prismaNamespace);
  if (fromDmmf.length > 0) {
    return fromDmmf;
  }

  const fromRuntimeDataModel = extractRuntimeModelNames(db);
  if (fromRuntimeDataModel.length > 0) {
    return fromRuntimeDataModel;
  }

  return extractFromClientDelegates(db);
}

function extractDmmfModelNames(prismaNamespace?: Record<string, unknown>): string[] {
  const dmmf = prismaNamespace?.dmmf as
    | {
        datamodel?: {
          models?: Array<{ name?: string }>;
        };
      }
    | undefined;

  const models = dmmf?.datamodel?.models?.map((model) => model.name).filter(isNonEmptyString) ?? [];
  return dedupe(models);
}

function extractRuntimeModelNames(db: PrismaClientLike): string[] {
  const runtimeDataModel = (db as Record<string, unknown>)._runtimeDataModel as
    | { models?: Record<string, unknown> }
    | undefined;

  const names = Object.keys(runtimeDataModel?.models ?? {});
  return dedupe(names.filter(isNonEmptyString));
}

function extractFromClientDelegates(db: PrismaClientLike): string[] {
  const names = Object.entries(db)
    .filter(([key, value]) => {
      if (key.startsWith("$")) {
        return false;
      }
      if (!value || typeof value !== "object") {
        return false;
      }
      const methods = value as Record<string, unknown>;
      return ["findFirst", "findMany", "findUnique", "create", "update", "delete"].some(
        (methodName) => typeof methods[methodName] === "function"
      );
    })
    .map(([key]) => capitalize(key));

  return dedupe(names);
}

function capitalize(value: string): string {
  if (value.length === 0) {
    return value;
  }
  return value[0].toUpperCase() + value.slice(1);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}
