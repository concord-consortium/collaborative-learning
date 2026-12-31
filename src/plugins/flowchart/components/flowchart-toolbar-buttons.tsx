import React, { useContext } from "react";
import { observer } from "mobx-react";
import { useReactFlow, useStore, useStoreApi } from "reactflow";
import { TileToolbarButton } from "../../../components/toolbar/tile-toolbar-button";
import { IToolbarButtonComponentProps } from "../../../components/toolbar/toolbar-button-manager";
import { FlowchartContentModelContext } from "./flowchart-content-context";
import { useFitFlowchart } from "./flowchart-fit-view";
import { kFlowchartShapeStyle } from "./flowchart-nodes";
import {
  FlowchartArrows, FlowchartShape, kFlowchartMaxZoom, kFlowchartMinZoom, kFlowchartShapeInfo, kFlowchartZoomStep
} from "../flowchart-types";

import SelectIcon from "../../../clue/assets/icons/select-tool.svg";
import RectangleIcon from "../../drawing/assets/rectangle-icon.svg";
import DiamondIcon from "../assets/diamond-icon.svg";
import DeleteIcon from "../../../assets/icons/delete/delete-selection-icon.svg";
import LineIcon from "../../drawing/assets/line-icon.svg";
import LineArrowIcon from "../../drawing/assets/line-single-arrow-icon.svg";
import LineArrowsIcon from "../../drawing/assets/line-double-arrow-icon.svg";
import ZoomInIcon from "../../../clue/assets/icons/zoom-in-icon.svg";
import ZoomOutIcon from "../../../clue/assets/icons/zoom-out-icon.svg";
import FitViewIcon from "../../../clue/assets/icons/fit-view-icon.svg";

// The line icons' arrowheads are filled shapes, drawn in the line's color.
const kWireIconStyle = { ...kFlowchartShapeStyle, fill: kFlowchartShapeStyle.stroke };

// Select is the state with no wire tool in use, so it needs no state of its own.
export const SelectButton = observer(function SelectButton({ name }: IToolbarButtonComponentProps) {
  const content = useContext(FlowchartContentModelContext);
  return (
    <TileToolbarButton name={name} title="Select" selected={!content.wireTool}
        onClick={() => content.setWireTool(undefined)}>
      <SelectIcon />
    </TileToolbarButton>
  );
});

interface IAddShapeButtonProps extends IToolbarButtonComponentProps {
  shape: FlowchartShape;
  title: string;
  Icon: React.FC<React.SVGProps<SVGSVGElement>>;
}

const AddShapeButton = observer(function AddShapeButton({ name, shape, title, Icon }: IAddShapeButtonProps) {
  const content = useContext(FlowchartContentModelContext);
  const store = useStoreApi();
  return (
    // Selecting only the new shape keeps a drag of it right away from taking the previous selection
    // along. Puts any wire tool away, so the shape can be dragged.
    <TileToolbarButton name={name} title={title}
        onClick={() => {
          content.setWireTool(undefined);
          // From the top left of what is in view, and no further than leaves the whole shape in
          // view, so a shape added after a zoom or pan can be seen.
          const { width, height, transform: [x, y, zoom] } = store.getState();
          const origin = { x: Math.round(-x / zoom), y: Math.round(-y / zoom) };
          const { minSize } = kFlowchartShapeInfo[shape];
          const room = { width: width / zoom - minSize.width, height: height / zoom - minSize.height };
          content.setSelectedIds([content.addNode(shape, content.nextNodePosition(origin, room)).id]);
        }}>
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
}

const WireButton = observer(function WireButton({ name, arrows, title, Icon }: IWireButtonProps) {
  const content = useContext(FlowchartContentModelContext);
  const inUse = content.wireTool === arrows;
  return (
    // Clicking the tool in use puts it away. Clears the selection, which can't change while wiring.
    <TileToolbarButton name={name} title={title} selected={inUse}
        onClick={() => { content.setSelectedIds([]); content.setWireTool(inUse ? undefined : arrows); }}>
      <Icon {...kWireIconStyle} />
    </TileToolbarButton>
  );
});

export const PlainWireButton = ({ name }: IToolbarButtonComponentProps) =>
  <WireButton name={name} arrows="none" title="Wire" Icon={LineIcon} />;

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

// Steps land on tenths, as Sketch's do.
const toTenth = (zoom: number) => Math.round(zoom * 10) / 10;
const useZoom = () => useStore(state => state.transform[2]);

export const ZoomInButton = ({ name }: IToolbarButtonComponentProps) => {
  const { zoomTo } = useReactFlow();
  const zoom = useZoom();
  return (
    <TileToolbarButton name={name} title="Zoom In" disabled={zoom >= kFlowchartMaxZoom}
        disabledMessage="Already zoomed in all the way"
        onClick={() => zoomTo(Math.min(kFlowchartMaxZoom, toTenth(zoom + kFlowchartZoomStep)))}>
      <ZoomInIcon />
    </TileToolbarButton>
  );
};

export const ZoomOutButton = ({ name }: IToolbarButtonComponentProps) => {
  const { zoomTo } = useReactFlow();
  const zoom = useZoom();
  return (
    <TileToolbarButton name={name} title="Zoom Out" disabled={zoom <= kFlowchartMinZoom}
        disabledMessage="Already zoomed out all the way"
        onClick={() => zoomTo(Math.max(kFlowchartMinZoom, toTenth(zoom - kFlowchartZoomStep)))}>
      <ZoomOutIcon />
    </TileToolbarButton>
  );
};

export const FitAllButton = observer(function FitAllButton({ name }: IToolbarButtonComponentProps) {
  const content = useContext(FlowchartContentModelContext);
  const fit = useFitFlowchart();
  return (
    <TileToolbarButton name={name} title="Fit all" disabled={content.nodes.size === 0}
        disabledMessage="Add a shape to enable this action" onClick={() => fit()}>
      <FitViewIcon />
    </TileToolbarButton>
  );
});
