import { ClassicPreset } from "rete";
import { autorun } from "mobx";
import { Instance, isAlive } from "mobx-state-tree";
import { numSocket } from "./num-socket";
import { NodeDemoOutputTypes, NodePlotRed, kBinaryOutputTypes, kDemoGripperOutputTypes, kServoOutputTypes }
  from "../model/utilities/node";
import { BaseNode, BaseNodeModel, NoOutputs } from "./base-node";
import { DropdownListControl, IDropdownListControl } from "./controls/dropdown-list-control";
import { typeField } from "../../../utilities/mst-utils";
import { INodeServices } from "./service-types";
import { DemoOutputControl } from "./controls/demo-output-control";
import { InputValueControl } from "./controls/input-value-control";
import { IPlotScale, MinigraphOptions } from "./dataflow-node-plot-types";
import { getValueOrZero } from "./utilities/view-utilities";
import { servoAngleForValue, servoDisplayMessage, servoPlotScale } from "./utilities/servo";

const tiltMinigraphOptions: MinigraphOptions = {
  backgroundColor: "#fff",
  borderColor: NodePlotRed
};

export const DemoOutputNodeModel = BaseNodeModel.named("DemoOutputNodeModel")
.props({
  type: typeField("Demo Output"),
  outputType: "Light Bulb",
})
.volatile(self =>  ({
  // Initialize tilt to 0 whether we use it or not
  tilt: 0,
  targetClosed: 0,
  currentClosed: 0,
  targetTilt: 0,
  currentTilt: 0,
  // lastTick hopefully can be handled by the tick function instead of being stored here
}))
.actions(self => ({
  setTilt(tilt: number | null | undefined) {
    if (self.outputType === "Advanced Grabber") {
      if (tilt != null && (tilt === 1 || tilt === 0 || tilt === -1)) {
        // Only update the tilt if it is a legal value: 1, 0, -1
        self.tilt = tilt;
      }
    }
  }
}))
.actions(self => ({
  setOutputType(val: string) {
    // A Servo's 180 degrees read as a Gripper's percentage would graph as 18000 on a 0-100 axis.
    if (val !== self.outputType) self.resetGraphForNewUnits();
    self.outputType = val;
    // We call process here so the tilt can be added or removed from
    // the watched values. By using the data function to do this we ensure
    // this change only happens one time even if there are two views of this
    // tile in the same CLUE application
    self.process();
  }
}));
export interface IDemoOutputNodeModel extends Instance<typeof DemoOutputNodeModel> {}

export class DemoOutputNode extends BaseNode<
  {
    nodeValue: ClassicPreset.Socket,
    tilt: ClassicPreset.Socket
  },
  NoOutputs,
  {
    outputType: IDropdownListControl,
    demoOutput: DemoOutputControl
  },
  IDemoOutputNodeModel
> {
  disposeTiltMonitor?: () => void;

  constructor(
    id: string | undefined,
    model: IDemoOutputNodeModel,
    services: INodeServices
  ) {
    super(id, model, services);

    const nodeValueInput = new ClassicPreset.Input(numSocket, "NodeValue");
    this.addInput("nodeValue", nodeValueInput);

    // Copy the types so typescript doesn't complain that they are readonly
    const outputTypes = [...NodeDemoOutputTypes];
    const dropdownControl = new DropdownListControl(this, "outputType", model.setOutputType, outputTypes);
    this.addControl("outputType", dropdownControl);

    const demoOutputControl = new DemoOutputControl(model);
    this.addControl("demoOutput", demoOutputControl);

    const inputValueControl = new InputValueControl(this, "nodeValue", "", "Display for nodeValue",
      this.getNodeValueDisplayMessage);
    nodeValueInput.addControl(inputValueControl);

    // This is in an autorun so it will get triggered even when we are readonly
    this.disposeTiltMonitor = autorun(() => {
      if (model.outputType === "Advanced Grabber") {
        if (!this.hasInput("tilt")) {
          const tiltInput = new ClassicPreset.Input(numSocket, "Tilt");
          this.addInput("tilt", tiltInput);

          const inputTiltControl = new InputValueControl(this, "tilt", "tilt: ", "Display for tilt",
            this.getTiltDisplayMessage);
          tiltInput.addControl(inputTiltControl);

          // Tell rete to re-draw the node since we changed our inputs
          this.services.update("node", this.id);
        }
      } else {
        if (!this.hasInput("tilt")) return;

        if (!this.readOnly) {
          // Make sure we don't have any connections
          // Only run this when we are not readOnly since this is modifying the model
          this.services.removeInputConnection(this.id, "tilt");
        }

        this.removeInput("tilt");
        // Tell rete to re-draw the node since we changed our inputs
        this.services.update("node", this.id);
      }
    });
  }

  getTiltDisplayMessage = () => {
    if (!isAlive(this.model)) return "";

    const { tilt } = this.model;
    return tilt === 1 ? "up" : tilt === -1 ? "down" : "center";
  };

  private get servoProportionMode() {
    return this.services.stores.appConfig.getSetting("servoInputMode", "dataflow") === "proportion";
  }

  getPlotScale(valueKey: string): IPlotScale | undefined {
    // Only the block's own value sets the axis. Tilt is watched but never declares a scale, so
    // it can't be converted by the position's.
    if (valueKey !== "nodeValue") return undefined;
    const { outputType } = this.model;
    if (kServoOutputTypes.includes(outputType)) {
      return servoPlotScale(this.servoProportionMode);
    }
    if (kDemoGripperOutputTypes.includes(outputType)) {
      // Stored as the 0-1 fraction GrabberAnimation's playToPercent takes; the field reads a
      // percentage, so the graph does too.
      return { toPlot: value => value * 100, min: 0, max: 100 };
    }
    if (kBinaryOutputTypes.includes(outputType)) {
      return { min: 0, max: 1 };
    }
    return undefined;
  }

  getNodeValueDisplayMessage = () => {
    if (!isAlive(this.model)) return "";

    const nodeValue = this.model.nodeValue ?? 0;
    if (kBinaryOutputTypes.includes(this.model.outputType)) {
      return nodeValue === 0 ? "off" : "on";
    } else if (kServoOutputTypes.includes(this.model.outputType)) {
      return servoDisplayMessage(nodeValue, this.servoProportionMode);
    } else {
      const hundredPercentClosed = Math.round(nodeValue * 10) * 10;
      return `${hundredPercentClosed}% closed`;
    }
  };

  getSharedProgramNodeValue() {
    // we don't have room for "100% closed" in the mini node
    return this.getNodeValueDisplayMessage().split(" ")[0];
  }

  data({nodeValue, tilt}: {nodeValue?: number[], tilt?: number[]}) {
    const { model } = this;
    if (model.outputType === "Advanced Grabber") {
      model.watchedValues.tilt = tiltMinigraphOptions;
    } else {
      delete model.watchedValues.tilt;
    }

    // if there is not a valid input, use 0
    const value = getValueOrZero(nodeValue);

    if (kBinaryOutputTypes.includes(this.model.outputType)) {
      // if there is not a valid input, use 0
      // otherwise convert all non-zero to 1
      const newValue = (value == null || isNaN(value)) ? 0 : +(value !== 0);
      this.saveNodeValue(newValue);
    } else if (kServoOutputTypes.includes(this.model.outputType)) {
      // A Servo is driven in degrees, so it must not go through the 0-1 clamp below: that turns
      // every angle a student can type into 1 degree. Stored in degrees like the live Servo.
      this.saveNodeValue(servoAngleForValue(value, this.servoProportionMode));
    } else {
      // Clamp the value between 0 and 1
      const newValue = (value == null) ? 0 : Math.max(0, Math.min(1, value));
      this.saveNodeValue(newValue);
    }

    const tiltValue = tilt ? tilt[0] : 0;
    model.setTilt(tiltValue);
    return {};
  }

  dispose() {
    this.disposeTiltMonitor?.();
  }
}
