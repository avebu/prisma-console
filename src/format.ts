import util from "node:util";

export function formatValue(value: unknown, useColors: boolean): string {
  if (value === null) {
    return "null";
  }

  if (value === undefined) {
    return "undefined";
  }

  return util.inspect(value, {
    colors: useColors,
    depth: 6,
    compact: 2,
    sorted: true,
    breakLength: 100
  });
}
