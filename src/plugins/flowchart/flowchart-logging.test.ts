import { logFlowchartEvent } from "./flowchart-logging";
import { FlowchartContentModel } from "./models/flowchart-content";
import { logTileChangeEvent } from "../../models/tiles/log/log-tile-change-event";
import { LogEventName } from "../../lib/logger-types";
import { TileModel } from "../../models/tiles/tile-model";
import "./flowchart-registration";

jest.mock("../../models/tiles/log/log-tile-change-event", () => ({ logTileChangeEvent: jest.fn() }));

describe("logFlowchartEvent", () => {
  beforeEach(() => {
    (logTileChangeEvent as jest.Mock).mockClear();
  });

  it("logs a FLOWCHART_TOOL_CHANGE with the tile id, operation and change", () => {
    const content = FlowchartContentModel.create();
    const tile = TileModel.create({ content });
    logFlowchartEvent(content, "addNode", { id: "node-1", shape: "rectangle" });
    expect(logTileChangeEvent).toHaveBeenCalledWith(LogEventName.FLOWCHART_TOOL_CHANGE, {
      tileId: tile.id,
      operation: "addNode",
      change: { id: "node-1", shape: "rectangle" }
    });
  });

  it("logs an empty change when none is given", () => {
    const content = FlowchartContentModel.create();
    TileModel.create({ content });
    logFlowchartEvent(content, "deleteSelection");
    expect(logTileChangeEvent).toHaveBeenCalledWith(LogEventName.FLOWCHART_TOOL_CHANGE,
      expect.objectContaining({ operation: "deleteSelection", change: {} }));
  });

  it("doesn't throw when logging fails", () => {
    const content = FlowchartContentModel.create();
    TileModel.create({ content });
    (logTileChangeEvent as jest.Mock).mockImplementationOnce(() => { throw new Error("logger down"); });
    const consoleError = jest.spyOn(console, "error").mockImplementation(() => null);
    expect(() => logFlowchartEvent(content, "addNode")).not.toThrow();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
