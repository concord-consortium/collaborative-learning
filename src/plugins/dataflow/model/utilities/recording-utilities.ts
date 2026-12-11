import { DataflowContentModelType } from "../dataflow-content";
import { addCanonicalCasesToDataSet, IDataSet } from "../../../../models/data/data-set";
import { ICaseCreation } from "../../../../models/data/data-set-types";
import { servoPercent } from "../../nodes/utilities/servo";
import { IDataflowNodeModel } from "../dataflow-program-model";
import { IDemoOutputNodeModel } from "../../nodes/demo-output-node";
import { ILiveOutputNodeModel } from "../../nodes/live-output-node";
import { kDemoGripperOutputTypes, kServoOutputTypes } from "./node";

/**
 * The units of a capture column that holds a percentage. prepareCapture marks the column, and
 * recordCase converts only into marked columns: a capture made before these outputs were recorded
 * as percentages has no mark, so rows appended to it keep the units already in it.
 */
export const kPercentUnits = "%";

// Converting to a percentage can turn 0.07 into 7.000000000000001, which export and the AI would show.
const roundPercent = (percent: number) => Math.round(percent * 1e4) / 1e4;

/**
 * For an output that stores something other than the percentage its block shows, the conversion
 * to that percentage: a servo stores degrees whatever the unit shows, and a demo gripper a 0-1
 * fraction it shows as "% closed".
 */
export function percentConversion(data: IDataflowNodeModel["data"], servoProportionMode: boolean) {
  const outputType = data.type === "Demo Output" ? (data as IDemoOutputNodeModel).outputType
    : data.type === "Live Output" ? (data as ILiveOutputNodeModel).liveOutputType : undefined;
  if (data.type === "Demo Output" && outputType && kDemoGripperOutputTypes.includes(outputType)) {
    return (fraction: number) => fraction * 100;
  }
  if (outputType && kServoOutputTypes.includes(outputType) && servoProportionMode) {
    return servoPercent;
  }
  return undefined;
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
    const { nodeValue } = node.data;
    const toPercent = dataSet.attributes[idx + 1]?.units === kPercentUnits
      ? percentConversion(node.data, servoProportionMode) : undefined;
    aCase[key] = nodeValue != null && toPercent ? roundPercent(toPercent(nodeValue)) : nodeValue;
    idx++;
  });
  addCanonicalCasesToDataSet(dataSet, [aCase]);
}
