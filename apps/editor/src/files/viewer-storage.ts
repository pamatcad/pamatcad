import type { ViewState } from "../viewport";

export type ViewerState = {
  revision: string;
  parameters: number[];
  branch: string;
  hidden: string[];
  camera: ViewState;
  preview: Blob;
};

// Multiple standalone pages can share a directory.
const publication = window.pamatcadAssets ? location.pathname : new URL(".", document.baseURI).pathname;
let database: Promise<IDBDatabase> | undefined;

export async function viewerState(change?: ViewerState | null): Promise<ViewerState | undefined> {
  const db = await (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("pamatcad-viewer", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("publications");
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error("Browser storage unavailable"));
    open.onsuccess = () => {
      const connection = open.result;
      connection.onversionchange = () => { connection.close(); database = undefined; };
      resolve(connection);
    };
  }));
  return new Promise((resolve, reject) => {
    const tx = db.transaction("publications", change === undefined ? "readonly" : "readwrite");
    const store = tx.objectStore("publications");
    const request = change === undefined ? store.get(publication) :
      change === null ? store.delete(publication) : store.put(change, publication);
    tx.oncomplete = () => resolve(change === undefined ? request.result : undefined);
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Viewer storage failed"));
  });
}
