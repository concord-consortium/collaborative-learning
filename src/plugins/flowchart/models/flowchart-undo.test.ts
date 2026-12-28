import { getSnapshot, Instance } from "mobx-state-tree";
import { createDocumentModel } from "../../../models/document/document";
import { ProblemDocument } from "../../../models/document/document-types";
import { TreeManager } from "../../../models/history/tree-manager";
import { expectEntryToBeComplete } from "../../../models/history/undo-store-test-utils";
import { FlowchartContentModelType } from "./flowchart-content";

import "../flowchart-registration";

jest.mock("../components/flowchart-tile", () => ({ FlowchartToolComponent: () => null }));
jest.mock("../flowchart-logging", () => ({ logFlowchartEvent: jest.fn() }));
jest.mock("../../../models/document/log-document-event", () => ({ logDocumentEvent: jest.fn() }));

function setup() {
  const document = createDocumentModel({
    type: ProblemDocument, uid: "1", key: "test", createdAt: 1, content: {}, visibility: "public"
  });
  const tileId = document.addTile("Flowchart")!.tileId;
  const content = document.content!.getTile(tileId)!.content as FlowchartContentModelType;
  // Kept as ids, since undo and redo replace the models themselves.
  const a = content.addNode("rectangle", { x: 0, y: 0 }).id;
  const b = content.addNode("diamond", { x: 200, y: 0 }).id;
  const wire = content.addWire({ node: a, point: "right" }, { node: b, point: "left" }, "end").id;
  document.treeMonitor!.enableMonitoring();
  const manager = document.treeManagerAPI as Instance<typeof TreeManager>;

  // Each action, undo and redo adds one history entry.
  let entries = 0;
  const settle = () => expectEntryToBeComplete(manager, ++entries);
  const snapshot = () => getSnapshot(content);

  /** Runs `act` as one history entry, then checks one undo restores the content and one redo repeats it. */
  async function expectOneUndoStep(act: () => void) {
    const before = snapshot();
    act();
    await settle();
    const after = snapshot();
    expect(after).not.toEqual(before);

    document.undoLastAction();
    await settle();
    expect(snapshot()).toEqual(before);

    document.redoLastAction();
    await settle();
    expect(snapshot()).toEqual(after);
  }

  return { content, manager, a, b, wire, expectOneUndoStep };
}

describe("Flowchart undo and redo", () => {
  it("undoes and redoes adding a shape", async () => {
    const { content, manager, expectOneUndoStep } = setup();
    await expectOneUndoStep(() => content.addNode("rectangle"));
    expect(manager.document.history[0].modelActionKey).toBe("FlowchartTool.addNode");
  });

  it("undoes and redoes adding a wire", async () => {
    const { content, a, b, expectOneUndoStep } = setup();
    await expectOneUndoStep(() => content.addWire({ node: b, point: "bottom" }, { node: a, point: "top" }, "both"));
    expect(content.wireList).toHaveLength(2);
  });

  it("undoes deleting a shape and its wires in one step", async () => {
    const { content, a, wire, expectOneUndoStep } = setup();
    content.setSelectedIds([a]);
    await expectOneUndoStep(() => content.deleteSelection());
    expect(content.getNode(a)).toBeUndefined();
    expect(content.wires.get(wire)).toBeUndefined();
  });

  it("undoes and redoes deleting a wire", async () => {
    const { content, wire, expectOneUndoStep } = setup();
    content.setSelectedIds([wire]);
    await expectOneUndoStep(() => content.deleteSelection());
    expect(content.wires.get(wire)).toBeUndefined();
  });

  it("undoes moving several shapes in one step", async () => {
    const { content, a, b, expectOneUndoStep } = setup();
    await expectOneUndoStep(() => content.moveNodes([{ id: a, x: 10, y: 20 }, { id: b, x: 300, y: 40 }]));
  });

  it("undoes a shape's label and size in one step", async () => {
    const { content, a, expectOneUndoStep } = setup();
    await expectOneUndoStep(() => content.setNodeLabel(a, "Start", { width: 150, height: 80 }));
  });

  it("undoes and redoes changing a wire's label and ends", async () => {
    const { content, a, b, wire, expectOneUndoStep } = setup();
    await expectOneUndoStep(() => content.setWireLabel(wire, "yes"));
    await expectOneUndoStep(() =>
      content.setWireEnds(wire, { node: a, point: "bottom" }, { node: b, point: "top" }));
  });

  it("records no history for selection or the wire tool", async () => {
    const { content, manager, a } = setup();
    content.setSelectedIds([a]);
    content.setWireTool("end");
    content.addNode("rectangle");
    await expectEntryToBeComplete(manager, 1);
    expect(manager.document.history[0].modelActionKey).toBe("FlowchartTool.addNode");
  });
});
