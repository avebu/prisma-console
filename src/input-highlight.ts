import { parse } from "@babel/parser";

type TokenLike = {
  start?: number;
  end?: number;
  type?: { label?: string };
  value?: unknown;
};

const ANSI = {
  reset: "\u001B[0m",
  keyword: "\u001B[35m",
  identifier: "\u001B[36m",
  functionName: "\u001B[94m",
  number: "\u001B[33m",
  string: "\u001B[32m",
  operator: "\u001B[90m",
  punctuation: "\u001B[37m"
} as const;

const KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "async",
  "await",
  "return",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "function",
  "class",
  "new",
  "try",
  "catch",
  "finally",
  "throw",
  "import",
  "from",
  "export",
  "default",
  "true",
  "false",
  "null",
  "undefined",
  "typeof",
  "instanceof",
  "in",
  "of"
]);

const OPERATOR_TOKENS = new Set([
  "=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "&&",
  "||",
  "!",
  "??",
  "?.",
  "=>",
  ":",
  "?"
]);

const PUNCTUATION_TOKENS = new Set(["(", ")", "[", "]", "{", "}", ",", ".", ";"]);

export function highlightInputLine(line: string): string {
  if (line.length === 0) {
    return line;
  }

  const tokens = getTokens(line);
  if (tokens.length === 0) {
    return line;
  }

  let output = "";
  let index = 0;

  for (const token of tokens) {
    if (token.start == null || token.end == null || token.start < index || token.end > line.length) {
      continue;
    }

    if (token.start > index) {
      output += line.slice(index, token.start);
    }

    const text = line.slice(token.start, token.end);
    output += applyColor(text, token, line, token.start, token.end);
    index = token.end;
  }

  if (index < line.length) {
    output += line.slice(index);
  }

  return output;
}

function getTokens(line: string): TokenLike[] {
  try {
    const ast = parse(line, {
      sourceType: "unambiguous",
      errorRecovery: true,
      tokens: true,
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      plugins: ["typescript", "jsx"]
    });

    return ((ast as unknown as { tokens?: TokenLike[] }).tokens ?? []).filter(
      (token) => token.type?.label !== "eof"
    );
  } catch {
    return [];
  }
}

function applyColor(
  tokenText: string,
  token: TokenLike,
  line: string,
  start: number,
  end: number
): string {
  const label = token.type?.label ?? "";

  if (KEYWORDS.has(tokenText)) {
    return colorize(tokenText, ANSI.keyword);
  }

  if (label === "name") {
    const nextChar = nextNonSpace(line, end);
    if (nextChar === "(") {
      return colorize(tokenText, ANSI.functionName);
    }

    return colorize(tokenText, ANSI.identifier);
  }

  if (label === "num") {
    return colorize(tokenText, ANSI.number);
  }

  if (label === "string" || label === "template" || label === "regexp") {
    return colorize(tokenText, ANSI.string);
  }

  if (OPERATOR_TOKENS.has(tokenText) || label === "=>") {
    return colorize(tokenText, ANSI.operator);
  }

  if (PUNCTUATION_TOKENS.has(tokenText)) {
    return colorize(tokenText, ANSI.punctuation);
  }

  return tokenText;
}

function nextNonSpace(line: string, start: number): string | null {
  for (let index = start; index < line.length; index += 1) {
    const char = line[index];
    if (!/\s/.test(char)) {
      return char;
    }
  }
  return null;
}

function colorize(value: string, color: string): string {
  return `${color}${value}${ANSI.reset}`;
}
