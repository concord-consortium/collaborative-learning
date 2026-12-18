import { autorun } from "mobx";
import { registerTileTypes } from "../../register-tile-types";
import { DocumentContentModel } from "../../models/document/document-content";
import { DataflowContentModelType } from "../../plugins/dataflow/model/dataflow-content";
import threeNodeDocument from "../../plugins/dataflow/test-docs/dataflow-1-three-node.json";
import { currentTutorHighlight, dataflowNodeLookup } from "./highlight-target";

const kTileId = "2cLNVyjzmhF5Mij-";
const kNodeId = "5haJQFkoaTjRcZTl";
const highlight = { tileId: kTileId, objectId: kNodeId, label: "Sensor", documentId: "doc", basisRevision: "r1" };

describe("currentTutorHighlight", () => {
  beforeAll(() => registerTileTypes(["Dataflow"]));

  const makeContent = () => DocumentContentModel.create(threeNodeDocument as any);
  const dataflowOf = (content: ReturnType<typeof makeContent>) =>
    content.getTile(kTileId)!.content as DataflowContentModelType;

  it("keeps a highlight whose document and Dataflow node are current", () => {
    const hasNode = dataflowNodeLookup(makeContent());
    expect(currentTutorHighlight(highlight, "doc", hasNode)).toBe(true);
    expect(currentTutorHighlight({ ...highlight, basisRevision: "older" }, "doc", hasNode)).toBe(true);
  });

  it("drops a highlight once its node is removed", () => {
    const content = makeContent();
    dataflowOf(content).program.removeNode(kNodeId);
    expect(currentTutorHighlight(highlight, "doc", dataflowNodeLookup(content))).toBe(false);
  });

  it("drops a highlight whose tile is missing or is not Dataflow", () => {
    const hasNode = dataflowNodeLookup(makeContent());
    expect(currentTutorHighlight({ ...highlight, tileId: "missing" }, "doc", hasNode)).toBe(false);
    const notDataflow = dataflowNodeLookup({ getTileContent: () => ({ type: "Text" }) });
    expect(currentTutorHighlight(highlight, "doc", notDataflow)).toBe(false);
  });

  it("drops a highlight bound to another document, or with no document to check", () => {
    expect(currentTutorHighlight(highlight, "other-doc", dataflowNodeLookup(makeContent()))).toBe(false);
    expect(currentTutorHighlight(highlight, "doc", undefined)).toBe(false);
  });

  it("keeps a highlight that carries no document binding", () => {
    expect(currentTutorHighlight({ tileId: "t", objectId: "n", label: "Node" }, undefined, undefined)).toBe(true);
  });

  it("is re-checked when its node is removed but not on each program tick", () => {
    const content = makeContent();
    const hasNode = dataflowNodeLookup(content);
    const results: boolean[] = [];
    const dispose = autorun(() => results.push(currentTutorHighlight(highlight, "doc", hasNode)));
    dataflowOf(content).program.addNewTick("tick-1");
    dataflowOf(content).program.addNewTick("tick-2");
    expect(results).toEqual([true]);
    dataflowOf(content).program.removeNode(kNodeId);
    expect(results).toEqual([true, false]);
    dispose();
  });
});
