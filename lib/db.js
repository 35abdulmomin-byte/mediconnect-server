import "dotenv/config";
import { MongoClient, ServerApiVersion } from "mongodb";
import { attachDatabasePool } from "@vercel/functions";

const globalForMongo = globalThis;

if (!globalForMongo.mongoClient) {
  const client = new MongoClient(process.env.MONGODB_URI, {
    serverApi: { version: ServerApiVersion.v1, strict: false, deprecationErrors: true },
    serverSelectionTimeoutMS: 10000,
  });
  // Vercel-এ অলস সংযোগ suspend হওয়ার আগে ঠিকভাবে বন্ধ করা হয়
  if (process.env.VERCEL) attachDatabasePool(client);
  globalForMongo.mongoClient = client;
}

export const db = globalForMongo.mongoClient.db(process.env.DB_NAME);