import { parseArgs } from "node:util";
import path from "node:path";
import type { CliOptions } from "./types";

export function parseCliOptions(argv: string[]): CliOptions {
  const parsed = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      cwd: {
        type: "string"
      },
      client: {
        type: "string"
      },
      db: {
        type: "string"
      },
      schema: {
        type: "string"
      },
      "no-color": {
        type: "boolean",
        default: false
      },
      quiet: {
        type: "boolean",
        default: false
      },
      help: {
        type: "boolean",
        short: "h",
        default: false
      },
      version: {
        type: "boolean",
        short: "v",
        default: false
      }
    }
  });

  return {
    cwd: path.resolve(parsed.values.cwd ?? process.cwd()),
    client: parsed.values.client,
    db: parsed.values.db,
    schema: parsed.values.schema,
    noColor: parsed.values["no-color"],
    quiet: parsed.values.quiet,
    help: parsed.values.help,
    version: parsed.values.version
  };
}

export function getHelpText(): string {
  return [
    "Prisma Console",
    "",
    "Usage:",
    "  prisma-console [options]",
    "",
    "Options:",
    "  --cwd <path>      Run as if launched from this directory",
    "  --client <path>   Explicit module path exporting Prisma client instance/class",
    "  --db <url>        Prisma datasource URL used to create Prisma client",
    "  --schema <path>   Optional Prisma schema path",
    "  --no-color        Disable colored output",
    "  --quiet           Reduce startup logs/banner",
    "  --help, -h        Show help",
    "  --version, -v     Show version"
  ].join("\n");
}
