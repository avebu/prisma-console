import { describe, expect, it } from "vitest";
import { highlightInputLine } from "../src/input-highlight";

describe("highlightInputLine", () => {
  it("adds ANSI colors to common JavaScript tokens", () => {
    const input = "const rows = data.map(r => r.id + 123 + 'x')";
    const output = highlightInputLine(input);

    expect(output).not.toBe(input);
    expect(output).toContain("\u001B[35mconst\u001B[0m");
    expect(output).toContain("\u001B[94mmap\u001B[0m");
    expect(output).toContain("\u001B[33m123\u001B[0m");
    expect(output).toContain("\u001B[32m'x'\u001B[0m");
  });
});
