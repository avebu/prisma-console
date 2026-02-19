type MiddlewareParams = {
  model: string;
  action: string;
  args?: unknown;
  query: (args?: unknown) => Promise<unknown>;
};

type Middleware = (params: MiddlewareParams, next: (params: MiddlewareParams) => Promise<unknown>) => Promise<unknown>;

class FixtureClient {
  private middlewares: Middleware[] = [];

  item = {
    findFirst: () =>
      this.execute({
        model: "Item",
        action: "findFirst",
        query: async () => ({ id: 1, label: "fixture-two" })
      })
  };

  $use(middleware: Middleware): void {
    this.middlewares.push(middleware);
  }

  async $connect(): Promise<void> {
    return Promise.resolve();
  }

  async $disconnect(): Promise<void> {
    return Promise.resolve();
  }

  private async execute(params: MiddlewareParams): Promise<unknown> {
    let index = -1;
    const run = async (nextParams: MiddlewareParams): Promise<unknown> => {
      index += 1;
      const middleware = this.middlewares[index];
      if (middleware) {
        return middleware(nextParams, run);
      }
      return nextParams.query(nextParams.args);
    };

    return run(params);
  }
}

const db = new FixtureClient();

export { db, db as prisma, db as client };
export default db;
