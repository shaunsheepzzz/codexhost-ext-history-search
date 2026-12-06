import { parentPort, workerData } from "node:worker_threads";
import { HistoryDatabase } from "./history-database.mjs";
import { rebuildIndex } from "./indexer.mjs";

let database;
try {
  if (!workerData || typeof workerData !== "object") {
    throw new Error("Missing worker configuration");
  }
  database = new HistoryDatabase(workerData.databasePath);
  const result = await rebuildIndex(database, workerData);
  parentPort?.postMessage({ ok: true, result });
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
} finally {
  database?.close();
}
