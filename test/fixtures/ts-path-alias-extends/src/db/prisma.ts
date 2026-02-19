// @ts-nocheck
import { marker } from "@config/constants";

class FixtureClient {
  item = {
    findFirst: async () => ({ id: 7, label: marker })
  };

  async $connect(): Promise<void> {}
  async $disconnect(): Promise<void> {}
}

const db = new FixtureClient();
export default db;
export { db };
