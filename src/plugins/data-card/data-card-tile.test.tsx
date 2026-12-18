import React from "react";
import { Provider } from "mobx-react";
import { render } from "@testing-library/react";
import { ModalProvider } from "@concord-consortium/react-modal-hook";
import { ITileApi, TileModelContext } from "../../components/tiles/tile-api";
import { specStores } from "../../models/stores/spec-stores";
import { TileModel } from "../../models/tiles/tile-model";
import { defaultDataCardContent } from "./data-card-content";
import { DataCardToolComponent } from "./data-card-tile";

// The data card tile needs to be registered so the TileModel.create
// knows it is a supported tile type
import "./data-card-registration";

// mock Logger calls
const mockLogTileDocumentEvent = jest.fn();
jest.mock("../../models/tiles/log/log-tile-document-event", () => ({
  logTileDocumentEvent: (...args: any[]) => mockLogTileDocumentEvent()
}));

describe("DataCardToolComponent", () => {
  const stores = specStores();
  const content = defaultDataCardContent();
  const model = TileModel.create({ content, title: "Data Card Collection 1"});

  const defaultProps = {
    tileElt: null,
    context: "",
    docId: "",
    documentContent: null,
    isUserResizable: true,
    readOnly: false,
    onResizeRow: (e: React.DragEvent<HTMLElement>): void => {
      throw new Error("Function not implemented.");
    },
    onSetCanAcceptDrop: (tileId?: string): void => {
      throw new Error("Function not implemented.");
    },
    onRequestRowHeight: (tileId: string, height?: number, deltaHeight?: number): void => {
      // throw new Error("Function not implemented.");
    },
    onRegisterTileApi: (tileApi: ITileApi, facet?: string): void => {
      // throw new Error("Function not implemented.");
    },
    onUnregisterTileApi: (facet?: string): void => {
      // throw new Error("Function not implemented.");
    }
  };

  it("renders successfully", () => {
    const {getByText} =
      render(
        <ModalProvider>
          <Provider stores={stores}>
            <TileModelContext.Provider value={model}>
              <DataCardToolComponent  {...defaultProps} {...{model}}></DataCardToolComponent>
            </TileModelContext.Provider >
          </Provider>
        </ModalProvider>
      );
      expect(getByText("Data Card Collection 1")).toBeInTheDocument();
  });

  describe("with data", () => {
    const renderWithData = ({ readOnlyDataSet, hiddenAttribute }:
        { readOnlyDataSet?: boolean, hiddenAttribute?: boolean } = {}) => {
      const dataStores = specStores();
      const dataContent = defaultDataCardContent();
      const dataModel = TileModel.create({ content: dataContent, title: "Cards" });
      const { dataSet } = dataContent;
      dataSet.addAttributeWithID({ id: "a1", name: "Alpha" });
      dataSet.addAttributeWithID({ id: "a2", name: "Beta", hidden: !!hiddenAttribute });
      dataSet.addCanonicalCasesWithIDs([{ __id__: "c1", a1: "one", a2: "two" }, { __id__: "c2", a1: "uno", a2: "dos" }]);
      dataContent.setCaseIndex(0);
      if (readOnlyDataSet) dataSet.setReadOnly(true);
      dataStores.ui.setSelectedTile(dataModel);
      return render(
        <ModalProvider>
          <Provider stores={dataStores}>
            <TileModelContext.Provider value={dataModel}>
              <DataCardToolComponent {...defaultProps} model={dataModel} />
            </TileModelContext.Provider>
          </Provider>
        </ModalProvider>
      );
    };

    it("offers adding and deleting cards and fields when the dataset isn't read-only", () => {
      const { container } = renderWithData();
      expect(container.querySelector(".add-card")).toBeInTheDocument();
      expect(container.querySelector(".remove-card")).toBeInTheDocument();
      expect(container.querySelector(".add-field")).toBeInTheDocument();
      expect(container.querySelector<HTMLElement>("textarea.value-input")?.style.display).toBe("block");
    });

    describe("when the dataset is read-only", () => {
      it("doesn't offer adding or deleting cards or adding fields", () => {
        const { container } = renderWithData({ readOnlyDataSet: true });
        expect(container.querySelector(".add-card")).toBeNull();
        expect(container.querySelector(".remove-card")).toBeNull();
        expect(container.querySelector(".add-field")).toBeNull();
      });

      it("shows values as text rather than as editable inputs", () => {
        const { container } = renderWithData({ readOnlyDataSet: true });
        expect(container.querySelector(".value-text")).toHaveTextContent("one");
        expect(container.querySelector<HTMLElement>("textarea.value-input")?.style.display).toBe("none");
      });
    });

    it("doesn't show a hidden attribute's field", () => {
      const { container } = renderWithData({ hiddenAttribute: true });
      const fieldNames = Array.from(container.querySelectorAll(".name-text")).map(el => el.textContent);
      expect(fieldNames).toEqual(["Alpha"]);
      expect(container.querySelectorAll("textarea.value-input")).toHaveLength(1);
    });
  });
});
