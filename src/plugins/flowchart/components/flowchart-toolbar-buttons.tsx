import React, { useContext } from "react";
import { observer } from "mobx-react";
import { TileToolbarButton } from "../../../components/toolbar/tile-toolbar-button";
import { IToolbarButtonComponentProps } from "../../../components/toolbar/toolbar-button-manager";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { kFlowchartShapeStyle } from "./flowchart-nodes";
import { FlowchartArrows, FlowchartShape } from "../flowchart-types";

import RectangleIcon from "../../drawing/assets/rectangle-icon.svg";
import DiamondIcon from "../assets/diamond-icon.svg";
import DeleteIcon from "../../../assets/icons/delete/delete-selection-icon.svg";
import LineIcon from "../../drawing/assets/line-icon.svg";
import LineArrowIcon from "../../drawing/assets/line-single-arrow-icon.svg";
import LineArrowsIcon from "../../drawing/assets/line-double-arrow-icon.svg";

// The line icons' arrowheads are filled shapes, drawn in the line's color.
const kWireIconStyle = { ...kFlowchartShapeStyle, fill: kFlowchartShapeStyle.stroke };


interface IAddShapeButtonProps extends IToolbarButtonComponentProps {
  shape: FlowchartShape;
  title: string;
  Icon: React.FC<React.SVGProps<SVGSVGElement>>;
}

const AddShapeButton = observer(function AddShapeButton({ name, shape, title, Icon }: IAddShapeButtonProps) {
  const content = useContext(FlowchartContentModelContext);
  return (
    // Clears the selection first, so dragging the new shape right away doesn't take the
    // previously selected shapes with it. Puts any wire tool away, so the shape can be dragged.
    <TileToolbarButton name={name} title={title}
        onClick={() => { content.setSelectedIds([]); content.setWireTool(undefined); content.addNode(shape); }}>
      <Icon {...kFlowchartShapeStyle} />
    </TileToolbarButton>
  );
});

export const RectangleButton = ({ name }: IToolbarButtonComponentProps) =>
  <AddShapeButton name={name} shape="rectangle" title="Rectangle" Icon={RectangleIcon} />;

export const DiamondButton = ({ name }: IToolbarButtonComponentProps) =>
  <AddShapeButton name={name} shape="diamond" title="Diamond" Icon={DiamondIcon} />;

interface IWireButtonProps extends IToolbarButtonComponentProps {
  arrows: FlowchartArrows;
  title: string;
  Icon: React.FC<React.SVGProps<SVGSVGElement>>;
  // Turns the icon around, for an arrowhead at the other end.
  flip?: boolean;
}

const WireButton = observer(function WireButton({ name, arrows, title, Icon, flip }: IWireButtonProps) {
  const content = useContext(FlowchartContentModelContext);
  const inUse = content.wireTool === arrows;
  return (
    // Clicking the tool in use puts it away. Clears the selection, which can't change while wiring.
    <TileToolbarButton name={name} title={title} selected={inUse}
        onClick={() => { content.setSelectedIds([]); content.setWireTool(inUse ? undefined : arrows); }}>
      <Icon {...kWireIconStyle} style={flip ? { transform: "rotate(180deg)" } : undefined} />
    </TileToolbarButton>
  );
});

export const PlainWireButton = ({ name }: IToolbarButtonComponentProps) =>
  <WireButton name={name} arrows="none" title="Wire" Icon={LineIcon} />;

export const StartArrowWireButton = ({ name }: IToolbarButtonComponentProps) =>
  <WireButton name={name} arrows="start" title="Wire with arrow at start" Icon={LineArrowIcon} flip />;

export const EndArrowWireButton = ({ name }: IToolbarButtonComponentProps) =>
  <WireButton name={name} arrows="end" title="Wire with arrow at end" Icon={LineArrowIcon} />;

export const BothArrowsWireButton = ({ name }: IToolbarButtonComponentProps) =>
  <WireButton name={name} arrows="both" title="Wire with arrows at both ends" Icon={LineArrowsIcon} />;

export const DeleteButton = observer(function DeleteButton({ name }: IToolbarButtonComponentProps) {
  const content = useContext(FlowchartContentModelContext);
  return (
    <TileToolbarButton name={name} title="Delete" disabled={!content.hasSelection}
        onClick={() => content.deleteSelection()}>
      <DeleteIcon />
    </TileToolbarButton>
  );
});
