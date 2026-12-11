import { DataflowContentModelType } from "../dataflow-content";
import { addCanonicalCasesToDataSet, IDataSet } from "../../../../models/data/data-set";
import { ICaseCreation } from "../../../../models/data/data-set-types";
import { servoPercent } from "../../nodes/utilities/servo";
import { IDataflowNodeModel } from "../dataflow-program-model";
import { IDemoOutputNodeModel } from "../../nodes/demo-output-node";
import { ILiveOutputNodeModel } from "../../nodes/live-output-node";
import { kDemoGripperOutputTypes, kServoOutputTypes } from "./node";

// Converting to a percentage can turn 0.07 into 7.000000000000001, which export and the AI would show.
const roundPercent = (percent: number) => Math.round(percent * 1e4) / 1e4;

// Each column is recorded in the units its block shows, which for these outputs is not what they store.
// Tables recorded before this conversion hold the stored units, and rows added to them now are in the
// new ones. Old tables are deliberately not converted or kept apart: research needs to see exactly
// what students were shown.
function recordedValue(data: IDataflowNodeModel["data"], servoProportionMode: boolean) {
  const { nodeValue } = data;
  if (nodeValue == null) return nodeValue;
  const outputType = data.type === "Demo Output" ? (data as IDemoOutputNodeModel).outputType
    : data.type === "Live Output" ? (data as ILiveOutputNodeModel).liveOutputType : undefined;
  if (data.type === "Demo Output" && outputType && kDemoGripperOutputTypes.includes(outputType)) {
    return roundPercent(nodeValue * 100);
  }
  if (outputType && kServoOutputTypes.includes(outputType) && servoProportionMode) {
    return roundPercent(servoPercent(nodeValue));
  }
  return nodeValue;
}

// this function adds one to index to skip time attribute
export function getAttributeIdForNode(dataSet: IDataSet, nodeIndex: number) {
  // The table might have been modified by the user so the attributes might
  // not exist or match up. We do not currently check if the attributes match
  // up, but we handle when the index is out of bounds or if the attribute
  // has become undefined somehow.
  const attrIndex = nodeIndex + 1;
  if (attrIndex >= dataSet.attributes.length) return undefined;
  return dataSet.attributes[attrIndex]?.id;
}

export function recordCase(content: DataflowContentModelType) {
  const { dataSet, program } = content;
  const servoProportionMode = content.outputConfig?.servoInputMode === "proportion";

  //Attributes look like the point number as col 1 followed by all nodes
  const aCase: ICaseCreation = {};

  // The point number is the row's position, so a recorded run started after single samples
  // continues their numbering instead of restarting at 1.
  aCase[dataSet.attributes[0].id] = dataSet.cases.length + 1;

  //loop through attribute (nodes) and write each value
  let idx = 0;
  program.nodes.forEach((node) => {
    const key = getAttributeIdForNode(dataSet, idx);

    // The user might have deleted an attribute while the data is recording.
    // In this case we'll continue recording and not crash. The data will
    // go in the wrong columns if the user deleted an attribute other than the
    // last one.
    if (!key) return;

    // TODO: This approach will show NaN as "NaN" in the table.
    // That is what was happening before.
    // Perhaps we want to show it as an empty value instead:
    // aCase[key] = nodeValue == null || isNaN(nodeValue) ? null : nodeValue;
    aCase[key] = recordedValue(node.data, servoProportionMode);
    idx++;
  });
  addCanonicalCasesToDataSet(dataSet, [aCase]);
}
