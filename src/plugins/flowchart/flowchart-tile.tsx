import { observer } from "mobx-react";
import React, { useId } from "react";
import { Node, ReactFlow } from "reactflow";
import { BasicEditableTileTitle } from "../../components/tiles/basic-editable-tile-title";
import { ITileProps } from "../../components/tiles/tile-component";
import { IFlowchartNodeData, kFlowchartNodeTypes } from "./flowchart-nodes";
import { kFlowchartMinSize } from "./flowchart-types";
import "reactflow/dist/style.css";
import "./flowchart-tile.scss";

// Still a fixed shape: the tile shows the shapes saved in its content once it's connected to
// the model.
const kNodes: Node<IFlowchartNodeData>[] = [
  {
    id: "1",
    type: "rectangle",
    position: { x: 50, y: 50 },
    data: { ...kFlowchartMinSize.rectangle }
  }
];

export const FlowchartToolComponent: React.FC<ITileProps> = observer(() => {
  // React Flow builds its element ids from this, so each instance (including read-only copies
  // and thumbnails of the same tile) needs its own.
  const flowId = useId();
  return (
    <div className="tile-content flowchart-tool">
      <BasicEditableTileTitle />
      <div className="flowchart-canvas">
        <ReactFlow
          id={flowId}
          nodes={kNodes}
          nodeTypes={kFlowchartNodeTypes}
          fitView
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          elementsSelectable={false}
          panOnDrag={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          disableKeyboardA11y
          // React Flow listens for these keys on the whole document and cancels their default
          // action, so a static canvas turns them all off.
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          panActivationKeyCode={null}
          zoomActivationKeyCode={null}
          attributionPosition="bottom-left"
        />
      </div>
    </div>
  );
});
FlowchartToolComponent.displayName = "FlowchartToolComponent";
