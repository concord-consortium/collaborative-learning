import React from "react";
import { Provider } from "mobx-react";
import { render } from "@testing-library/react";
import { IStores } from "../../models/stores/stores";
import { IClassLabelContext } from "../../models/stores/seismic/class-labels";
import { getClassLabelContext, useClassLabelContext } from "./use-class-label-context";

interface IFakeOptions {
  connected?: boolean;
  userId?: string;
  classHash?: string;
  document?: { uid: string, groupId?: string, concurrent?: boolean } | null;
}

function makeStores(options: IFakeOptions = {}): IStores {
  const {
    connected = true, userId = "student-1", classHash = "class-hash",
    document = { uid: "student-1" }
  } = options;
  return {
    db: {
      firestore: {
        isConnected: connected,
        getRootFolder: () => "/authed/portal/"
      }
    },
    user: { id: userId, classHash },
    documents: {
      findDocumentOfTile: (tileId: string) => (tileId === "tile1" ? document : null)
    }
  } as unknown as IStores;
}

const expectedContext: IClassLabelContext = {
  firestoreRoot: "/authed/portal/", userId: "student-1", classHash: "class-hash"
};

describe("getClassLabelContext", () => {
  it("returns a context for the owner's editable individual document", () => {
    expect(getClassLabelContext(makeStores(), "tile1", false)).toEqual(expectedContext);
    expect(getClassLabelContext(makeStores(), "tile1", undefined)).toEqual(expectedContext);
  });

  it("returns undefined when the tile is read-only", () => {
    expect(getClassLabelContext(makeStores(), "tile1", true)).toBeUndefined();
  });

  it("returns undefined for another user's document", () => {
    expect(getClassLabelContext(makeStores({ document: { uid: "student-2" } }), "tile1", false))
      .toBeUndefined();
  });

  it("returns undefined for a group document", () => {
    const stores = makeStores({ document: { uid: "student-1", groupId: "group-1" } });
    expect(getClassLabelContext(stores, "tile1", false)).toBeUndefined();
  });

  it("returns undefined for a concurrent document", () => {
    const stores = makeStores({ document: { uid: "student-1", concurrent: true } });
    expect(getClassLabelContext(stores, "tile1", false)).toBeUndefined();
  });

  it("returns undefined without a class", () => {
    expect(getClassLabelContext(makeStores({ classHash: "" }), "tile1", false)).toBeUndefined();
  });

  it("returns undefined without a user id", () => {
    expect(getClassLabelContext(makeStores({ userId: "" }), "tile1", false)).toBeUndefined();
  });

  it("returns undefined when Firestore isn't connected", () => {
    expect(getClassLabelContext(makeStores({ connected: false }), "tile1", false)).toBeUndefined();
  });

  it("returns undefined when the tile isn't in a known document", () => {
    expect(getClassLabelContext(makeStores(), "other-tile", false)).toBeUndefined();
    expect(getClassLabelContext(makeStores(), undefined, false)).toBeUndefined();
  });
});

describe("useClassLabelContext", () => {
  it("reads the stores from the provider", () => {
    let result: IClassLabelContext | undefined;
    const Probe = () => {
      result = useClassLabelContext("tile1", false);
      return null;
    };
    render(<Provider stores={makeStores()}><Probe/></Provider>);
    expect(result).toEqual(expectedContext);
  });
});
