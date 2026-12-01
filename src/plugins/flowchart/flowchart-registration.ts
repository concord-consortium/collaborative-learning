import { registerTileComponentInfo } from "../../models/tiles/tile-component-info";
import { registerTileContentInfo } from "../../models/tiles/tile-content-info";
import { registerTileToolbarButtons } from "../../components/toolbar/toolbar-button-manager";
import { kFlowchartDefaultHeight, kFlowchartTileType } from "./flowchart-types";
import { FlowchartToolComponent } from "./flowchart-tile";
import { defaultFlowchartContent, FlowchartContentModel } from "./flowchart-content";
import { DeleteButton, DiamondButton, RectangleButton } from "./flowchart-toolbar-buttons";

import Icon from "./flowchart-icon.svg";
import HeaderIcon from "./flowchart-tile-id.svg";

registerTileContentInfo({
  type: kFlowchartTileType,
  displayName: "Flowchart",
  modelClass: FlowchartContentModel,
  defaultContent: defaultFlowchartContent,
  defaultHeight: kFlowchartDefaultHeight,
  // The canvas can't be panned, so an enlarged row has to be kept to keep the shapes in view.
  exportNonDefaultHeight: true
});

registerTileComponentInfo({
  type: kFlowchartTileType,
  Component: FlowchartToolComponent,
  tileEltClass: "flowchart-tool-tile",
  Icon,
  HeaderIcon,
  // FlowchartToolComponent selects the tile itself (see handlePressCapture).
  tileHandlesOwnSelection: true
});

registerTileToolbarButtons("flowchart", [
  { name: "rectangle", component: RectangleButton },
  { name: "diamond", component: DiamondButton },
  { name: "delete", component: DeleteButton }
]);
