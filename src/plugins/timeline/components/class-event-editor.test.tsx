// The tile registration loads uPlot, which needs browser APIs that jsdom lacks
jest.mock("uplot", () => {
  return jest.fn().mockImplementation(() => ({
    setData: jest.fn(),
    setSize: jest.fn(),
    destroy: jest.fn(),
  }));
});

import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DateTime } from "luxon";
import React from "react";
import { TileModelContext } from "../../../components/tiles/tile-api";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { TileModel } from "../../../models/tiles/tile-model";
import { getSharedModelManager } from "../../../models/tiles/tile-environment";
import {
  addLabels, deleteLabel, LabelConflictError, updateLabel
} from "../../../models/stores/seismic/class-label-service";
import { ClassLabel, IClassLabelContext } from "../../../models/stores/seismic/class-labels";
import {
  addModelEventRows, applyLabelsToDataSet, createClassEventsDataSet
} from "../../shared-seismogram/class-events-dataset";
import { SharedSeismogram } from "../../shared-seismogram/shared-seismogram";
import { TimelineContentModel, TimelineContentModelType } from "../models/timeline-content";
import { ClassEventEditor } from "./class-event-editor";

import "../timeline-registration";

jest.mock("../../../models/tiles/tile-environment", () => ({
  ...jest.requireActual("../../../models/tiles/tile-environment"),
  getSharedModelManager: jest.fn()
}));

jest.mock("../../../models/stores/seismic/class-label-service", () => ({
  LabelConflictError: jest.requireActual("../../../models/stores/seismic/class-label-service").LabelConflictError,
  ensureClassDataset: jest.fn(),
  subscribeToLabels: jest.fn(),
  addLabels: jest.fn(),
  updateLabel: jest.fn(),
  deleteLabel: jest.fn()
}));

const mockedGetSharedModelManager = getSharedModelManager as jest.MockedFunction<typeof getSharedModelManager>;
const mockedAddLabels = addLabels as jest.MockedFunction<typeof addLabels>;
const mockedUpdateLabel = updateLabel as jest.MockedFunction<typeof updateLabel>;
const mockedDeleteLabel = deleteLabel as jest.MockedFunction<typeof deleteLabel>;

const ctx: IClassLabelContext = { firestoreRoot: "/demo/x/", userId: "1", classHash: "abc" };
const at = (time: string) => DateTime.fromISO(`2026-02-01T${time}Z`).toMillis();

function label(overrides: Partial<ClassLabel> & Pick<ClassLabel, "id">): ClassLabel {
  return {
    network: "AK", station: "K204", location: "--", channel: "HNZ",
    windowStart: at("01:00:00"), windowEnd: at("01:01:00"), eventType: "Earthquake", kind: "is",
    notes: "", labeledBy: "2", classHash: "abc", createdAt: 1,
    editedBy: null, editedAt: null, deletedBy: null, deletedAt: null, version: 1, modelEvent: null,
    ...overrides
  };
}

describe("ClassEventEditor", () => {
  let content: TimelineContentModelType;

  function renderEditor(labels: ClassLabel[] = []) {
    const dataSet = createClassEventsDataSet();
    addModelEventRows(dataSet, [{
      eventId: "quake-1", modelId: "m1", modelLabel: "Model 1", windowStart: at("01:00:00"),
      windowEnd: at("01:01:00"), eventType: "Earthquake", confidence: 0.9
    }]);
    applyLabelsToDataSet(dataSet, labels);
    const sharedDataSet = SharedDataSet.create({ dataSet });
    const sharedSeismogram = {
      station: { network: "AK", station: "K204", location: "", channel: "HNZ" },
      startTime: DateTime.fromISO("2026-02-01T00:00:00Z"),
      endTime: DateTime.fromISO("2026-02-02T00:00:00Z")
    };
    mockedGetSharedModelManager.mockReturnValue({
      isReady: true,
      getTileSharedModelsByType: (_self: any, type: any) => {
        if (type === SharedSeismogram) return [sharedSeismogram];
        if (type === SharedDataSet) return [sharedDataSet];
        return [];
      }
    } as any);
    content = TimelineContentModel.create({ classDatasetId: "class-abc" });
    const model = TileModel.create({ content });
    return render(
      <TileModelContext.Provider value={model}>
        <ClassEventEditor ctx={ctx} />
      </TileModelContext.Provider>
    );
  }

  beforeEach(() => {
    mockedAddLabels.mockReset().mockResolvedValue(["new-1", "new-2"]);
    mockedUpdateLabel.mockReset().mockResolvedValue();
    mockedDeleteLabel.mockReset().mockResolvedValue();
  });

  afterEach(() => {
    mockedGetSharedModelManager.mockReset();
  });

  it("shows the selected event and its type", () => {
    renderEditor();
    expect(screen.getByText(/Event 1/)).toBeInTheDocument();
    expect(screen.getByLabelText("Type")).toHaveValue("Earthquake");
  });

  it("Delete deletes the selected model event", async () => {
    renderEditor();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(mockedAddLabels).toHaveBeenCalledTimes(1);
    expect(mockedAddLabels.mock.calls[0][2]).toEqual([expect.objectContaining({ kind: "isNot" })]);
  });

  it("changing the type writes isNot and is", async () => {
    renderEditor();
    await userEvent.selectOptions(screen.getByLabelText("Type"), "Manmade");
    expect(mockedAddLabels.mock.calls[0][2]).toEqual([
      expect.objectContaining({ kind: "isNot", eventType: "Earthquake" }),
      expect.objectContaining({ kind: "is", eventType: "Manmade" })
    ]);
  });

  it("Save notes writes the notes", async () => {
    renderEditor();
    await userEvent.type(screen.getByLabelText("Notes"), "truck");
    await userEvent.click(screen.getByRole("button", { name: "Save notes" }));
    expect(mockedAddLabels.mock.calls[0][2]).toEqual([expect.objectContaining({ kind: "is", notes: "truck" })]);
  });

  it("shows Saving… and disables the controls while saving", async () => {
    let resolve!: (ids: string[]) => void;
    mockedAddLabels.mockReturnValue(new Promise(res => { resolve = res; }));
    renderEditor();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    await act(async () => resolve(["new-1"]));
    // Saving lasts until the refresh brings the label back.
    expect(screen.getByRole("status")).toHaveTextContent("Saving…");
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    act(() => content.applyClassLabels([
      label({ id: "new-1", kind: "isNot", modelEvent: { modelId: "m1", eventId: "quake-1" } })
    ]));
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
  });

  it("shows a conflict message", async () => {
    mockedUpdateLabel.mockRejectedValue(new LabelConflictError("deleted", "2"));
    // A label hides the model event it names, so the label is the only event drawn.
    renderEditor([label({ id: "L1", version: 2, modelEvent: { modelId: "m1", eventId: "quake-1" } })]);
    fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "truck" } });
    await userEvent.click(screen.getByRole("button", { name: "Save notes" }));
    expect(mockedUpdateLabel).toHaveBeenCalledWith(ctx, "class-abc", "L1", 2, { notes: "truck" });
    expect(screen.getByRole("status")).toHaveTextContent("Deleted by someone else (user 2)");
  });

  it("toggles add mode", async () => {
    renderEditor();
    const add = screen.getByRole("button", { name: "Add event" });
    expect(add).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(add);
    expect(content.isAddingClassEvent).toBe(true);
    expect(add).toHaveAttribute("aria-pressed", "true");
  });
});
