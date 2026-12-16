import { getSnapshot } from "mobx-state-tree";
import { registerTileTypes } from "../../register-tile-types";
import { DocumentContentModel } from "../../models/document/document-content";
import { DataflowContentModelType } from "../../plugins/dataflow/model/dataflow-content";
import threeNodeDocument from "../../plugins/dataflow/test-docs/dataflow-1-three-node.json";
import { currentTutorHighlight } from "./highlight-target";

const kTileId = "2cLNVyjzmhF5Mij-";
const kNodeId = "5haJQFkoaTjRcZTl";
const highlight = { tileId: kTileId, objectId: kNodeId, label: "Sensor", documentId: "doc", basisRevision: "r1" };

describe("currentTutorHighlight", () => {
  beforeAll(() => registerTileTypes(["Dataflow"]));

  const makeContent = () => DocumentContentModel.create(threeNodeDocument as any);

  it("keeps a highlight whose document and Dataflow node are current", () => {
    const content = makeContent();
    expect(currentTutorHighlight(highlight, "doc", getSnapshot(content))).toBe(true);
    expect(currentTutorHighlight({ ...highlight, basisRevision: "older" }, "doc", getSnapshot(content))).toBe(true);
  });

  it("drops a highlight once its node is removed", () => {
    const content = makeContent();
    const dataflow = content.getTile(kTileId)!.content as DataflowContentModelType;
    dataflow.program.removeNode(kNodeId);
    expect(currentTutorHighlight(highlight, "doc", getSnapshot(content))).toBe(false);
  });

  it("drops a highlight bound to another document, or with no document to check", () => {
    expect(currentTutorHighlight(highlight, "other-doc", getSnapshot(makeContent()))).toBe(false);
    expect(currentTutorHighlight(highlight, "doc", undefined)).toBe(false);
  });

  it("keeps a highlight that carries no document binding", () => {
    expect(currentTutorHighlight({ tileId: "t", objectId: "n", label: "Node" }, undefined, undefined)).toBe(true);
  });
});
