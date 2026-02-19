// @ts-nocheck
import { PrismaClient } from "@/lib/prisma-client";
import { createTag } from "@/utils/helpers";

const db = new PrismaClient();
void createTag();

export { db, db as prisma, db as client };
export default db;
