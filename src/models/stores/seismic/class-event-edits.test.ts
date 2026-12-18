import { addLabels, deleteLabel, LabelConflictError, updateLabel } from "./class-label-service";
import {
  addClassEvent, changeClassEventType, ClassEventEditTarget, ClassEventRecord, deleteClassEvent, describeEditStatus,
  editStatusForError, moveClassEvent, setClassEventNotes
} from "./class-event-edits";
import { IClassLabelContext, StationKey } from "./class-labels";

jest.mock("./class-label-service", () => ({
  LabelConflictError: jest.requireActual("./class-label-service").LabelConflictError,
  addLabels: jest.fn(),
  updateLabel: jest.fn(),
  deleteLabel: jest.fn()
}));

const mockedAddLabels = addLabels as jest.MockedFunction<typeof addLabels>;
const mockedUpdateLabel = updateLabel as jest.MockedFunction<typeof updateLabel>;
const mockedDeleteLabel = deleteLabel as jest.MockedFunction<typeof deleteLabel>;

const ctx: IClassLabelContext = { firestoreRoot: "/demo/x/", userId: "1", classHash: "abc" };
const station: StationKey = { network: "AK", station: "K213", location: "--", channel: "BHZ" };
const target: ClassEventEditTarget = { ctx, datasetId: "class-abc", station };

const modelRecord: ClassEventRecord = {
  source: "model", modelId: "m1", eventId: "e1", eventType: "Earthquake", windowStart: 1000, windowEnd: 61000
};
const labelRecord: ClassEventRecord = {
  source: "class", labelId: "L1", version: 3, eventType: "Earthquake", windowStart: 1000, windowEnd: 61000, notes: ""
};
const modelEvent = { modelId: "m1", eventId: "e1" };
const wrote = (recordId: string | undefined) => ({ recordId, changed: true });
/** What every label made from `modelRecord` shares. */
const fromModel = { ...station, windowStart: 1000, windowEnd: 61000, eventType: "Earthquake", notes: "", modelEvent };

beforeEach(() => {
  jest.resetAllMocks();
  mockedAddLabels.mockResolvedValue(["new-1", "new-2"]);
  mockedUpdateLabel.mockResolvedValue();
  mockedDeleteLabel.mockResolvedValue();
});

describe("class event edits", () => {
  it("deleting a model event adds an isNot label naming it", async () => {
    await expect(deleteClassEvent(target, modelRecord)).resolves.toEqual(wrote(undefined));
    expect(mockedAddLabels).toHaveBeenCalledWith(ctx, "class-abc", [{
      ...station, windowStart: 1000, windowEnd: 61000, eventType: "Earthquake", kind: "isNot", notes: "", modelEvent
    }]);
  });

  it("deleting a label soft-deletes it at the version shown", async () => {
    await expect(deleteClassEvent(target, labelRecord)).resolves.toEqual(wrote(undefined));
    expect(mockedDeleteLabel).toHaveBeenCalledWith(ctx, "class-abc", "L1", 3);
    expect(mockedAddLabels).not.toHaveBeenCalled();
  });

  it("changing a model event's type adds isNot X and is Y in one batch", async () => {
    await expect(changeClassEventType(target, modelRecord, "Manmade")).resolves.toEqual(wrote("new-2"));
    expect(mockedAddLabels).toHaveBeenCalledTimes(1);
    expect(mockedAddLabels).toHaveBeenCalledWith(ctx, "class-abc", [
      { ...fromModel, kind: "isNot" },
      { ...fromModel, eventType: "Manmade", kind: "is" }
    ]);
  });

  it("changing a label's type is a versioned update", async () => {
    await expect(changeClassEventType(target, labelRecord, "Manmade")).resolves.toEqual(wrote("L1"));
    expect(mockedUpdateLabel).toHaveBeenCalledWith(ctx, "class-abc", "L1", 3, { eventType: "Manmade" });
  });

  it("moving a model event adds isNot over the old window and is at the new one", async () => {
    await expect(moveClassEvent(target, modelRecord, { windowStart: 5000, windowEnd: 20000 }))
      .resolves.toEqual(wrote("new-2"));
    expect(mockedAddLabels).toHaveBeenCalledWith(ctx, "class-abc", [
      { ...fromModel, kind: "isNot" },
      { ...fromModel, windowStart: 5000, windowEnd: 20000, kind: "is" }
    ]);
  });

  it("moving a label updates its window", async () => {
    await expect(moveClassEvent(target, labelRecord, { windowStart: 5000, windowEnd: 20000 }))
      .resolves.toEqual(wrote("L1"));
    expect(mockedUpdateLabel).toHaveBeenCalledWith(ctx, "class-abc", "L1", 3, { windowStart: 5000, windowEnd: 20000 });
  });

  it("notes on a model event add an is label with the notes", async () => {
    await expect(setClassEventNotes(target, modelRecord, "truck")).resolves.toEqual(wrote("new-1"));
    expect(mockedAddLabels).toHaveBeenCalledWith(ctx, "class-abc", [
      { ...fromModel, kind: "is", notes: "truck" }
    ]);
  });

  it("notes on a label are a versioned update", async () => {
    await expect(setClassEventNotes(target, labelRecord, "truck")).resolves.toEqual(wrote("L1"));
    expect(mockedUpdateLabel).toHaveBeenCalledWith(ctx, "class-abc", "L1", 3, { notes: "truck" });
  });

  it("adding an event adds an is label with no model event", async () => {
    await expect(addClassEvent(target, { windowStart: 5000, windowEnd: 9000 }, "Unknown"))
      .resolves.toEqual(wrote("new-1"));
    expect(mockedAddLabels).toHaveBeenCalledWith(ctx, "class-abc", [
      { ...station, windowStart: 5000, windowEnd: 9000, eventType: "Unknown", kind: "is", notes: "", modelEvent: null }
    ]);
  });

  it("an edit that changes nothing writes nothing", async () => {
    const sameWindow = { windowStart: 1000, windowEnd: 61000 };
    for (const [record, id] of [[modelRecord, "e1"], [labelRecord, "L1"]] as const) {
      const unchanged = { recordId: id, changed: false };
      await expect(changeClassEventType(target, record, "Earthquake")).resolves.toEqual(unchanged);
      await expect(moveClassEvent(target, record, sameWindow)).resolves.toEqual(unchanged);
      await expect(setClassEventNotes(target, record, "")).resolves.toEqual(unchanged);
    }
    expect(mockedAddLabels).not.toHaveBeenCalled();
    expect(mockedUpdateLabel).not.toHaveBeenCalled();
  });

  it("a conflict propagates and maps to a conflict status", async () => {
    const conflict = new LabelConflictError("deleted", "7");
    mockedUpdateLabel.mockRejectedValue(conflict);
    await expect(setClassEventNotes(target, labelRecord, "truck")).rejects.toBe(conflict);
    expect(editStatusForError(conflict)).toEqual({ state: "conflict", reason: "deleted", by: "7" });
    expect(editStatusForError(new Error("boom"))).toEqual({ state: "error", message: "boom" });
  });

  it("describes each edit status", () => {
    expect(describeEditStatus({ state: "idle" })).toBe("");
    expect(describeEditStatus({ state: "saving" })).toBe("Saving…");
    expect(describeEditStatus({ state: "saved" })).toBe("Saved");
    expect(describeEditStatus({ state: "conflict", reason: "deleted", by: "7" }))
      .toBe("Deleted by someone else (user 7)");
    expect(describeEditStatus({ state: "conflict", reason: "changed", by: null })).toBe("Changed by someone else");
    expect(describeEditStatus({ state: "error", message: "boom" })).toBe("Couldn't save: boom");
  });
});
