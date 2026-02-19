import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";

export function loadEnvFiles(cwd: string, schemaPath?: string): string[] {
  const loaded: string[] = [];
  const candidates = [path.join(cwd, ".env"), path.join(cwd, ".env.local")];

  if (schemaPath) {
    const schemaDir = path.dirname(path.resolve(cwd, schemaPath));
    candidates.push(path.join(schemaDir, ".env"), path.join(schemaDir, ".env.local"));
  }

  for (const candidate of dedupe(candidates)) {
    if (!fs.existsSync(candidate)) {
      continue;
    }
    dotenv.config({ path: candidate, override: false });
    loaded.push(candidate);
  }

  return loaded;
}

function dedupe(values: string[]): string[] {
  return Array.from(new Set(values));
}
