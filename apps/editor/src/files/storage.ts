import type { SavedArchive } from "@pamatcad/sdk";

export type RecentDocument = {
  id: string;
  name: string;
  kind: "autosave" | "manual";
  modifiedAt: number;
  size?: number;
  openedAt: number;
  thumbnail: string;
  parent?: string;
};
export type StoredDocument = { entry: RecentDocument; base64: string };
export type SaveDocument = { archive: SavedArchive; recoveryId?: string; destination?: string };
export type StorageFolder = { id: string; name: string; parent: string | null };
export type StorageDirectory = StorageFolder & { path?: string; folders: StorageFolder[]; files: RecentDocument[] };
export type StorageStatus = { total?: number; available?: number; persistent?: boolean };
export type BrowseOptions = { showHidden?: boolean };

// Add formats here as their readers become available; unknown files remain browsable.
export const documentFormats = [{ id: "pamatcad", extensions: ["pamatcad"] }] as const;
export function documentFormat(entry: RecentDocument) {
  if (!entry.id.startsWith("file:")) return documentFormats[0];
  const extension = entry.id.split(/[\\/]/).at(-1)?.split(".").at(-1)?.toLowerCase();
  return documentFormats.find(format => format.extensions.some(value => value === extension));
}

/** Runtime-owned destinations; archives retain the shared public format. */
export interface DocumentStorage {
  chooseOpen(): Promise<StoredDocument | null>;
  write(save: SaveDocument): Promise<RecentDocument>;
  read(id: string): Promise<StoredDocument>;
  remember(entry: RecentDocument): Promise<void>;
  list(): Promise<RecentDocument[]>;
  forget(id: string): Promise<void>;
  delete(id: string, folder?: boolean, preserve?: string): Promise<void>;
  browse(id?: string, options?: BrowseOptions): Promise<StorageDirectory>;
  status(folder: string): Promise<StorageStatus>;
  requestPersistence?(): Promise<boolean>;
  createFolder(parent: string, name: string): Promise<void>;
  renameFolder(id: string, name: string): Promise<StorageFolder>;
  thumbnail?(id: string): Promise<string>;
  destination(parent: string, name: string): Promise<{id:string;exists:boolean}>;
  rename(id: string, name: string): Promise<RecentDocument>;
  download(entry: RecentDocument): Promise<void>;
}

export function documentName(name: string, stripExtension = true): string {
  const value = stripExtension ? name.trim().replace(/\.pamatcad$/i, "") : name.trim();
  if (!value || value === "." || value === ".." || /[\\/\x00-\x1f<>:"|?*]/.test(value) || /[. ]$/.test(value)) throw new Error("Enter a valid filename.");
  return value;
}

export async function createDocumentStorage(): Promise<DocumentStorage> {
  return import.meta.env.MODE === "desktop"
    ? new (await import("./native-storage")).NativeDocumentStorage()
    : new (await import("./browser-storage")).BrowserDocumentStorage();
}
