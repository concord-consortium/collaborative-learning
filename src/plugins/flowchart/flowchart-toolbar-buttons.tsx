import React, { useContext } from "react";
import { observer } from "mobx-react";
import { TileToolbarButton } from "../../components/toolbar/tile-toolbar-button";
import { IToolbarButtonComponentProps } from "../../components/toolbar/toolbar-button-manager";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { FlowchartShape } from "./flowchart-types";

import RectangleIcon from "../drawing/assets/rectangle-icon.svg";
import DiamondIcon from "./assets/diamond-icon.svg";
import DeleteIcon from "../../assets/icons/delete/delete-selection-icon.svg";

// Drawn like the shapes themselves: a black outline with no fill.
const kShapeIconProps = { fill: "none", stroke: "#000000", strokeWidth: 2 };

interface IAddShapeButtonProps extends IToolbarButtonComponentProps {
  shape: FlowchartShape;
  title: string;
  Icon: React.FC<React.SVGProps<SVGSVGElement>>;
}

const AddShapeButton = observer(function AddShapeButton({ name, shape, title, Icon }: IAddShapeButtonProps) {
  const content = useContext(FlowchartContentModelContext);
  return (
    // Clears the selection first, so dragging the new shape right away doesn't take the
    // previously selected shapes with it.
    <TileToolbarButton name={name} title={title}
        onClick={() => { content.setSelectedIds([]); content.addNode(shape); }}>
      <Icon {...kShapeIconProps} />
    </TileToolbarButton>
  );
});

export const RectangleButton = ({ name }: IToolbarButtonComponentProps) =>
  <AddShapeButton name={name} shape="rectangle" title="Rectangle" Icon={RectangleIcon} />;

export const DiamondButton = ({ name }: IToolbarButtonComponentProps) =>
  <AddShapeButton name={name} shape="diamond" title="Diamond" Icon={DiamondIcon} />;

export const DeleteButton = observer(function DeleteButton({ name }: IToolbarButtonComponentProps) {
  const content = useContext(FlowchartContentModelContext);
  return (
    <TileToolbarButton name={name} title="Delete" disabled={!content.hasSelection}
        onClick={() => content.deleteSelection()}>
      <DeleteIcon />
    </TileToolbarButton>
  );
});
