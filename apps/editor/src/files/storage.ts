import type { SavedArchive } from "@pamatcad/sdk";

export type RecentDocument = {
  id: string;
  name: string;
  kind: "autosave" | "manual";
  modifiedAt: number;
  openedAt: number;
  thumbnail: string;
};
export type StoredDocument = { entry: RecentDocument; base64: string };
export type SaveDocument = { archive: SavedArchive; recoveryId?: string; destination?: string };

/** Runtime-owned destinations. Save without a destination selects managed recovery storage. */
export interface DocumentStorage {
  chooseSave(name: string): Promise<string | null>;
  chooseOpen(): Promise<StoredDocument | null>;
  write(save: SaveDocument): Promise<RecentDocument>;
  read(id: string): Promise<StoredDocument>;
  remember(entry: RecentDocument): Promise<void>;
  list(): Promise<RecentDocument[]>;
  remove(entry: RecentDocument): Promise<void>;
}

/** Platform selection lives only at the composition boundary. */
export async function createDocumentStorage(): Promise<DocumentStorage> {
  return import.meta.env.MODE === "desktop"
    ? new (await import("./native-storage")).NativeDocumentStorage()
    : new (await import("./browser-storage")).BrowserDocumentStorage();
}
