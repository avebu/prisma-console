import { Chalk, type ChalkInstance } from "chalk";
import boxen from "boxen";
import fs from "node:fs";
import repl from "node:repl";
import vm from "node:vm";
import { formatValue } from "./format";
import { isHistoryEnabled, getHistoryPath } from "./history";
import { highlightInputLine } from "./input-highlight";
import { getModelNames } from "./models";
import { attachQueryTiming } from "./query-timing";
import { createReplEval, SUPPRESS_OUTPUT } from "./repl-eval";
import type { PrismaClientLike, QueryTimingController, ResolvedPrismaBinding } from "./types";

export type ReplSessionOptions = {
  binding: ResolvedPrismaBinding;
  cwd: string;
  envFiles: string[];
  quiet: boolean;
  noColor: boolean;
};

export async function startReplSession(options: ReplSessionOptions): Promise<void> {
  const chalk = new Chalk({ level: options.noColor ? 0 : 1 });
  const contextObject: Record<string, unknown> = {
    db: options.binding.db,
    prisma: options.binding.db,
    Prisma: options.binding.Prisma,
  };

  const context = vm.createContext(contextObject);
  let currentBinding = options.binding;
  let timing = attachQueryTiming(currentBinding.db, {
    noColor: options.noColor,
    writeLine: (line) => process.stdout.write(`${line}\n`),
  });
  let lastResult: unknown = undefined;
  const inputState = {
    suppressNextQuitKey: false,
    pagerAbortUntil: 0,
  };
  const maxRecordsBeforePager = 20;
  const recordsPerPage = 20;
  const maxLinesBeforePager = Math.max(20, (process.stdout.rows ?? 24) - 6);

  if (!options.quiet) {
    printBanner(chalk);
    printStartupInfo(chalk, options.cwd, currentBinding.source, options.envFiles, timing);
  }

  const restorePrismaDebugSuppression = installPrismaDebugLogSuppression();

  const server = repl.start({
    prompt: chalk.cyan("prisma> "),
    eval: createReplEval(context, {
      onResult: async (value) => {
        lastResult = value;
        if (Array.isArray(value) && value.length > maxRecordsBeforePager) {
          await runArrayPager(server, value, {
            pageSize: recordsPerPage,
            noColor: options.noColor,
            inputState,
          });
          clearReplInputBuffer(server);
          process.stdout.write("\n");
          return SUPPRESS_OUTPUT;
        }

        const text = formatValue(value, !options.noColor);
        if (shouldPageOutput(text, maxLinesBeforePager)) {
          await runPager(server, text, inputState);
          clearReplInputBuffer(server);
          process.stdout.write("\n");
          return SUPPRESS_OUTPUT;
        }
        return value;
      },
    }),
    writer: (value) => (value === SUPPRESS_OUTPUT ? "" : formatValue(value, !options.noColor)),
    ignoreUndefined: false,
    useGlobal: false,
  });
  installInputSyntaxHighlighting(server, options.noColor, inputState);

  defineCommands(server, {
    envFiles: options.envFiles,
    getModels: () => getModelNames(currentBinding.db, currentBinding.Prisma),
    getTiming: () => timing,
    getLastResult: () => lastResult,
    noColor: options.noColor,
    maxRecordsBeforePager,
    recordsPerPage,
    inputState,
    onReconnect: async () => {
      const wasTimingEnabled = timing.enabled;
      await safeDisconnect(currentBinding.db);
      currentBinding = await currentBinding.reload();

      contextObject.db = currentBinding.db;
      contextObject.prisma = currentBinding.db;
      contextObject.Prisma = currentBinding.Prisma;

      timing = attachQueryTiming(currentBinding.db, {
        noColor: options.noColor,
        writeLine: (line) => process.stdout.write(`${line}\n`),
      });
      timing.enabled = wasTimingEnabled;
    },
    getDb: () => currentBinding.db,
  });

  if (isHistoryEnabled()) {
    await setupHistory(server, options.cwd);
  }

  const cleanup = async () => {
    await safeDisconnect(currentBinding.db);
  };

  const sigintHandler = () => {
    void cleanup().finally(() => process.exit(0));
  };

  const sigtermHandler = () => {
    void cleanup().finally(() => process.exit(0));
  };

  process.once("SIGINT", sigintHandler);
  process.once("SIGTERM", sigtermHandler);

  server.once("exit", () => {
    void cleanup();
    restorePrismaDebugSuppression();
    process.removeListener("SIGINT", sigintHandler);
    process.removeListener("SIGTERM", sigtermHandler);
  });
}

async function setupHistory(server: repl.REPLServer, cwd: string): Promise<void> {
  const historyPath = getHistoryPath(cwd);
  await new Promise<void>((resolve) => {
    server.setupHistory(historyPath, () => resolve());
  });
}

function defineCommands(
  server: repl.REPLServer,
  options: {
    envFiles: string[];
    getModels: () => string[];
    getTiming: () => QueryTimingController;
    getLastResult: () => unknown;
    noColor: boolean;
    maxRecordsBeforePager: number;
    recordsPerPage: number;
    inputState: { suppressNextQuitKey: boolean; pagerAbortUntil: number };
    onReconnect: () => Promise<void>;
    getDb: () => PrismaClientLike;
  },
): void {
  server.defineCommand("help", {
    help: "List available commands",
    action() {
      this.output.write(
        `${[
          "Dot commands:",
          ".help            Show this help",
          ".models          List model names",
          ".tables          Alias for .models",
          ".page            Page through last result (space/enter next, q quit)",
          ".last            Show last query metadata",
          ".query/.sql      Show last SQL query and duration (when available)",
          ".time on|off     Toggle query timing",
          ".env             Show loaded env file paths",
          ".reload          Recreate Prisma client",
          ".connect         Call db.$connect()",
          ".disconnect      Call db.$disconnect()",
          ".clear           Clear screen",
          ".exit            Exit console",
        ].join("\n")}\n`,
      );
      this.displayPrompt();
    },
  });

  const printModels = function (this: repl.REPLServer) {
    const models = options.getModels();
    if (models.length === 0) {
      this.output.write("No models found.\n");
    } else {
      this.output.write(`${models.join("\n")}\n`);
    }
    this.displayPrompt();
  };

  server.defineCommand("models", {
    help: "List Prisma models",
    action: printModels,
  });

  server.defineCommand("tables", {
    help: "Alias for .models",
    action: printModels,
  });

  server.defineCommand("env", {
    help: "Show loaded env files",
    action() {
      if (options.envFiles.length === 0) {
        this.output.write("No env files loaded.\n");
      } else {
        this.output.write(`Loaded env files:\n${options.envFiles.join("\n")}\n`);
      }
      this.displayPrompt();
    },
  });

  server.defineCommand("time", {
    help: "Toggle query timing (.time on|off)",
    action(arg) {
      const timing = options.getTiming();
      const normalized = arg.trim().toLowerCase();
      if (normalized === "on") {
        timing.enabled = true;
        this.output.write("Query timing enabled\n");
      } else if (normalized === "off") {
        timing.enabled = false;
        this.output.write("Query timing disabled\n");
      } else {
        this.output.write("Usage: .time on|off\n");
      }
      this.displayPrompt();
    },
  });

  server.defineCommand("last", {
    help: "Show last query metadata",
    action() {
      const last = options.getTiming().getLast();
      if (!last) {
        this.output.write("No query recorded yet.\n");
      } else {
        this.output.write(
          `Last query: ${last.model}.${last.action} ${last.durationMs.toFixed(1)}ms at ${last.timestamp.toISOString()}\n`,
        );
      }
      this.displayPrompt();
    },
  });

  const printQuery = function (this: repl.REPLServer) {
    const last = options.getTiming().getLast();
    if (!last) {
      this.output.write("No query recorded yet.\n");
      this.displayPrompt();
      return;
    }

    if (!last.query) {
      this.output.write(
        "Last query SQL is not available. Enable Prisma query debug logging to stream SQL events.\n",
      );
      this.displayPrompt();
      return;
    }

    const target = last.target ? ` target=${last.target}` : "";
    this.output.write(
      `SQL ${last.durationMs.toFixed(1)}ms (${last.model}.${last.action})${target}\n${last.query}\n`,
    );
    this.displayPrompt();
  };

  server.defineCommand("query", {
    help: "Show the last SQL query and duration",
    action: printQuery,
  });

  server.defineCommand("sql", {
    help: "Alias for .query",
    action: printQuery,
  });

  server.defineCommand("page", {
    help: "Page through the last result",
    async action() {
      const lastResult = options.getLastResult();
      if (lastResult === undefined) {
        this.output.write("No previous result to page.\n");
        this.displayPrompt();
        return;
      }

      const text = formatValue(lastResult, !options.noColor);
      if (Array.isArray(lastResult) && lastResult.length > options.maxRecordsBeforePager) {
        await runArrayPager(server, lastResult, {
          pageSize: options.recordsPerPage,
          noColor: options.noColor,
          inputState: options.inputState,
        });
      } else {
        await runPager(server, text, options.inputState);
      }
      clearReplInputBuffer(server);
      this.output.write("\n");
      this.displayPrompt();
    },
  });

  server.defineCommand("clear", {
    help: "Clear the terminal",
    action() {
      this.output.write("\x1Bc");
      this.displayPrompt();
    },
  });

  server.defineCommand("reload", {
    help: "Reconnect and reload Prisma client",
    async action() {
      try {
        await options.onReconnect();
        this.output.write("Prisma client reloaded\n");
      } catch (error) {
        this.output.write(`Reload failed: ${(error as Error).message}\n`);
      }
      this.displayPrompt();
    },
  });

  server.defineCommand("disconnect", {
    help: "Disconnect Prisma client",
    async action() {
      await safeDisconnect(options.getDb());
      this.output.write("Disconnected\n");
      this.displayPrompt();
    },
  });

  server.defineCommand("connect", {
    help: "Connect Prisma client",
    async action() {
      await safeConnect(options.getDb());
      this.output.write("Connected\n");
      this.displayPrompt();
    },
  });
}

async function safeDisconnect(db: PrismaClientLike): Promise<void> {
  try {
    await db.$disconnect?.();
  } catch {
    // Best effort cleanup.
  }
}

async function safeConnect(db: PrismaClientLike): Promise<void> {
  try {
    await db.$connect?.();
  } catch {
    // Best effort cleanup.
  }
}

function printBanner(chalk: ChalkInstance): void {
  const title = chalk.bold.cyan("Prisma Console");
  process.stdout.write(
    `${boxen(`${title}\nREPL for Prisma ORM`, {
      padding: 1,
      borderColor: "cyan",
      borderStyle: "round",
    })}\n`,
  );
}

function printStartupInfo(
  chalk: ChalkInstance,
  cwd: string,
  source: string,
  envFiles: string[],
  timing: QueryTimingController,
): void {
  const tips = ".help  .tables  .models  .page  .last  .query  .time on/off  .exit";
  const lines = [
    `${chalk.dim("Project root:")} ${cwd}`,
    `${chalk.dim("Resolved Prisma Client from:")} ${source}`,
    `${chalk.dim("REPL symbols:")} db, prisma, Prisma`,
    `${chalk.dim("Quick tips:")} ${tips}`,
    `${chalk.dim("Env files:")} ${envFiles.length > 0 ? envFiles.join(", ") : "none"}`,
    `${chalk.dim("Debug query stream:")} ${timing.debugQueryEventsAvailable ? "available" : "off"}`,
  ];

  process.stdout.write(`${lines.join("\n")}\n`);
}

function shouldPageOutput(text: string, threshold: number): boolean {
  return text.split("\n").length > threshold;
}

async function runPager(
  server: repl.REPLServer,
  text: string,
  inputState: { suppressNextQuitKey: boolean; pagerAbortUntil: number },
): Promise<void> {
  if (Date.now() < inputState.pagerAbortUntil) {
    return;
  }

  const lines = text.split("\n");
  const pageSize = Math.max(20, (process.stdout.rows ?? 24) - 6);
  let index = 0;

  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    process.stdout.write(text);
    return;
  }

  const previousRawMode = process.stdin.isRaw;
  const restoreListeners = detachStdinListeners();
  server.pause();
  process.stdin.setRawMode(true);
  process.stdin.resume();

  try {
    while (index < lines.length) {
      const end = Math.min(index + pageSize, lines.length);
      process.stdout.write(lines.slice(index, end).join("\n"));
      index = end;

      if (index >= lines.length) {
        break;
      }

      process.stdout.write("\n-- more -- [space/enter: next, q: quit] ");
      drainStdinBuffer();
      while (true) {
        const key = await readSingleKey();
        process.stdout.write("\r\x1b[K");

        if (shouldQuitPager(key)) {
          inputState.suppressNextQuitKey = true;
          inputState.pagerAbortUntil = Date.now() + 1500;
          index = lines.length;
          break;
        }
        if (shouldInterruptPager(key)) {
          index = lines.length;
          break;
        }
        if (shouldAdvancePager(key)) {
          process.stdout.write("\n");
          break;
        }
      }
    }
  } finally {
    process.stdin.setRawMode(previousRawMode);
    server.resume();
    restoreListeners();
  }
}

async function runArrayPager(
  server: repl.REPLServer,
  values: unknown[],
  options: {
    pageSize: number;
    noColor: boolean;
    inputState: { suppressNextQuitKey: boolean; pagerAbortUntil: number };
  },
): Promise<void> {
  if (Date.now() < options.inputState.pagerAbortUntil) {
    return;
  }

  if (values.length === 0) {
    process.stdout.write("[]");
    return;
  }

  let index = 0;
  const pageSize = Math.max(1, options.pageSize);

  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    process.stdout.write(formatValue(values, !options.noColor));
    return;
  }

  const previousRawMode = process.stdin.isRaw;
  const restoreListeners = detachStdinListeners();
  server.pause();
  process.stdin.setRawMode(true);
  process.stdin.resume();

  try {
    while (index < values.length) {
      const end = Math.min(index + pageSize, values.length);
      const page = values.slice(index, end);
      process.stdout.write(formatValue(page, !options.noColor));
      index = end;

      if (index >= values.length) {
        break;
      }

      process.stdout.write(
        `\n-- records ${index}/${values.length} -- [space/enter: more, q: quit] `,
      );
      drainStdinBuffer();
      while (true) {
        const key = await readSingleKey();
        process.stdout.write("\r\x1b[K");

        if (shouldQuitPager(key)) {
          options.inputState.suppressNextQuitKey = true;
          options.inputState.pagerAbortUntil = Date.now() + 1500;
          index = values.length;
          break;
        }
        if (shouldInterruptPager(key)) {
          index = values.length;
          break;
        }
        if (shouldAdvancePager(key)) {
          process.stdout.write("\n");
          break;
        }
      }
    }
  } finally {
    process.stdin.setRawMode(previousRawMode);
    server.resume();
    restoreListeners();
  }
}

function readSingleKey(): Promise<string> {
  return new Promise((resolve) => {
    const onData = (chunk: Buffer) => {
      process.stdin.off("data", onData);
      resolve(chunk.toString("utf8"));
    };
    process.stdin.on("data", onData);
  });
}

function installInputSyntaxHighlighting(
  server: repl.REPLServer,
  noColor: boolean,
  inputState: { suppressNextQuitKey: boolean; pagerAbortUntil: number },
): void {
  if (noColor || !process.stdout.isTTY) {
    return;
  }

  type ReadlineLike = {
    line?: string;
    cursor?: number;
    _refreshLine?: () => void;
    _ttyWrite?: (s: string, key: unknown) => void;
    output?: { write: (text: string) => void };
  };

  const serverWithInternals = server as unknown as {
    rli?: ReadlineLike;
    _prompt?: string;
  };
  const target = pickReadlineInterface(serverWithInternals);
  if (!target?.output) {
    return;
  }
  const output = target.output;
  const prompt = serverWithInternals._prompt ?? "prisma> ";

  const redraw = () => {
    const line = target.line ?? "";
    const cursor = target.cursor ?? line.length;
    if (line.length === 0) {
      return;
    }

    const highlighted = highlightInputLine(line);
    output.write(`\u001B[2K\r${prompt}${highlighted}`);
    const charsAfterCursor = line.length - cursor;
    if (charsAfterCursor > 0) {
      output.write(`\u001B[${charsAfterCursor}D`);
    }
  };

  const originalRefreshLine = target._refreshLine?.bind(target);
  if (originalRefreshLine) {
    target._refreshLine = () => {
      originalRefreshLine();
      redraw();
    };
  }

  const originalTtyWrite = target._ttyWrite?.bind(target);
  if (originalTtyWrite) {
    target._ttyWrite = (s: string, key: unknown) => {
      if (Date.now() < inputState.pagerAbortUntil) {
        return;
      }

      const keyName =
        typeof key === "object" && key !== null && "name" in key
          ? String((key as { name?: unknown }).name ?? "")
          : "";
      if (
        inputState.suppressNextQuitKey &&
        (s === "q" || s === "Q" || keyName.toLowerCase() === "q") &&
        (target.line ?? "").length === 0
      ) {
        inputState.suppressNextQuitKey = false;
        inputState.pagerAbortUntil = 0;
        redraw();
        return;
      }
      inputState.suppressNextQuitKey = false;
      originalTtyWrite(s, key);
      redraw();
    };
  }

  server.once("exit", () => {
    if (originalRefreshLine) {
      target._refreshLine = originalRefreshLine;
    }
    if (originalTtyWrite) {
      target._ttyWrite = originalTtyWrite;
    }
  });
}

function pickReadlineInterface(serverWithInternals: {
  rli?: {
    line?: string;
    cursor?: number;
    _refreshLine?: () => void;
    _ttyWrite?: (s: string, key: unknown) => void;
    write?: (data: string | null, key?: { ctrl?: boolean; name?: string }) => void;
    output?: { write: (text: string) => void };
  };
  line?: string;
  cursor?: number;
  _refreshLine?: () => void;
  _ttyWrite?: (s: string, key: unknown) => void;
  write?: (data: string | null, key?: { ctrl?: boolean; name?: string }) => void;
  output?: { write: (text: string) => void };
}): {
  line?: string;
  cursor?: number;
  _refreshLine?: () => void;
  _ttyWrite?: (s: string, key: unknown) => void;
  write?: (data: string | null, key?: { ctrl?: boolean; name?: string }) => void;
  output?: { write: (text: string) => void };
} | null {
  if (
    serverWithInternals.output &&
    (serverWithInternals._refreshLine || serverWithInternals._ttyWrite)
  ) {
    return serverWithInternals;
  }
  if (
    serverWithInternals.rli?.output &&
    (serverWithInternals.rli._refreshLine || serverWithInternals.rli._ttyWrite)
  ) {
    return serverWithInternals.rli;
  }
  return null;
}

function clearReplInputBuffer(server: repl.REPLServer): void {
  const serverWithInternals = server as unknown as {
    rli?: {
      line?: string;
      cursor?: number;
      _refreshLine?: () => void;
      write?: (data: string | null, key?: { ctrl?: boolean; name?: string }) => void;
    };
    line?: string;
    cursor?: number;
    _refreshLine?: () => void;
    write?: (data: string | null, key?: { ctrl?: boolean; name?: string }) => void;
    output?: { write: (text: string) => void };
    clearBufferedCommand?: () => void;
  };
  const rli = pickReadlineInterface(serverWithInternals);

  if (!rli) {
    return;
  }

  drainStdinBuffer();
  serverWithInternals.clearBufferedCommand?.();
  try {
    rli.write?.(null, { ctrl: true, name: "u" });
  } catch {
    // Ignore.
  }

  rli.line = "";
  rli.cursor = 0;
  rli._refreshLine?.();
}

function drainStdinBuffer(): void {
  if (typeof process.stdin.read !== "function") {
    return;
  }

  while (process.stdin.read() !== null) {
    // Drain buffered bytes.
  }
}

function shouldQuitPager(key: string): boolean {
  return /q/i.test(key);
}

function shouldInterruptPager(key: string): boolean {
  return key.includes("\u0003");
}

function shouldAdvancePager(key: string): boolean {
  return key.includes(" ") || key.includes("\r") || key.includes("\n");
}

function detachStdinListeners(): () => void {
  const dataListeners = process.stdin.listeners("data");
  const keypressListeners = process.stdin.listeners("keypress");

  for (const listener of dataListeners) {
    process.stdin.off("data", listener as (...args: unknown[]) => void);
  }
  for (const listener of keypressListeners) {
    process.stdin.off("keypress", listener as (...args: unknown[]) => void);
  }

  return () => {
    for (const listener of dataListeners) {
      process.stdin.on("data", listener as (...args: unknown[]) => void);
    }
    for (const listener of keypressListeners) {
      process.stdin.on("keypress", listener as (...args: unknown[]) => void);
    }
  };
}

function installPrismaDebugLogSuppression(): () => void {
  const restoreStdout = installLineFilter(process.stdout, shouldSuppressPrismaDebugLine);
  const restoreStderr = installLineFilter(process.stderr, shouldSuppressPrismaDebugLine);
  const restoreFsWriteSync = installFsWriteSyncFilter(shouldSuppressPrismaDebugLine);
  return () => {
    restoreStdout();
    restoreStderr();
    restoreFsWriteSync();
  };
}

function installLineFilter(
  stream: NodeJS.WriteStream,
  shouldSuppressLine: (line: string) => boolean,
): () => void {
  const originalWrite = stream.write.bind(stream);
  let pending = "";
  let suppressDebugBlock = false;

  function filteredWrite(
    chunk: unknown,
    encoding?: BufferEncoding,
    callback?: (error?: Error | null) => void,
  ) {
    const text =
      typeof chunk === "string"
        ? chunk
        : Buffer.isBuffer(chunk)
          ? chunk.toString(encoding ?? "utf8")
          : "";
    if (text.length === 0) {
      return originalWrite(chunk as never, encoding as never, callback as never);
    }

    const combined = `${pending}${text}`;
    const parts = combined.split("\n");
    pending = parts.pop() ?? "";

    let output = "";
    for (const line of parts) {
      if (suppressDebugBlock) {
        if (line.trim() === "}") {
          suppressDebugBlock = false;
        }
        continue;
      }

      if (isPrismaDebugHeader(line)) {
        suppressDebugBlock = true;
        continue;
      }

      if (shouldSuppressLine(line)) {
        continue;
      }
      output += `${line}\n`;
    }
    if (!suppressDebugBlock) {
      if (isLikelyPartialPrismaDebugHeader(pending)) {
        // Keep buffering only if this looks like the start of a prisma debug block.
      } else if (shouldSuppressLine(pending)) {
        pending = "";
      } else if (pending.length > 0) {
        output += pending;
        pending = "";
      }
    }

    if (output.length > 0) {
      return originalWrite(output as never, encoding as never, callback as never);
    }

    if (callback) {
      callback();
    }
    return true;
  }

  stream.write = filteredWrite as typeof stream.write;

  return () => {
    if (!suppressDebugBlock && pending.length > 0 && !shouldSuppressLine(pending)) {
      originalWrite(pending as never);
    }
    stream.write = originalWrite as typeof stream.write;
  };
}

function shouldSuppressPrismaDebugLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    line.includes("prisma.query") ||
    trimmed.startsWith("prisma: {") ||
    trimmed.startsWith('"query":') ||
    trimmed.startsWith('"params":') ||
    trimmed.startsWith('"durationMs":') ||
    trimmed.startsWith('"target":') ||
    trimmed === "}"
  );
}

type SuppressionState = {
  pending: string;
  suppressDebugBlock: boolean;
};

function installFsWriteSyncFilter(shouldSuppressLine: (line: string) => boolean): () => void {
  const originalWriteSync = fs.writeSync.bind(fs);
  const states: Record<number, SuppressionState> = {
    1: { pending: "", suppressDebugBlock: false },
    2: { pending: "", suppressDebugBlock: false },
  };

  fs.writeSync = ((fd: number, data: unknown, ...args: unknown[]) => {
    if (fd !== 1 && fd !== 2) {
      return originalWriteSync(fd, data as never, ...(args as never[]));
    }

    const text = coerceWriteSyncDataToString(data);
    if (text === null) {
      return originalWriteSync(fd, data as never, ...(args as never[]));
    }

    const filtered = filterDebugChunk(states[fd], text, shouldSuppressLine);
    if (filtered.length === 0) {
      return Buffer.byteLength(text, "utf8");
    }

    const chunk = Buffer.from(filtered, "utf8");
    return originalWriteSync(fd, chunk, 0, chunk.length, null);
  }) as typeof fs.writeSync;

  return () => {
    fs.writeSync = originalWriteSync as typeof fs.writeSync;
  };
}

function coerceWriteSyncDataToString(data: unknown): string | null {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return null;
}

function filterDebugChunk(
  state: SuppressionState,
  chunk: string,
  shouldSuppressLine: (line: string) => boolean,
): string {
  const combined = `${state.pending}${chunk}`;
  const parts = combined.split("\n");
  state.pending = parts.pop() ?? "";

  let output = "";
  for (const line of parts) {
    if (state.suppressDebugBlock) {
      if (line.trim() === "}") {
        state.suppressDebugBlock = false;
      }
      continue;
    }

    if (isPrismaDebugHeader(line)) {
      state.suppressDebugBlock = true;
      continue;
    }

    if (shouldSuppressLine(line)) {
      continue;
    }

    output += `${line}\n`;
  }

  if (!state.suppressDebugBlock) {
    if (isLikelyPartialPrismaDebugHeader(state.pending)) {
      return output;
    }
    if (!shouldSuppressLine(state.pending)) {
      output += state.pending;
    }
    state.pending = "";
  }

  return output;
}

function isPrismaDebugHeader(line: string): boolean {
  return /\bDEBUG\b/.test(line) && line.includes("prisma.query");
}

function isLikelyPartialPrismaDebugHeader(line: string): boolean {
  return line.includes("DEBUG") || line.includes("prisma.query") || line.includes("prisma: {");
}
