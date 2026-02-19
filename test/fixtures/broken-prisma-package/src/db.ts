class FixtureClient {
  item = {
    findFirst: async () => ({ id: 1, label: "fallback-discovered" })
  };

  async $connect(): Promise<void> {}
  async $disconnect(): Promise<void> {}
}

const db = new FixtureClient();
export default db;
export { db };
