// SPDX-License-Identifier: MPL-2.0
// A small promise wrapper over IndexedDB: the takes (recordings) and the sample bank backups stay on this device.

const DB = "loom-companion", VERSION = 1;

/**
 * Opens (and on first use creates) the database.
 * @return {Promise<IDBDatabase>} The open database.
 */
function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("takes")) db.createObjectStore("takes", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("backups")) db.createObjectStore("backups", { keyPath: "id", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let dbp = null;

/**
 * Runs one request in a transaction on a store.
 * @param {string} store "takes" or "backups".
 * @param {IDBTransactionMode} mode "readonly" or "readwrite".
 * @param {function(IDBObjectStore): IDBRequest} fn Makes the request.
 * @return {Promise<*>} The request's result.
 */
async function run(store, mode, fn) {
  dbp = dbp || open();
  const db = await dbp;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Every record of a store, oldest first.
 * @param {string} store "takes" or "backups".
 * @return {Promise<Array<Object>>} The records.
 */
export const all = (store) => run(store, "readonly", (s) => s.getAll());

/**
 * Adds or replaces a record.
 * @param {string} store "takes" or "backups".
 * @param {Object} rec The record (with `id` to replace one).
 * @return {Promise<number>} Its id.
 */
export const put = (store, rec) => run(store, "readwrite", (s) => s.put(rec));

/**
 * Deletes a record.
 * @param {string} store "takes" or "backups".
 * @param {number} id Its id.
 * @return {Promise<void>} Done.
 */
export const del = (store, id) => run(store, "readwrite", (s) => s.delete(id));
