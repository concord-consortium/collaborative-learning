import React from "react";
import { defaultFlowchartContent, FlowchartContentModelType } from "../models/flowchart-content";

// The toolbar buttons are rendered by the tile toolbar rather than the tile, so they reach the
// tile's content through this context. The default is never meant to be used; it only saves
// every consumer from checking for undefined.
export const FlowchartContentModelContext =
  React.createContext<FlowchartContentModelType>(defaultFlowchartContent());
