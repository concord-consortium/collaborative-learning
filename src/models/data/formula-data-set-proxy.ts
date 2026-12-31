import {
  IDataSet as IFormulaDataSet
} from "@concord-consortium/codap-formulas/models/data/data-set";
import {
  CaseInfo,
  ICase as IFormulaCase,
  IItem
} from "@concord-consortium/codap-formulas/models/data/data-set-types";
import {
  IAttribute as IFormulaAttribute
} from "@concord-consortium/codap-formulas/models/data/attribute";
import {
  ICollection as IFormulaCollection
} from "@concord-consortium/codap-formulas/models/data/collection";
import { observable } from "mobx";
import { types } from "mobx-state-tree";
import { IAttribute } from "./attribute";
import { ICase, IDataSet } from "./data-set";

// The formula engine names an attribute by its id inside a mathjs expression, where an id such as
// "aB3-xY9" or Dataflow's "aB3xY9*node-1" would be read as arithmetic. So every character that is
// not a letter or digit is spelled as its hex code between underscores. The underscore is spelled
// out too, which is what makes this reversible for any id.
function formulaSafeId(id: string): string {
  return id.replace(/[^A-Za-z0-9]/g, char => `_${char.codePointAt(0)!.toString(16)}_`);
}

function idFromFormulaSafeId(id: string): string {
  return id.replace(/_([0-9a-f]+)_/g, (_match, hex) => String.fromCodePoint(parseInt(hex, 16)));
}

function getFormulaAttribute(attr: IAttribute): IFormulaAttribute {
  return  {
    id: formulaSafeId(attr.id),
    name: attr.name || "",
    title: attr.name || "",
    formula: attr.formula,
    hasFormula: attr.formula != null,
    // FIXME: need to validate the formula
    hasValidFormula: attr.formula != null,
    strValues: attr.strValues,
    numValue: attr.numValue
  };
}

const kDefaultCollectionId = "__default-collection__";


/**
 * FormulaDataSetProxy is a MobX State Tree (MST) model that acts as a proxy
 * for a CLUE IDataSet, allowing it to be used with the formula system.
 * It provides methods and views that mimic the expected interface of a formula data set.
 */
const FormulaDataSetProxy = types.model("FormulaDataSetProxy", {
})
.volatile(self => ({
  dataSet: {} as IDataSet,
}))
.actions(self => ({
  setCLUEDataSet(dataSet: IDataSet) {
    self.dataSet = dataSet;
  }
}))
.views(self => ({
  get _itemIds() {
    return self.dataSet.cases?.map(({ __id__ }) => __id__) ?? [];
  },
}))
.views(self => ({
  get allICases(): IFormulaCase[] {
    return self.dataSet.getCases(self._itemIds);
  }
}))
.views(self => ({
  get defaultCollection(): IFormulaCollection {
    // CLUE doesn't support collections, so return a single ungrouped collection
    return {
      id: kDefaultCollectionId,
      attributes: self.dataSet.attributes.map(getFormulaAttribute),
      cases: self.allICases,
      // FIXME: what should caseGroups be?
      caseGroups: [],
      caseIds: self._itemIds,
    };
  }
}))
.views(self => ({
  get id() {
    return self.dataSet.id;
  },
  get name() {
    return self.dataSet.name || "";
  },
  get title() {
    return self.dataSet.name || "";
  },
  get itemIdsHash() {
    // This is supposed to be a hash of the item IDs, it is used by the formula system
    // to watch the set of items, like when items are added or removed.
    // In CLUE we are also using it to watch the values of the attributes.
    // In CODAP the values are "watched" by monitoring calls to setCaseValues, but
    // because this proxy is only used by the formula library, the setCaseValues action
    // here will not be called by CLUE.
    // This approach of updating a hash based on the values is in-efficient,
    // but in CLUE the number of items and attributes is relatively small.
    const stringsOfDataSet: string[] = [];
    const caseIds: string[] = [];
    self.dataSet.cases?.forEach(({ __id__ }) => {
      stringsOfDataSet.push(__id__);
      caseIds.push(__id__);
    });
    // Key per-value entries by case id (not index) so that reordering the
    // cases (e.g. via DataSet.sortCases) doesn't change the string set and
    // wrongly trigger formula re-evaluation, which would call back into
    // setCanonicalCaseValues and reset sort state.
    self.dataSet.attributes.forEach(attr => {
      attr.strValues.forEach((value, index) => {
        stringsOfDataSet.push(`${attr.id}-${caseIds[index]}-${value}`);
      });
    });

    return hashStringSet(stringsOfDataSet);
  },
  get attrNameMap() {
    const attrNameMap = observable.map<string, string>({}, { name: "attrNameMap" });
    self.dataSet.attributes.forEach(attr => {
      attrNameMap.set(attr.name, formulaSafeId(attr.id));
    });
    return attrNameMap;
  },
  get collections() {
    // CLUE doesn't support collections, so return a single-element array
    return [self.defaultCollection];
  },
  get attributes() {
    return self.dataSet.attributes.map(getFormulaAttribute);
  },
  getValue(caseID: string, attributeID: string) {
    return self.dataSet.getValue(caseID, idFromFormulaSafeId(attributeID));
  },
  attrFromID(attrId: string): IFormulaAttribute | undefined {
    const attr = self.dataSet.attrFromID(idFromFormulaSafeId(attrId));
    return attr ? getFormulaAttribute(attr) : undefined;
  },
  validateCases() {
    // The main purpose of validateCases() is to group cases in hierarchical data sets.
    // Since CLUE doesn't support hierarchy, doing nothing may be fine.
    // Just to be safe, we log a warning incase a formula triggers this call.
    console.warn("validateCases is not implemented in formula data set proxy");
    return undefined;
  },
  getAttribute(id: string): IFormulaAttribute | undefined {
    const attr = self.dataSet.attrFromID(idFromFormulaSafeId(id));
    return attr ? getFormulaAttribute(attr) : undefined;
  },
  getCollectionIndex(collectionId?: string): number {
    if (collectionId === kDefaultCollectionId) {
      // CLUE doesn't support collections, so default collection is at index 0
      return 0;
    }

    // Anything else is invalid.
    console.warn(`getCollectionIndex: collectionId ${collectionId} is not valid`);
    return -1;
  },
  getCollectionForAttribute(attributeId: string) {
    // CLUE doesn't support collections, so return the default collection
    return self.defaultCollection;
  },
  getCollectionForCase(caseId: string) {
    // CLUE doesn't support collections, so return the default collection
    return self.defaultCollection;
  },
  get caseInfoMap(): Map<string, CaseInfo> {
    // CHECKME: do we need to return something here?
    // This is primarily used for grouping in hierarchical data sets, so this might be fine.
    return new Map<string, CaseInfo>();
  },
  getItemIndex(itemId: string): number {
    return self._itemIds.indexOf(itemId);
  },
  // CHECKME: this might need to return numeric values when
  // that is what CODAP would do
  getValueAtItemIndex(index: number, attributeID: string): string | undefined {
    const attr = self.dataSet.attrFromID(idFromFormulaSafeId(attributeID));
    if (attr) {
      return attr.strValues[index];
    }
    return undefined;
  },
  get items(): readonly IItem[] {
    return self._itemIds.map(id => ({ __id__: id }));
  },
  get hasFilterFormula() {
    return false;
  },
  get itemsNotSetAside(): string[] {
    // CODAP has a concept of hidden items, CLUE does not.
    return self._itemIds;
  },
  getItem(itemId: string): IItem | undefined {
    console.warn("getItem is not implemented in formula data set proxy");
    return undefined;
  },
  get filterFormula() {
    // CLUE doesn't support filter formulas, so always return undefined
    return undefined;
  },
  getAttributeByName(name: string): IFormulaAttribute | undefined {
    const attr = self.dataSet.attrFromName(name) || undefined;
    return attr ? getFormulaAttribute(attr) : undefined;
  },
  attrIDFromName(name: string): string | undefined {
    const attr = self.dataSet.attrFromName(name);
    return attr ? formulaSafeId(attr.id) : undefined;
  }
}))
.views(self => ({
  getCollectionForAttributes(attributeIds: string[]) {
    self.validateCases();
    return self.defaultCollection;
  },
}))
.views(self => ({
  getCasesForAttributes(attributeIds: string[]): IFormulaCase[] {
    // Because CLUE doesn't support collections, we just return all of the cases
    return self.allICases;
  },
}))
.actions(self => ({
  setCaseValues(cases: IFormulaCase[]) {
    const transformedCases = cases.map((c) => {
      // Create a new case object with transformed attribute IDs
      const newCase: IFormulaCase = { __id__: c.__id__ };
      Object.keys(c).forEach((key) => {
        newCase[idFromFormulaSafeId(key)] = c[key];
      });
      return newCase;
    });
    // FIXME: the formula system works with strings, numbers, booleans, dates, and undefined values
    // but CLUE only supports strings, numbers, and undefined values.
    // We should sanitize the cases to ensure they are valid for CLUE.
    self.dataSet.setCanonicalCaseValues(transformedCases as ICase[]);
  },
  updateFilterFormulaResults() {
    // This is a no-op in CLUE, and it shouldn't be called so
    // log a warning if it is
    console.warn("updateFilterFormulaResults is not implemented in formula data set proxy");
  },
  setFilterFormulaError(error: string) {
    // This is a no-op in CLUE, and it shouldn't be called so
    // log a warning if it is
    console.warn("setFilterFormulaError is not implemented in formula data set proxy");
  },
}));

/**
 * Create a formula data set proxy for a given CLUE IDataSet.
 * This function wraps the CLUE IDataSet in a FormulaDataSetProxy,
 * allowing it to be used with the formula system.
 *
 * It is best to reuse an existing FormulaDataSetProxy if one exists.
 * That can be done by looking at the dataSets property of the formula manager
 *
 * @param dataSet
 * @returns
 */
export function createFormulaDataSetProxy(dataSet: IDataSet): IFormulaDataSet {
  const formulaDataSet = FormulaDataSetProxy.create();
  formulaDataSet.setCLUEDataSet(dataSet);
  return formulaDataSet;
}

/*
 * hashString()
 *
 * Returns a 32-bit hash value for a string.
 * Provided by ChatGPT, but apparently originally developed by Daniel J. Bernstein.
 */
export function hashString(str: string) {
  // Simple hash function for a single string (e.g., DJB2)
  let hash = 5381;
  for (let i = 0; i < str.length; i++) {
    // eslint-disable-next-line no-bitwise
    hash = (hash * 33) ^ str.charCodeAt(i);
  }
  // eslint-disable-next-line no-bitwise
  return hash >>> 0; // Convert to unsigned 32-bit integer
}

/*
 * hashStringSet()
 *
 * returns an order-invariant hash value for a set of strings (e.g. ids).
 * developed with the help of ChatGPT.
 */
export function hashStringSet(strings: string[]) {
  return strings
    .map(hashString)
    // eslint-disable-next-line no-bitwise
    .reduce((acc, hash) => acc ^ hash, 0); // XOR all individual hashes
}
