import React from "react";
import { act, render, screen } from "@testing-library/react";
import { DocumentWorkspaceComponent } from "./document-workspace";
import { CanonicalSlotOwnerChangedError } from "../../lib/scoped-document-pointers";
import { Logger } from "../../lib/logger";
import { LogEventName } from "../../lib/logger-types";

// `componentDidUpdate` reports loading measurements through gtag, which no test page defines.
jest.mock("../../utilities/loading-utils", () => ({
  showLoadingMessage: jest.fn(),
  removeLoadingMessage: jest.fn(),
  logLoadingAndDocumentMeasurements: jest.fn()
}));

// The component reads everything through `this.props.stores`, so the File ▸ Group Doc handler can be
// exercised on a bare instance. Only the three collaborators it touches are stubbed.
const buildStores = (getOrCreateGroupDocument: jest.Mock) => ({
  db: { getOrCreateGroupDocument },
  persistentUI: { problemWorkspace: { setPrimaryDocument: jest.fn() } },
  ui: { setError: jest.fn() }
});

// `inject` wraps the class, so the component itself is reached through `wrappedComponent`.
const WrappedComponent: any = (DocumentWorkspaceComponent as any).wrappedComponent ?? DocumentWorkspaceComponent;

const openGroupDocument = (stores: any) => {
  const component: any = new WrappedComponent({ stores });
  return component.handleOpenGroupDocument();
};

describe("DocumentWorkspaceComponent File ▸ Group Doc", () => {
  it("opens the group document", async () => {
    const groupDoc = { key: "group-doc" };
    const stores = buildStores(jest.fn().mockResolvedValue(groupDoc));
    await openGroupDocument(stores);
    expect(stores.persistentUI.problemWorkspace.setPrimaryDocument).toHaveBeenCalledWith(groupDoc);
    expect(stores.ui.setError).not.toHaveBeenCalled();
  });

  // Nothing else opens a group document when the unit does not start students in one, so abandoning the
  // click would leave the user on their old document with no explanation.
  it("retries for the new group when membership moved during the click", async () => {
    const newGroupDoc = { key: "new-group-doc" };
    const getOrCreate = jest.fn()
      .mockRejectedValueOnce(new CanonicalSlotOwnerChangedError("slots/a", "slots/b"))
      .mockResolvedValueOnce(newGroupDoc);
    const stores = buildStores(getOrCreate);
    await openGroupDocument(stores);
    expect(getOrCreate).toHaveBeenCalledTimes(2);
    expect(stores.persistentUI.problemWorkspace.setPrimaryDocument).toHaveBeenCalledWith(newGroupDoc);
    expect(stores.ui.setError).not.toHaveBeenCalled();
  });

  it("gives up rather than spinning when membership keeps moving", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const getOrCreate = jest.fn()
      .mockRejectedValue(new CanonicalSlotOwnerChangedError("slots/a", "slots/b"));
    const stores = buildStores(getOrCreate);
    await openGroupDocument(stores);
    expect(getOrCreate.mock.calls.length).toBeLessThanOrEqual(3);
    expect(stores.persistentUI.problemWorkspace.setPrimaryDocument).not.toHaveBeenCalled();
    // Leaves a trace for a developer without putting a race in front of the student.
    expect(warnSpy).toHaveBeenCalled();
    expect(stores.ui.setError).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("reports a failure that is not a group change", async () => {
    const failure = new Error("firestore unavailable");
    const stores = buildStores(jest.fn().mockRejectedValue(failure));
    await openGroupDocument(stores);
    expect(stores.ui.setError).toHaveBeenCalledWith(failure);
    expect(stores.persistentUI.problemWorkspace.setPrimaryDocument).not.toHaveBeenCalled();
  });
});

const buildTimeoutStores = (primaryDocumentKey?: string, document?: any) => ({
  persistentUI: { problemWorkspace: { primaryDocumentKey } },
  documents: { getDocument: jest.fn().mockReturnValue(document) },
  appConfig: { startsInGroupDocument: false },
  user: { id: "42", portal: "learn.concord.org", isStudent: true }
});

describe("DocumentWorkspaceComponent when the primary document does not open", () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  const timedOutComponent = (primaryDocumentKey?: string, document?: any) => {
    const component: any = new WrappedComponent({ stores: buildTimeoutStores(primaryDocumentKey, document) });
    component.setState = jest.fn();
    return component;
  };

  // Nothing rejects or times out the promise the primary document is awaited on, so without this the
  // workspace stays blank with no record anywhere that it did.
  it("reports the failure once the wait is up", () => {
    const component = timedOutComponent();

    component.handleDocumentOpenTimeout();

    expect(component.setState).toHaveBeenCalledWith({ primaryDocumentMessage: "failed" });
    expect(logSpy).toHaveBeenCalledWith(
      LogEventName.PRIMARY_DOCUMENT_OPEN_FAILED, expect.objectContaining({ waitedMs: 30000 })
    );
  });

  // The document arriving a moment before the timer fires is the common case on a slow connection,
  // and a student whose document is on screen must never be told it is missing.
  it("says nothing when the document arrived before the wait was up", () => {
    const component = timedOutComponent("doc-1", { key: "doc-1" });

    component.handleDocumentOpenTimeout();

    expect(component.setState).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("says nothing after the workspace has gone away", () => {
    const component = timedOutComponent();
    component.unmounted = true;

    component.handleDocumentOpenTimeout();

    expect(component.setState).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("DocumentWorkspaceComponent blank workspace", () => {
  const renderWorkspace = (primaryDocumentMessage?: "loading" | "failed") => {
    const stores: any = {
      appMode: "test",
      appConfig: { toolbar: [] },
      documents: { getDocument: jest.fn().mockReturnValue(undefined) },
      persistentUI: { problemWorkspace: {} },
      groups: { virtualDocumentForGroup: jest.fn() }
    };
    const component: any = new WrappedComponent({ stores });
    component.state = { primaryDocumentMessage };
    return component.render();
  };

  // A fast load must not flash a message on its way in.
  it("stays empty while the document may still arrive", () => {
    expect(JSON.stringify(renderWorkspace())).not.toContain("document-open-message");
  });

  it("shows the loading message while the student waits", () => {
    const rendered = JSON.stringify(renderWorkspace("loading"));
    expect(rendered).toContain("Loading this document");
    expect(rendered).not.toContain("Something went wrong");
  });

  it("shows the failure message once the document is known not to have opened", () => {
    expect(JSON.stringify(renderWorkspace("failed"))).toContain("Something went wrong");
  });
});

describe("DocumentWorkspaceComponent when a late document arrives", () => {
  const buildLateStores = (document: any) => ({
    documents: { getDocument: jest.fn().mockReturnValue(document), all: [] },
    teacherGuide: undefined,
    problem: { sections: [] },
    persistentUI: { problemWorkspace: { primaryDocumentKey: "doc-1" } },
    curriculumDocSections: []
  });

  // The student has already been told the document is missing. Leaving the message up over a document
  // that has since loaded is worse than never showing it.
  it("takes the message down", () => {
    const stores: any = buildLateStores({ key: "doc-1" });
    const component: any = new WrappedComponent({ stores });
    component.state = { primaryDocumentMessage: "failed" };
    component.setState = jest.fn();

    component.componentDidUpdate();

    expect(component.setState).toHaveBeenCalledWith({ primaryDocumentMessage: undefined });
  });

  // setState in componentDidUpdate re-enters it, so it has to be reached only when something changes.
  it("does not set state when no message is showing", () => {
    const stores: any = buildLateStores({ key: "doc-1" });
    const component: any = new WrappedComponent({ stores });
    component.state = {};
    component.setState = jest.fn();

    component.componentDidUpdate();

    expect(component.setState).not.toHaveBeenCalled();
  });
});

describe("DocumentWorkspaceComponent open timer", () => {
  let logSpy: jest.SpyInstance;
  let initialDocsSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers();
    logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);
    initialDocsSpy = jest.spyOn(WrappedComponent.prototype, "guaranteeInitialDocuments")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    initialDocsSpy.mockRestore();
    logSpy.mockRestore();
    jest.useRealTimers();
  });

  const mountWorkspace = (getDocument = jest.fn()) => {
    const stores: any = {
      ...buildTimeoutStores(),
      appMode: "test",
      appConfig: { startsInGroupDocument: false, toolbar: [] },
      documents: { getDocument, all: [] },
      groups: { virtualDocumentForGroup: jest.fn() },
      problem: { sections: [] },
      curriculumDocSections: []
    };
    const ref = React.createRef<any>();
    const view = render(<WrappedComponent ref={ref} stores={stores} />);
    return { ...view, ref };
  };

  it("shows the loading message at 3 seconds and not before", () => {
    mountWorkspace();

    act(() => { jest.advanceTimersByTime(2999); });
    expect(screen.queryByRole("status")).toBeNull();

    act(() => { jest.advanceTimersByTime(1); });
    expect(screen.getByRole("status")).toHaveTextContent("Loading this document");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("replaces the loading message with the failure message once, at 30 seconds and not before", () => {
    mountWorkspace();

    act(() => { jest.advanceTimersByTime(29999); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();

    act(() => { jest.advanceTimersByTime(1); });
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong loading this document");
    expect(screen.queryByRole("status")).toBeNull();
    expect(logSpy).toHaveBeenCalledTimes(1);
    expect(logSpy).toHaveBeenCalledWith(LogEventName.PRIMARY_DOCUMENT_OPEN_FAILED, expect.anything());
  });

  it("is cancelled when the document arrives", () => {
    const getDocument = jest.fn().mockReturnValue(undefined);
    const { ref } = mountWorkspace(getDocument);

    ref.current.stores.persistentUI.problemWorkspace.primaryDocumentKey = "doc-1";
    getDocument.mockReturnValue({ key: "doc-1" });
    ref.current.componentDidUpdate();
    // The document going away again must not revive a timer that was already cancelled.
    getDocument.mockReturnValue(undefined);
    act(() => { jest.advanceTimersByTime(30000); });

    expect(screen.queryByRole("status")).toBeNull();
    expect(logSpy).not.toHaveBeenCalled();
  });

  it("is cancelled when the workspace unmounts", () => {
    const { unmount } = mountWorkspace();

    unmount();
    act(() => { jest.advanceTimersByTime(30000); });

    expect(logSpy).not.toHaveBeenCalled();
  });
});

describe("DocumentWorkspaceComponent open failure report", () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  const reportedOpenPath = (component: any) => {
    component.setState = jest.fn();
    component.handleDocumentOpenTimeout();
    return logSpy.mock.calls[0][1].openPath;
  };

  it("names a saved document that never loaded", () => {
    const component: any = new WrappedComponent({ stores: buildTimeoutStores("doc-1") });
    expect(reportedOpenPath(component)).toBe("saved");
  });

  it("names the group open while it is still in flight", () => {
    const stores: any = {
      ...buildTimeoutStores(),
      db: { getOrCreateGroupDocument: jest.fn(() => new Promise(() => undefined)) },
      user: { id: "42", portal: "learn.concord.org", isStudent: true, currentGroupId: "g1" }
    };
    const component: any = new WrappedComponent({ stores });
    component.openGroupPrimaryDocument("g1");
    expect(reportedOpenPath(component)).toBe("group");
  });

  // app.tsx can mount the workspace before the student's group is known, and then nothing has started
  // the group open yet.
  it("names the wait for the student's group in a group-start unit", () => {
    const stores: any = {
      ...buildTimeoutStores(),
      db: { guaranteeOpenDefaultDocument: jest.fn(() => new Promise(() => undefined)) },
      appConfig: { startsInGroupDocument: true },
      sectionsLoadedPromise: Promise.resolve(),
      problem: { sections: [] },
      unit: {}
    };
    const component: any = new WrappedComponent({ stores });
    component.guaranteeInitialDocuments();
    expect(reportedOpenPath(component)).toBe("waiting-for-group");
  });

  // A group-start unit that falls back to the default document stalled there, not in the group open.
  it("names the default document after the group open falls back to it", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    const stores: any = {
      ...buildTimeoutStores(),
      db: {
        getOrCreateGroupDocument: jest.fn().mockRejectedValue(new Error("no group doc")),
        guaranteeOpenDefaultDocument: jest.fn(() => new Promise(() => undefined))
      },
      appConfig: { startsInGroupDocument: true },
      sectionsLoadedPromise: Promise.resolve(),
      problem: { sections: [] },
      user: { id: "42", portal: "learn.concord.org", isStudent: true, currentGroupId: "g1" }
    };
    const component: any = new WrappedComponent({ stores });
    component.openGroupPrimaryDocument("g1");
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(reportedOpenPath(component)).toBe("default");
    warnSpy.mockRestore();
  });
});
