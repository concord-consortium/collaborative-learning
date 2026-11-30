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
  // Nothing rejects or times out the promise the primary document is awaited on, so without this the
  // workspace stays blank with no record anywhere that it did.
  it("reports the failure once the wait is up", () => {
    const stores = buildTimeoutStores();
    const component: any = new WrappedComponent({ stores });
    component.setState = jest.fn();
    const logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);

    component.handleDocumentOpenTimeout();

    expect(component.setState).toHaveBeenCalledWith({ primaryDocumentOpenFailed: true });
    expect(logSpy).toHaveBeenCalledWith(
      LogEventName.PRIMARY_DOCUMENT_OPEN_FAILED, expect.objectContaining({ waitedMs: 10000 })
    );
    logSpy.mockRestore();
  });

  // The document arriving a moment before the timer fires is the common case on a slow connection,
  // and a student whose document is on screen must never be told it is missing.
  it("says nothing when the document arrived before the wait was up", () => {
    const stores = buildTimeoutStores("doc-1", { key: "doc-1" });
    const component: any = new WrappedComponent({ stores });
    component.setState = jest.fn();
    const logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);

    component.handleDocumentOpenTimeout();

    expect(component.setState).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("says nothing after the workspace has gone away", () => {
    const stores = buildTimeoutStores();
    const component: any = new WrappedComponent({ stores });
    component.setState = jest.fn();
    component.unmounted = true;
    const logSpy = jest.spyOn(Logger, "log").mockImplementation(() => undefined);

    component.handleDocumentOpenTimeout();

    expect(component.setState).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });
});

describe("DocumentWorkspaceComponent blank workspace", () => {
  const renderWorkspace = (primaryDocumentOpenFailed: boolean) => {
    const stores: any = {
      appMode: "test",
      appConfig: { toolbar: [] },
      documents: { getDocument: jest.fn().mockReturnValue(undefined) },
      persistentUI: { problemWorkspace: {} },
      groups: { virtualDocumentForGroup: jest.fn() }
    };
    const component: any = new WrappedComponent({ stores });
    component.state = { primaryDocumentOpenFailed };
    return component.render();
  };

  // Until the wait is up, a document still on its way must not be announced as missing.
  it("stays empty while the document may still arrive", () => {
    expect(JSON.stringify(renderWorkspace(false))).not.toContain("document-open-failure");
  });

  it("shows the message once the document is known not to have opened", () => {
    expect(JSON.stringify(renderWorkspace(true))).toContain("document-open-failure");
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
    component.state = { primaryDocumentOpenFailed: true };
    component.setState = jest.fn();

    component.componentDidUpdate();

    expect(component.setState).toHaveBeenCalledWith({ primaryDocumentOpenFailed: false });
  });

  // setState in componentDidUpdate re-enters it, so it has to be reached only when something changes.
  it("does not set state when no message is showing", () => {
    const stores: any = buildLateStores({ key: "doc-1" });
    const component: any = new WrappedComponent({ stores });
    component.state = { primaryDocumentOpenFailed: false };
    component.setState = jest.fn();

    component.componentDidUpdate();

    expect(component.setState).not.toHaveBeenCalled();
  });
});
