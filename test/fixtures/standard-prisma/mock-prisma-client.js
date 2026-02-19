class PrismaClient {
  constructor() {
    this._middlewares = [];
    this._eventListeners = {
      query: []
    };
    this._connected = false;
    this._runtimeDataModel = {
      models: {
        User: {},
        Post: {}
      }
    };

    this.user = {
      findFirst: (args) => this._execute({ model: "User", action: "findFirst", args, query: async () => null }),
      findMany: (args) => this._execute({ model: "User", action: "findMany", args, query: async () => [] })
    };

    this.post = {
      findFirst: (args) =>
        this._execute({
          model: "Post",
          action: "findFirst",
          args,
          query: async () => ({ id: 1, title: "Hello", authorId: 1 })
        })
    };
  }

  async _execute(params) {
    let index = -1;
    const runner = async (nextParams) => {
      index += 1;
      const middleware = this._middlewares[index];
      if (middleware) {
        return middleware(nextParams, runner);
      }
      await new Promise((resolve) => setTimeout(resolve, 2));
      const result = await nextParams.query(nextParams.args);
      const sql = `SELECT * FROM "${nextParams.model}" LIMIT 1`;
      for (const listener of this._eventListeners.query) {
        listener({
          query: sql,
          params: "[]",
          duration: 2.1,
          target: "quaint:sqlite",
          timestamp: new Date()
        });
      }
      return result;
    };

    return runner(params);
  }

  $use(middleware) {
    this._middlewares.push(middleware);
  }

  async $connect() {
    this._connected = true;
  }

  async $disconnect() {
    this._connected = false;
  }

  $on(event, callback) {
    if (!this._eventListeners[event]) {
      this._eventListeners[event] = [];
    }
    this._eventListeners[event].push(callback);
  }
}

const Prisma = {
  dmmf: {
    datamodel: {
      models: [{ name: "User" }, { name: "Post" }]
    }
  }
};

module.exports = {
  PrismaClient,
  Prisma
};
