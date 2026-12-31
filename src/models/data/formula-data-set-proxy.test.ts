import { evaluateFormulas } from "../formula/formula-test-harness";
import { SharedDataSet } from "../shared/shared-data-set";
import { addAttributeToDataSet, addCasesToDataSet } from "./data-set";

/** The values of a column computed by `formula` from a "source" column that has the given id. */
function valuesFromSourceWithId(sourceId: string, formula: string) {
  const sharedDataSet = SharedDataSet.create();
  const dataSet = sharedDataSet.dataSet;
  dataSet.addAttributeWithID({ id: sourceId, name: "source" });
  addAttributeToDataSet(dataSet, { name: "result" });
  const result = dataSet.attrFromName("result")!;
  result.setFormula(formula);
  addCasesToDataSet(dataSet, [{ source: 50 }, { source: 100 }]);

  evaluateFormulas(sharedDataSet);

  return dataSet.cases.map(c => dataSet.getStrValue(c.__id__, result.id));
}

describe("a formula naming a column whose id is not a formula symbol", () => {
  // The formula engine names a column by its id, so an id is read as part of the expression.
  it.each([
    ["a dash, as in a generated id", "aB3-xY9"],
    ["a star, as in a column Dataflow records", "aB3xY9*node-1"],
    ["several other characters", "a.b:c d/e+f"],
    ["text that looks like an escape", "a_D_A_S_H_b-c"],
  ])("evaluates when the id has %s", (_description, sourceId) => {
    expect(valuesFromSourceWithId(sourceId, "source * 1.8")).toEqual(["90", "180"]);
  });
});
