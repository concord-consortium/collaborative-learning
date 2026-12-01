import { DocumentContentModel } from "../../models/document/document-content";
import { FlowchartContentModelType } from "./flowchart-content";
import { kFlowchartDefaultHeight, kFlowchartTileType } from "./flowchart-types";
import "./flowchart-registration";

describe("Flowchart tile in an exported document", () => {
  // The canvas can't be panned, so a taller row has to survive an export, or shapes placed
  // below the default height would be hidden when the document is opened again.
  it("keeps a row height that differs from the default", () => {
    const doc = DocumentContentModel.create({});
    const { rowId, tileId } = doc.addTile(kFlowchartTileType)!;
    doc.getRow(rowId)!.setRowHeight(kFlowchartDefaultHeight + 200);
    const flowchart = doc.getTile(tileId)!.content as FlowchartContentModelType;
    flowchart.addNode("rectangle", { x: 40, y: kFlowchartDefaultHeight + 50 });

    const exported = JSON.parse(doc.exportAsJson());
    expect(exported.tiles[0].layout).toEqual({ height: kFlowchartDefaultHeight + 200 });

    const reopened = DocumentContentModel.create(exported);
    expect(reopened.getRowByIndex(0)?.height).toBe(kFlowchartDefaultHeight + 200);
  });

  it("leaves the default row height out", () => {
    const doc = DocumentContentModel.create({});
    doc.addTile(kFlowchartTileType);
    const exported = JSON.parse(doc.exportAsJson());
    expect(exported.tiles[0].layout).toBeUndefined();
  });
});
