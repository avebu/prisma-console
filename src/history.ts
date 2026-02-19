import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";

export function getHistoryPath(cwd: string): string {
  const hash = crypto.createHash("sha256").update(cwd).digest("hex").slice(0, 12);
  return path.join(os.homedir(), `.prisma-console-history-${hash}`);
}

export function isHistoryEnabled(): boolean {
  return process.env.PRISMA_CONSOLE_HISTORY !== "0";
}
