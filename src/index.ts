import { Chalk } from "chalk";
import { parseCliOptions, getHelpText } from "./cli-options";
import { resolvePrismaBinding, ClientResolutionError } from "./discovery";
import { loadEnvFiles } from "./env";
import { startReplSession } from "./repl-session";

export async function runCli(argv: string[], version: string): Promise<number> {
  let options;
  try {
    options = parseCliOptions(argv);
  } catch (error) {
    process.stderr.write(`${(error as Error).message}\n`);
    process.stderr.write(`${getHelpText()}\n`);
    return 1;
  }

  if (options.help) {
    process.stdout.write(`${getHelpText()}\n`);
    return 0;
  }

  if (options.version) {
    process.stdout.write(`${version}\n`);
    return 0;
  }

  const chalk = new Chalk({ level: options.noColor ? 0 : 1 });
  const envFiles = loadEnvFiles(options.cwd, options.schema);
  suppressDebugLogEnvForConsole();

  try {
    const binding = await resolvePrismaBinding({
      cwd: options.cwd,
      explicitClientPath: options.client,
      databaseUrl: options.db,
      schemaPath: options.schema
    });

    await startReplSession({
      binding,
      cwd: options.cwd,
      envFiles,
      quiet: options.quiet,
      noColor: options.noColor
    });

    return 0;
  } catch (error) {
    if (error instanceof ClientResolutionError) {
      process.stderr.write(`${chalk.red(error.message)}\n`);
      return 1;
    }

    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${chalk.red(`Failed to start Prisma Console: ${message}`)}\n`);
    return 1;
  }
}

function suppressDebugLogEnvForConsole(): void {
  if (process.env.PRISMA_CONSOLE_ALLOW_DEBUG === "1") {
    return;
  }

  process.env.DEBUG = "";
  process.env.LOG_LEVEL = "info";
  process.env.PINO_LOG_LEVEL = "info";
  process.env.LOGGER_LEVEL = "info";
  process.env.PRISMA_LOG_LEVEL = "warn";
}
