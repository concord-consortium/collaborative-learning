import { act, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "mobx-react";
import { ModalProvider } from "@concord-consortium/react-modal-hook";
import { IAnyType, types } from "mobx-state-tree";
import React from "react";
import { SharedDataSet, SharedDataSetType } from "../../../models/shared/shared-data-set";
import { SharedModelType } from "../../../models/shared/shared-model";
import { ISharedModelManager } from "../../../models/shared/shared-model-manager";
import { specStores } from "../../../models/stores/spec-stores";
import { ITileModel, TileModel } from "../../../models/tiles/tile-model";
import { defaultTableContent } from "../../../models/tiles/table/table-content";
import { TileModelContext } from "../tile-api";
import TableToolComponent from "./table-tile";
import { SetExpressionButton, DeleteSelectedButton } from "./table-toolbar-registration";
// Registers "Table" with the tile content type union so TileModel.create resolves it.
import "../../../models/tiles/table/table-registration";

const makeSharedModelManager = (getDataSet: () => SharedDataSetType): ISharedModelManager => ({
  // Not ready, so the table content's attach-time linking to a document is skipped.
  isReady: false,
  getSharedModelProviders: () => [],
  findFirstSharedModelByType<IT extends IAnyType>(): IT["Type"] | undefined { return getDataSet(); },
  getSharedModelLabel: (model: SharedModelType) => model.id,
  getSharedModelsByType<IT extends IAnyType>(): IT["Type"][] { return [getDataSet()]; },
  addTileSharedModel: () => undefined,
  removeTileSharedModel: () => undefined,
  getTileSharedModels: () => [getDataSet()],
  getTileSharedModelsByType: () => [getDataSet()],
  getSharedModelDragDataForTiles: () => [],
  getSharedModelTiles: () => [],
  getSharedModelTileIds: () => [],
  addSharedModel: () => undefined
} as any);

const Container = types.model("Container", {
  tile: TileModel,
  dataSet: SharedDataSet
});

const setup = ({ readOnlyDataSet, hiddenAttribute }: { readOnlyDataSet?: boolean, hiddenAttribute?: boolean } = {}) => {
  const dataSet = SharedDataSet.create({
    dataSet: {
      attributes: [{ id: "a1", name: "Alpha" }, { id: "a2", name: "Beta", hidden: !!hiddenAttribute }]
    }
  });
  dataSet.dataSet.addCanonicalCasesWithIDs([{ __id__: "c1", a1: "one", a2: "two" }]);
  if (readOnlyDataSet) dataSet.dataSet.setReadOnly(true);
  const sharedModelManager = makeSharedModelManager(() => dataSet);
  const container = Container.create(
    { tile: { content: defaultTableContent() as any }, dataSet },
    { sharedModelManager });
  const tile: ITileModel = container.tile;
  const stores = specStores();
  const props: any = {
    tileElt: null, context: "", docId: "", documentContent: null, isUserResizable: true, readOnly: false,
    scale: 1, onResizeRow: jest.fn(), onSetCanAcceptDrop: jest.fn(), onRequestRowHeight: jest.fn(),
    onRegisterTileApi: jest.fn(), onUnregisterTileApi: jest.fn()
  };
  const result = render(
    <ModalProvider>
      <Provider stores={stores}>
        <TileModelContext.Provider value={tile}>
          <TableToolComponent {...props} model={tile} />
          <SetExpressionButton name="set-expression" />
          <DeleteSelectedButton name="delete" />
        </TileModelContext.Provider>
      </Provider>
    </ModalProvider>
  );
  return { ...result, dataSet: dataSet.dataSet };
};

describe("TableToolComponent with a dataset", () => {
  beforeAll(() => { (Element.prototype as any).scrollIntoView = jest.fn(); });
  // jsdom has no layout, so the table's pixel-width lookups warn.
  beforeEach(() => { jest.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => jest.restoreAllMocks());

  it("lets the user edit cells and add data when the dataset isn't read-only", () => {
    setup();
    // index column, two data columns and the controls column
    expect(screen.getByRole("grid")).toHaveAttribute("aria-colcount", "4");
    expect(document.querySelector(".input-row")).toBeInTheDocument();
    fireEvent.doubleClick(screen.getByText("one"));
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set expression" })).not.toHaveAttribute("aria-disabled");
  });

  it("sorts a column from its header when the dataset isn't read-only", () => {
    const { dataSet } = setup();
    dataSet.addCanonicalCasesWithIDs([{ __id__: "c2", a1: "aardvark", a2: "three" }]);
    act(() => dataSet.setSelectedAttributes(["a1"]));
    fireEvent.click(screen.getByTestId("sort-indicator-a1"));
    expect(dataSet.getSortDirection("a1")).toBe("ASC");
    expect(dataSet.cases.map(c => c.__id__)).toEqual(["c2", "c1"]);
  });

  describe("when the dataset is read-only", () => {
    it("has no sort control, so the rows can't be reordered", () => {
      setup({ readOnlyDataSet: true });
      expect(screen.getByText("Alpha")).toBeInTheDocument();
      expect(screen.queryByTestId("sort-indicator-a1")).toBeNull();
      expect(document.querySelector(".sort-column-button")).toBeNull();
    });

    it("doesn't open an editor on double-click", () => {
      setup({ readOnlyDataSet: true });
      fireEvent.doubleClick(screen.getByText("one"));
      expect(screen.queryByRole("textbox")).toBeNull();
    });

    it("has no input row and no controls column", () => {
      setup({ readOnlyDataSet: true });
      expect(document.querySelector(".input-row")).toBeNull();
      // index column and two data columns, but no controls column
      expect(screen.getByRole("grid")).toHaveAttribute("aria-colcount", "3");
    });

    it("disables the delete and set-expression toolbar buttons", () => {
      setup({ readOnlyDataSet: true });
      expect(screen.getByRole("button", { name: "Set expression" })).toHaveAttribute("aria-disabled", "true");
      expect(screen.getByRole("button", { name: "Clear cell" })).toHaveAttribute("aria-disabled", "true");
    });
  });

  it("doesn't render a column for a hidden attribute", () => {
    setup({ hiddenAttribute: true });
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.queryByText("Beta")).toBeNull();
    expect(screen.queryByText("two")).toBeNull();
    // index column and the one visible data column, plus the controls column
    expect(screen.getByRole("grid")).toHaveAttribute("aria-colcount", "3");
  });
});
