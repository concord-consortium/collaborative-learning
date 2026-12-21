import React, { useContext, useRef } from "react";
import { observer } from "mobx-react";

import { IToolbarButtonComponentProps, registerTileToolbarButtons } from "../../toolbar/toolbar-button-manager";
import { MergeInButton } from "../../toolbar/merge-in-button";
import { useConsumerTileLinking } from "../../../hooks/use-consumer-tile-linking";
import { getTileDataSet } from "../../../models/shared/shared-data-utils";
import { TileModelContext } from "../tile-api";
import { TableToolbarContext } from "./table-toolbar-context";
import { kGraphTileType } from "../../../plugins/graph/graph-defs";
import { TileToolbarButton } from "../../toolbar/tile-toolbar-button";
import { DataSetViewButton } from "../../toolbar/data-set-view-button";
import { SharedDataSet } from "../../../models/shared/shared-data-set";
import { UploadButton } from "../../toolbar/upload-button";

import DeleteSelectedIcon from "../../../assets/icons/delete/delete-selection-icon.svg";
import SetExpressionIcon from "../../../clue/assets/icons/table/set-expression-icon.svg";
import ViewDataAsGraphIcon from "../../../assets/icons/view-data-as-graph-icon.svg";
import LinkGraphIcon from "../../../clue/assets/icons/table/link-graph-icon.svg";
import ImportDataIcon from "../../../clue/assets/icons/table/import-data-icon.svg";
import UploadImageIcon from "../../../assets/icons/upload-image/upload-image-icon.svg";

// True when the tile's dataset is read-only, so its data can't be changed from this tile.
const useIsDataSetReadOnly = () => {
  const model = useContext(TileModelContext);
  return !!(model && getTileDataSet(model.content)?.readOnly);
};

export const DeleteSelectedButton = observer(function DeleteSelectedButton({name}: IToolbarButtonComponentProps) {
  const toolbarContext = useContext(TableToolbarContext);
  const dataReadOnly = useIsDataSetReadOnly();

  return (
    <TileToolbarButton
      name={name}
      title="Clear cell"
      disabled={dataReadOnly}
      disabledMessage="This data can't be changed"
      onClick={() => toolbarContext?.deleteSelected()}
    >
      <DeleteSelectedIcon />
    </TileToolbarButton>
  );
});


export const SetExpressionButton = observer(function SetExpressionButton({name}: IToolbarButtonComponentProps) {
  const toolbarContext = useContext(TableToolbarContext);
  const dataReadOnly = useIsDataSetReadOnly();
  const disabled = dataReadOnly || (toolbarContext ? !toolbarContext.canSetExpression : false);

  return (
    <TileToolbarButton
      name={name}
      title="Set expression"
      disabled={disabled}
      disabledMessage={dataReadOnly ? "This data can't be changed" : "This column is calculated for you"}
      onClick={() => toolbarContext?.showExpressionsDialog()}
    >
      <SetExpressionIcon />
    </TileToolbarButton>
  );
});

// TODO: this exact component can be used in the data-card toolbar
// The only difference currently is the tooltip text
export const LinkTableButton = observer(function LinkTableButton({name}: IToolbarButtonComponentProps) {

  // Assume we always have a model
  const model = useContext(TileModelContext)!;
  const dataSet = getTileDataSet(model.content);

  // Currently we only enable the link button if there are 2 or more attributes
  // this is because the linking is generally used for graph and geometry tiles
  // both of them in 2 attributes (in CLUE)
  const hasLinkableRows = dataSet ? dataSet.attributes.length > 1 : false;

  const { isLinkEnabled, showLinkTileDialog } =
    useConsumerTileLinking({ model, hasLinkableRows, shareType: SharedDataSet });

  const handleClick = (e: React.MouseEvent) => {
    isLinkEnabled && showLinkTileDialog();
    e.stopPropagation();
  };
  return (
    <TileToolbarButton
      name={name}
      title="Link table"
      onClick={handleClick}
      disabled={!isLinkEnabled}
    >
      <LinkGraphIcon />
    </TileToolbarButton>
  );
});

export const LinkGraphButton = observer(function LinkGraphButton({name}: IToolbarButtonComponentProps) {
  const model = useContext(TileModelContext)!;
  const dataSet = getTileDataSet(model.content);

  const hasLinkableRows = dataSet ? dataSet.attributes.length > 1 : false;

  const { isLinkEnabled, showLinkTileDialog }
  = useConsumerTileLinking({ model, hasLinkableRows, shareType: SharedDataSet, tileType: kGraphTileType });

  const handleClick = (e: React.MouseEvent) => {
    showLinkTileDialog && showLinkTileDialog();
    e.stopPropagation();
  };

  return (
    <TileToolbarButton
      name={name}
      title="Graph It!"
      onClick={handleClick}
      disabled={!isLinkEnabled}
    >
      <ViewDataAsGraphIcon />
    </TileToolbarButton>
 );

});

const TableMergeInButton = observer(function TableMergeInButton({name}: IToolbarButtonComponentProps) {
  const dataReadOnly = useIsDataSetReadOnly();
  return <MergeInButton name={name} title="Add data from..." isDisabled={dataReadOnly}/>;
});

export const ImportDataButton = observer(function ImportDataButton({name}: IToolbarButtonComponentProps) {
  const toolbarContext = useContext(TableToolbarContext);
  const dataReadOnly = useIsDataSetReadOnly();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleButtonClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) {
      toolbarContext?.importData(file);
    }
    event.target.value = "";
  };

  return (
    <>
      <TileToolbarButton
        name={name}
        title="Import data"
        disabled={dataReadOnly}
        disabledMessage="This data can't be changed"
        onClick={handleButtonClick}
      >
        <ImportDataIcon />
      </TileToolbarButton>
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: "none" }}
        onChange={handleFileChange}
        accept="text/csv"
      />
      <span className="toolbar-separator" />
    </>
  );
});

export const TableImageUploadButton = observer(function TableImageUploadButton(
  { name }: IToolbarButtonComponentProps
) {
  const toolbarContext = useContext(TableToolbarContext);

  // Assume we always have a model
  const model = useContext(TileModelContext)!;
  const dataSet = getTileDataSet(model.content);

  // The image lands in the selected cell, so there must be one.
  const disabled = !dataSet?.isAnyCellSelected || !!dataSet.readOnly;

  return (
    <UploadButton
      name={name}
      title="Upload image"
      disabled={disabled}
      accept="image/png, image/jpeg"
      onUpload={file => toolbarContext?.uploadImage(file)}
    >
      <UploadImageIcon />
    </UploadButton>
  );
});

registerTileToolbarButtons("table",
[
  {
    name: "delete",
    component: DeleteSelectedButton
  },
  {
    name: "set-expression",
    component: SetExpressionButton
  },
  {
    name: "link-tile",
    component: LinkTableButton
  },
  {
    name: "link-graph",
    component: LinkGraphButton
  },
  {
    name: "merge-in",
    component: TableMergeInButton
  },
  {
    // This button takes an argument saying what kind of tile it should create.
    name: "data-set-view",
    component: DataSetViewButton
  },
  {
    name: "import-data",
    component: ImportDataButton
  },
  {
    name: "image-upload",
    component: TableImageUploadButton
  }
]);
