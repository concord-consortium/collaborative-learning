import { getSnapshot } from "mobx-state-tree";
import { TileContentModel } from "../tiles/tile-content";
import { registerTileContentInfo } from "../tiles/tile-content-info";
import { DocumentContentModel } from "./document-content";

const kDefaultHeight = 300;

// Two tile types with the same default height: one exports a row height that differs from it,
// one never exports a row height.
const RowHeightTestContent = TileContentModel
  .named("RowHeightTestContent")
  .props({ type: "RowHeightTest" })
  .views(self => ({
    exportJson() { return JSON.stringify(getSnapshot(self)); }
  }));
registerTileContentInfo({
  type: "RowHeightTest",
  modelClass: RowHeightTestContent,
  defaultContent: () => RowHeightTestContent.create(),
  defaultHeight: kDefaultHeight,
  exportNonDefaultHeight: true
});

const NoRowHeightTestContent = TileContentModel
  .named("NoRowHeightTestContent")
  .props({ type: "NoRowHeightTest" })
  .views(self => ({
    exportJson() { return JSON.stringify(getSnapshot(self)); }
  }));
registerTileContentInfo({
  type: "NoRowHeightTest",
  modelClass: NoRowHeightTestContent,
  defaultContent: () => NoRowHeightTestContent.create(),
  defaultHeight: kDefaultHeight
});

function exportWithRowHeight(tileType: string, height: number) {
  const doc = DocumentContentModel.create({});
  const { rowId } = doc.addTile(tileType)!;
  doc.getRow(rowId)!.setRowHeight(height);
  return JSON.parse(doc.exportAsJson());
}

describe("Row heights in an exported document", () => {
  describe("for a tile type with exportNonDefaultHeight", () => {
    it("keeps a row height that differs from the default, and it comes back on import", () => {
      const exported = exportWithRowHeight("RowHeightTest", kDefaultHeight + 200);
      expect(exported.tiles[0].layout).toEqual({ height: kDefaultHeight + 200 });

      const reopened = DocumentContentModel.create(exported);
      expect(reopened.getRowByIndex(0)?.height).toBe(kDefaultHeight + 200);
    });

    it("leaves the default row height out", () => {
      const exported = exportWithRowHeight("RowHeightTest", kDefaultHeight);
      expect(exported.tiles[0].layout).toBeUndefined();
    });
  });

  it("leaves the row height out for a tile type without exportNonDefaultHeight", () => {
    const exported = exportWithRowHeight("NoRowHeightTest", kDefaultHeight + 200);
    expect(exported.tiles[0].layout).toBeUndefined();
  });
});
