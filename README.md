# @avebu/prisma-console

REPL for Prisma ORM

## Install

```bash
npm i -D @avebu/prisma-console
```

Or run directly:

```bash
npx prisma-console
```

## Usage

```bash
prisma-console [options]
```

### Options

- `--cwd <path>`: run as if launched from this directory
- `--client <path>`: explicit module exporting Prisma client instance/class
- `--db <url>`: datasource URL used to instantiate `PrismaClient`
- `--schema <path>`: optional Prisma schema path
- `--no-color`: disable color output
- `--quiet`: reduce startup banner/logs (useful in CI/tests)
- `--help`, `--version`

## REPL Symbols

- `db`: PrismaClient instance
- `prisma`: alias of `db`
- `Prisma`: Prisma namespace export when available

Promise-returning expressions are auto-awaited, so this works without `await`:

```ts
db.user.findFirst()
```

## Dot Commands

- `.help`: list commands
- `.models`: list models
- `.tables`: alias of `.models`
- `.time on|off`: toggle query timing logs
- `.last`: show last query metadata
- `.env`: show loaded env file paths
- `.reload`: recreate Prisma client
- `.connect`: call `db.$connect()`
- `.disconnect`: call `db.$disconnect()`
- `.clear`: clear screen
- `.exit`: exit

## Behavior

- Tries `@prisma/client` first (from target cwd), then fallback module paths:
  - `src/db.(ts|js)`
  - `src/prisma.(ts|js)`
  - `src/lib/prisma.(ts|js)`
  - `prisma/client.(ts|js)`
  - `db.(ts|js)`
  - `prisma.(ts|js)`
- Supports default export and named exports (`db`, `prisma`, `client`)
- If no known path matches, scans project source files for likely `new PrismaClient(...)` modules
- Resolves TypeScript path aliases from local `tsconfig.json`/`jsconfig.json` while loading discovered modules
- Registers a TypeScript runtime loader only when `.ts` modules are imported
- Loads `.env` and `.env.local` without overwriting existing vars
- Suppresses common debug logger envs by default (`DEBUG`, `LOG_LEVEL`, `PINO_LOG_LEVEL`) to keep SQL output clean.
  - Set `PRISMA_CONSOLE_ALLOW_DEBUG=1` to keep your app's debug logging unchanged.
- History is persisted per project using hashed files under home directory:
  - `~/.prisma-console-history-<hash>`
  - disable with `PRISMA_CONSOLE_HISTORY=0`
- Calls `db.$disconnect()` on exit/signals (best effort)

## Development

```bash
npm run test
npm run build
npm run typecheck
npm run lint
```

## Contributing

See [CONTRIBUTION.md](./CONTRIBUTION.md) for the full contribution guide.

## Troubleshooting

### Prisma client not found

- Install `@prisma/client`
- Run `prisma generate`
- Or pass an explicit path: `prisma-console --client src/db.ts`

### TypeScript module import issues

- Ensure the client module is reachable from `--cwd`
- Prefer explicit module path with `--client`

### ESM/CJS notes

- `@prisma/client` and custom modules are loaded with CJS first and ESM fallback
- TS files are transpiled at runtime only when needed

## License

MIT
