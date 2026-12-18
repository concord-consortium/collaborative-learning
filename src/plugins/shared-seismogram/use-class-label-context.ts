import { useStores } from "../../hooks/use-stores";
import { IStores } from "../../models/stores/stores";
import { IClassLabelContext } from "../../models/stores/seismic/class-labels";

/**
 * Returns what the class label service needs to read and write the class's labels, or undefined
 * when this tile must not talk to Firestore about them. Only the current user's own individual
 * document, open for editing, gets a context: every other view (read-only, a classmate's or a
 * teacher's view, group and concurrent documents) shows the dataset as it was last saved.
 */
export function getClassLabelContext(
  stores: IStores, tileId: string | undefined, readOnly: boolean | undefined
): IClassLabelContext | undefined {
  if (readOnly || !tileId) return;

  const { db, user, documents } = stores;
  if (!db.firestore.isConnected || !user.classHash || !user.id) return;

  const document = documents.findDocumentOfTile(tileId);
  if (!document || document.uid !== user.id || document.groupId || document.concurrent) return;

  return { firestoreRoot: db.firestore.getRootFolder(), userId: user.id, classHash: user.classHash };
}

export function useClassLabelContext(
  tileId: string | undefined, readOnly: boolean | undefined
): IClassLabelContext | undefined {
  return getClassLabelContext(useStores(), tileId, readOnly);
}
