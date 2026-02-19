import repl from "node:repl";
import vm from "node:vm";

export const SUPPRESS_OUTPUT = Symbol("suppress-output");

export type ReplEvalOptions = {
  onResult?: (value: unknown) => Promise<unknown> | unknown;
};

export function createReplEval(context: vm.Context, options: ReplEvalOptions = {}): repl.REPLEval {
  return (cmd, _context, _filename, callback) => {
    void evaluate(cmd, context)
      .then(async (result) => {
        if (!options.onResult) {
          callback(null, result);
          return;
        }
        const nextResult = await options.onResult(result);
        callback(null, nextResult);
      })
      .catch((error) => {
        if (isRecoverableError(error)) {
          callback(new repl.Recoverable(error as Error), undefined);
          return;
        }
        callback(error as Error, undefined);
      });
  };
}

async function evaluate(rawInput: string, context: vm.Context): Promise<unknown> {
  const input = rawInput.trim();
  if (input.length === 0) {
    return undefined;
  }

  const declarationResult = await tryEvaluateDeclaration(input, context);
  if (declarationResult.matched) {
    return declarationResult.value;
  }

  const assignmentResult = await tryEvaluateAssignment(input, context);
  if (assignmentResult.matched) {
    return assignmentResult.value;
  }

  try {
    const directResult = vm.runInContext(rawInput, context, {
      displayErrors: false
    });
    return await maybeAwait(directResult);
  } catch (error) {
    if (isTopLevelAwaitError(error)) {
      return evaluateAsAsyncWrapped(input, context);
    }
    throw error;
  }
}

async function evaluateAsAsyncWrapped(input: string, context: vm.Context): Promise<unknown> {
  const expressionWrapper = `(async () => (${input}))()`;

  try {
    const expressionResult = vm.runInContext(expressionWrapper, context, {
      displayErrors: false
    });
    return await maybeAwait(expressionResult);
  } catch (error) {
    if (!isSyntaxError(error)) {
      throw error;
    }

    const statementWrapper = `(async () => { ${input}\n })()`;
    const statementResult = vm.runInContext(statementWrapper, context, {
      displayErrors: false
    });
    return maybeAwait(statementResult);
  }
}

async function maybeAwait(value: unknown): Promise<unknown> {
  if (isThenable(value)) {
    return value;
  }
  return value;
}

function isThenable(value: unknown): value is Promise<unknown> {
  return Boolean(value && typeof value === "object" && typeof (value as Promise<unknown>).then === "function");
}

function isTopLevelAwaitError(error: unknown): boolean {
  if (!isSyntaxError(error)) {
    return false;
  }

  const message = (error as Error).message;
  return message.includes("await is only valid") || message.includes("Unexpected reserved word");
}

function isRecoverableError(error: unknown): boolean {
  if (!isSyntaxError(error)) {
    return false;
  }

  const message = (error as Error).message;
  return [
    "Unexpected end of input",
    "Unexpected token",
    "missing ) after argument list",
    "Invalid or unexpected token",
    "Unterminated template literal"
  ].some((part) => message.includes(part));
}

function isSyntaxError(error: unknown): error is SyntaxError {
  return error instanceof SyntaxError;
}

async function tryEvaluateAssignment(
  input: string,
  context: vm.Context
): Promise<{ matched: boolean; value: unknown }> {
  if (isDeclarationAssignment(input)) {
    return { matched: false, value: undefined };
  }

  const assignmentMatch = input.match(/^\s*([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+?);?\s*$/);
  if (!assignmentMatch) {
    return { matched: false, value: undefined };
  }

  const variableName = assignmentMatch[1];
  const rhs = assignmentMatch[2];
  const rhsValue = vm.runInContext(rhs, context, { displayErrors: false });
  const resolved = await maybeAwait(rhsValue);
  const tempKey = "__prisma_console_assignment_value__";
  (context as Record<string, unknown>)[tempKey] = resolved;
  vm.runInContext(`${variableName} = ${tempKey}`, context, { displayErrors: false });
  delete (context as Record<string, unknown>)[tempKey];
  return { matched: true, value: resolved };
}

function isDeclarationAssignment(input: string): boolean {
  return /^\s*(const|let|var)\s+/.test(input);
}

async function tryEvaluateDeclaration(
  input: string,
  context: vm.Context
): Promise<{ matched: boolean; value: unknown }> {
  const declarationMatch = input.match(
    /^\s*(const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+?);?\s*$/
  );
  if (!declarationMatch) {
    return { matched: false, value: undefined };
  }

  const kind = declarationMatch[1];
  const variableName = declarationMatch[2];
  const rhs = declarationMatch[3];

  const rhsValue = vm.runInContext(rhs, context, { displayErrors: false });
  const resolved = await maybeAwait(rhsValue);
  const tempKey = "__prisma_console_declaration_value__";
  (context as Record<string, unknown>)[tempKey] = resolved;
  vm.runInContext(`${kind} ${variableName} = ${tempKey}`, context, { displayErrors: false });
  delete (context as Record<string, unknown>)[tempKey];

  return { matched: true, value: resolved };
}
