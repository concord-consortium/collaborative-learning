import { registerTileComponentInfo } from "../../models/tiles/tile-component-info";
import { registerTileContentInfo } from "../../models/tiles/tile-content-info";
import { registerTileToolbarButtons } from "../../components/toolbar/toolbar-button-manager";
import { kFlowchartDefaultHeight, kFlowchartTileType } from "./flowchart-types";
import { FlowchartToolComponent } from "./components/flowchart-tile";
import { defaultFlowchartContent, FlowchartContentModel } from "./models/flowchart-content";
import {
  BothArrowsWireButton, DeleteButton, DiamondButton, EndArrowWireButton, PlainWireButton, RectangleButton,
  StartArrowWireButton
} from "./components/flowchart-toolbar-buttons";

import Icon from "./assets/flowchart-icon.svg";
import HeaderIcon from "./assets/flowchart-tile-id.svg";

registerTileContentInfo({
  type: kFlowchartTileType,
  displayName: "Flowchart",
  modelClass: FlowchartContentModel,
  defaultContent: defaultFlowchartContent,
  defaultHeight: kFlowchartDefaultHeight,
  // An exported document keeps a row height that differs from the default.
  exportNonDefaultHeight: true
});

registerTileComponentInfo({
  type: kFlowchartTileType,
  Component: FlowchartToolComponent,
  tileEltClass: "flowchart-tool-tile",
  Icon,
  HeaderIcon,
  tileHandlesOwnSelection: true
});

registerTileToolbarButtons("flowchart", [
  { name: "rectangle", component: RectangleButton },
  { name: "diamond", component: DiamondButton },
  { name: "wire", component: PlainWireButton },
  { name: "wire-start-arrow", component: StartArrowWireButton },
  { name: "wire-end-arrow", component: EndArrowWireButton },
  { name: "wire-both-arrows", component: BothArrowsWireButton },
  { name: "delete", component: DeleteButton }
]);
