import { execa } from "execa";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import stripAnsi from "strip-ansi";
import { describe, expect, it } from "vitest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const cliEntrypoint = path.join(repoRoot, "src", "cli.ts");

function fixturePath(name: string): string {
  return path.join(repoRoot, "test", "fixtures", name);
}

async function prepareStandardFixture(): Promise<void> {
  const fixtureRoot = fixturePath("standard-prisma");
  const moduleDir = path.join(fixtureRoot, "node_modules", "@prisma", "client");
  const source = await fs.readFile(path.join(fixtureRoot, "mock-prisma-client.js"), "utf8");
  await fs.mkdir(moduleDir, { recursive: true });
  await fs.writeFile(path.join(moduleDir, "index.js"), source, "utf8");
}

async function runConsole(args: string[], commands: string[]) {
  const subprocess = execa(
    process.execPath,
    ["--no-warnings", "--import", "tsx", cliEntrypoint, ...args],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        FORCE_COLOR: "0",
        PRISMA_CONSOLE_HISTORY: "0"
      },
      all: true,
      reject: false,
      timeout: 20000
    }
  );

  let output = "";
  subprocess.all?.on("data", (chunk) => {
    output += chunk.toString();
  });

  let promptCount = 0;
  if (commands.length > 0) {
    await waitFor(() => {
      const nextPromptCount = countPrompts(output);
      if (nextPromptCount <= 0) {
        return false;
      }
      promptCount = nextPromptCount;
      return true;
    });
  }

  for (const command of commands) {
    subprocess.stdin?.write(`${command}\n`);
    if (command.trim() === ".exit") {
      break;
    }

    const expectedPromptCount = promptCount + 1;
    await waitFor(() => {
      const nextPromptCount = countPrompts(output);
      if (nextPromptCount < expectedPromptCount) {
        return false;
      }
      promptCount = nextPromptCount;
      return true;
    });
  }

  if (commands.length > 0 && commands.at(-1) !== ".exit") {
    subprocess.stdin?.write(".exit\n");
  }
  subprocess.stdin?.end();

  const result = await subprocess;

  return {
    exitCode: result.exitCode,
    output: stripAnsi(output)
  };
}

function countPrompts(output: string): number {
  return (output.match(/prisma> /g) ?? []).length;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (condition()) {
      return;
    }
    await sleep(20);
  }
  throw new Error("Timed out waiting for REPL output");
}

describe("prisma-console CLI", () => {
  it("starts in a standard Prisma project and auto-awaits query expressions", async () => {
    await prepareStandardFixture();

    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("standard-prisma"), "--no-color", "--quiet"],
      [
        "db",
        "db.user.findFirst()",
        ".models",
        ".time on",
        "db.user.findFirst()",
        ".last",
        ".query",
        ".exit"
      ]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("PrismaClient");
    expect(output).toContain("null");
    expect(output).toContain("User");
    expect(output).toMatch(/Query User\.findFirst .*ms/i);
    expect(output).toMatch(/Last query: User\.findFirst .*ms/i);
    expect(output).toMatch(/SQL .*ms .*User\.findFirst/i);
    expect(output).toContain('SELECT * FROM "User" LIMIT 1');
  });

  it("creates Prisma client when --db is provided", async () => {
    await prepareStandardFixture();

    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("standard-prisma"), "--db", "file:./custom.db", "--no-color", "--quiet"],
      ["db", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("PrismaClient");
  });

  it("loads a TypeScript-exported client module when @prisma/client cannot be resolved", async () => {
    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("ts-exported-client"), "--no-color", "--quiet"],
      ["db.item.findFirst()", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("fixture-two");
  });

  it("auto-discovers client module outside default paths and resolves tsconfig aliases", async () => {
    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("ts-path-alias-discovery"), "--no-color", "--quiet"],
      ["db.item.findFirst()", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("alias-discovered");
  });

  it("falls back to local client discovery when @prisma/client exists but fails to load", async () => {
    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("broken-prisma-package"), "--no-color", "--quiet"],
      ["db.item.findFirst()", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("fallback-discovered");
  });

  it("loads explicit --client module when tsconfig path aliases are inherited via extends", async () => {
    const { exitCode, output } = await runConsole(
      [
        "--cwd",
        fixturePath("ts-path-alias-extends"),
        "--client",
        "src/db/prisma.ts",
        "--no-color",
        "--quiet"
      ],
      ["db.item.findFirst()", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("from-extends-alias");
  });

  it("fails with a helpful error if no Prisma client can be resolved", async () => {
    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("not-found"), "--no-color", "--quiet"],
      []
    );

    expect(exitCode).not.toBe(0);
    expect(output).toContain("Could not resolve a Prisma Client");
    expect(output).toContain("Install @prisma/client");
    expect(output).toContain("Run prisma generate");
    expect(output).toContain("Use --client path/to/db.ts");
  });

  it("supports timing toggle and last-query output", async () => {
    await prepareStandardFixture();

    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("standard-prisma"), "--no-color", "--quiet"],
      [".time on", "db.user.findFirst()", ".last", ".time off", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("Query timing enabled");
    expect(output).toMatch(/Query User\.findFirst .*ms/i);
    expect(output).toMatch(/Last query: User\.findFirst .*ms/i);
    expect(output).toContain("Query timing disabled");
  });

  it("shows SQL details via .query when debug query events are available", async () => {
    await prepareStandardFixture();

    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("standard-prisma"), "--no-color", "--quiet"],
      ["db.user.findFirst()", ".query", ".sql", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("SQL");
    expect(output).toContain('SELECT * FROM "User" LIMIT 1');
    expect(output).toMatch(/SQL .*ms .*User\.findFirst/i);
  });

  it("lists model names via .models", async () => {
    await prepareStandardFixture();

    const { exitCode, output } = await runConsole(
      ["--cwd", fixturePath("standard-prisma"), "--no-color", "--quiet"],
      [".models", ".exit"]
    );

    expect(exitCode).toBe(0);
    expect(output).toContain("User");
    expect(output).toContain("Post");
  });
});
