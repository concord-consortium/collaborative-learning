import { comparer, reaction, IReactionDisposer } from "mobx";
import { inject, observer } from "mobx-react";
import React from "react";
import { BaseComponent, IBaseProps } from "../../components/base";
import { DocumentComponent, WorkspaceSide } from "../../components/document/document";
import { GroupVirtualDocumentComponent } from "../../components/document/group-virtual-document";
import { DocumentModelType } from "../../models/document/document";
import { hasGroupOwner } from "../../models/document/document-axes";
import { DocumentContentModel, DocumentContentModelType } from "../../models/document/document-content";
import {
  DocumentDragKey, isAxesType, LearningLogDocument, OtherDocumentType, PersonalDocument, ProblemDocument
} from "../../models/document/document-types";
import { createDefaultSectionedContent } from "../../models/document/sectioned-content";
import { kImageTileType } from "../../models/tiles/image/image-content";
import { DEBUG_OPEN_FAILURE } from "../../lib/debug";
import { CanonicalSlotOwnerChangedError } from "../../lib/scoped-document-pointers";
import { Logger } from "../../lib/logger";
import { LogEventName } from "../../lib/logger-types";
import { reportErrorToRollbar } from "../../lib/misc";
import {
  removeLoadingMessage, showLoadingMessage, logLoadingAndDocumentMeasurements
} from "../../utilities/loading-utils";
import { translate } from "../../utilities/translation/translate";
import { ImageDragDrop } from "../utilities/image-drag-drop";

import "./document-workspace.scss";

// How many times File ▸ Group Doc re-resolves when the user's group moves under the click. Two covers a
// single switch, which is the realistic case; the bound is what stops a run of switches from spinning.
const kGroupDocumentOpenAttempts = 2;

// Set from the "Building workspace" waits in the loading logs: about 1 load in 7 takes longer than
// 3 s, and about 1 in 900 takes longer than 30 s and still finishes. A hung open never finishes, so
// the longer wait catches it just as surely while rarely telling a slow load it has failed. A
// document that arrives at any point replaces whichever message is up.
const kDocumentLoadingMessageMs = 3 * 1000;
const kDocumentOpenTimeoutMs = 30 * 1000;

interface IProps extends IBaseProps {
}

interface IState {
  primaryDocumentMessage?: "loading" | "failed";
}


@inject("stores")
@observer
export class DocumentWorkspaceComponent extends BaseComponent<IProps, IState> {
  private imageDragDrop: ImageDragDrop;
  private primaryDocument?: DocumentModelType;
  private primaryDocumentLoaded = false;
  private groupChangeDisposer?: IReactionDisposer;
  private unmounted = false;
  private loadingMessageTimeout?: number;
  private openTimeout?: number;
  // Which open is in flight, so a timeout can say which one stalled. A saved key is read off the
  // workspace instead, since nothing here opens it.
  private primaryOpenPath?: "waiting-for-group" | "group" | "default";

  constructor(props: IProps) {
    super(props);
    this.state = {};

    showLoadingMessage(`Building ${translate("workspace")}`);
    this.imageDragDrop = new ImageDragDrop({
      isAcceptableImageDrag: this.isAcceptableImageDrag
    });
  }

  public componentDidMount() {
    this.loadingMessageTimeout =
      window.setTimeout(this.handleDocumentLoadingMessageTimeout, kDocumentLoadingMessageMs);
    this.openTimeout = window.setTimeout(this.handleDocumentOpenTimeout, kDocumentOpenTimeoutMs);
    this.guaranteeInitialDocuments();

    // Keep the primary document in step with the user's group. Watching the primary's group id
    // alongside the user's current group id covers the persisted primary loading before or after
    // currentGroupId resolves, and a group switch mid-session; firing immediately covers the first
    // visit, when no primary is set yet. Skipping when currentGroupId is undefined is what keeps
    // teachers — who never have a group — on a group document they opened from Sort Work; for a
    // student it also leaves the primary alone while app.tsx has the group modal up, so rejoining
    // remounts onto a primary the reaction can then re-point. A primary that is not a group document
    // is left alone: the last-opened document is restored as usual.
    this.groupChangeDisposer = reaction(
      () => {
        const { persistentUI: { problemWorkspace }, user } = this.stores;
        const primary = this.getPrimaryDocument(problemWorkspace.primaryDocumentKey);
        return {
          hasPrimary: !!problemWorkspace.primaryDocumentKey,
          primaryDocGroupId: primary && hasGroupOwner(primary) ? primary.groupId : undefined,
          currentGroupId: user.currentGroupId,
        };
      },
      ({ hasPrimary, primaryDocGroupId, currentGroupId }) => {
        if (!currentGroupId) return;
        if (!hasPrimary) {
          // Nothing to show yet. When the unit starts students in their group's document, open it;
          // otherwise guaranteeInitialDocuments opens the default document.
          if (this.startsInGroupDocumentAsStudent) {
            this.openGroupPrimaryDocument(currentGroupId);
          }
          return;
        }
        if (!primaryDocGroupId || primaryDocGroupId === currentGroupId) return;
        // The primary is another group's document, so follow the student to their new group's — in
        // any unit. Someone looking at a group document when their group changes wants the document
        // for the group they are now in; that is not a question the unit's start setting answers.
        this.openGroupPrimaryDocument(currentGroupId);
      },
      { equals: comparer.shallow, fireImmediately: true }
    );
  }

  public componentWillUnmount() {
    this.unmounted = true;
    this.clearOpenTimeouts();
    this.groupChangeDisposer?.();
  }

  public componentDidUpdate(): void {
    // ----------------------- Logging Loading & Document Measurements -------------------------
    if (!this.primaryDocumentLoaded) {
      const { documents, teacherGuide, persistentUI } = this.stores;
      const { problemWorkspace } = persistentUI;
      const primaryDocument = this.getPrimaryDocument(problemWorkspace.primaryDocumentKey);
      if (primaryDocument) {
        this.primaryDocumentLoaded = true;
        this.clearOpenTimeouts();
        // Nothing else takes a message down, and it would otherwise sit on top of working content.
        if (this.state.primaryDocumentMessage) {
          this.setState({ primaryDocumentMessage: undefined });
        }
        const sections = this.stores.problem.sections;
        // Take into account that teachers have extra "curriculum documents" in the TeacherGuide tab
        let curriculumDocSections = [...sections]; //these are for the "Problem" tab
        if (teacherGuide) {
          curriculumDocSections = [...curriculumDocSections, ...teacherGuide.sections];
        }
        removeLoadingMessage(`Building ${translate("workspace")}`);
        logLoadingAndDocumentMeasurements(documents, curriculumDocSections, primaryDocument);
      }
    }
  }

  public render() {
    const { appMode, appConfig: { toolbar }, documents, persistentUI, groups } = this.stores;
    const { problemWorkspace } = persistentUI;
    const { comparisonDocumentKey, hidePrimaryForCompare, comparisonVisible } = problemWorkspace;
    const showPrimary = !hidePrimaryForCompare;
    const primaryDocument = this.getPrimaryDocument(problemWorkspace.primaryDocumentKey);
    const comparisonDocument = comparisonDocumentKey
                               && documents.getDocument(comparisonDocumentKey);

    const groupVirtualDocument = comparisonDocumentKey
      && groups.virtualDocumentForGroup(comparisonDocumentKey);

    // `localStorage.debug = "openFailure"` blanks the workspace and leaves the message up, which is
    // the only way to see it: the failure it stands for cannot be produced on demand, and the real
    // message takes itself down as soon as the document arrives.
    if (!primaryDocument || DEBUG_OPEN_FAILURE) {
      return this.renderDocument("single-workspace", "primary",
        this.renderPrimaryDocumentMessage(DEBUG_OPEN_FAILURE ? "failed" : this.state.primaryDocumentMessage));
    }

    const CompareDocument = groupVirtualDocument
      ? <GroupVirtualDocumentComponent
          key={comparisonDocumentKey}
          document={groupVirtualDocument}
        />
      : comparisonDocument
        ?
          <DocumentComponent
            document={comparisonDocument}
            workspace={problemWorkspace}
            onNewDocument={this.handleNewDocument}
            onOpenGroupDocument={this.handleOpenGroupDocument}
            onCopyDocument={this.handleCopyDocument}
            onDeleteDocument={this.handleDeleteDocument}
            toolbar={toolbar}
            side="comparison"
            readOnly={true}
          />
        : this.renderComparisonPlaceholder();

    const Primary =
      <DocumentComponent
        document={primaryDocument}
        workspace={problemWorkspace}
        onNewDocument={this.handleNewDocument}
        onOpenGroupDocument={this.handleOpenGroupDocument}
        onCopyDocument={this.handleCopyDocument}
        onDeleteDocument={this.handleDeleteDocument}
        onAdminDestroyDocument={appMode === "dev" ? this.handleAdminDestroyDocument : undefined}
        toolbar={toolbar}
        side="primary"
      />;

    // Show Primary and comparison docs:
    if (comparisonVisible && showPrimary) {
      return (
        <div onClick={this.handleClick}>
          { this.renderDocument("left-workspace", "primary", Primary) }
          { this.renderDocument("right-workspace", "comparison", CompareDocument) }
        </div>
      );
    }
    // Just display the "Compare" document.
    else if (hidePrimaryForCompare) {
      return this.renderDocument("single-workspace", "primary", CompareDocument);
    }
    // Just display the primary document:
    else {
      return this.renderDocument("single-workspace", "primary", Primary);
    }
  }

  private clearOpenTimeouts() {
    window.clearTimeout(this.loadingMessageTimeout);
    window.clearTimeout(this.openTimeout);
    this.loadingMessageTimeout = undefined;
    this.openTimeout = undefined;
  }

  private handleDocumentLoadingMessageTimeout = () => {
    this.loadingMessageTimeout = undefined;
    const { persistentUI: { problemWorkspace } } = this.stores;
    if (this.unmounted || this.getPrimaryDocument(problemWorkspace.primaryDocumentKey)) return;
    this.setState({ primaryDocumentMessage: "loading" });
  };

  // The promise the primary document is awaited on has no reject path and no timeout, so a listener
  // that never fires leaves this workspace blank indefinitely with nothing logged anywhere. The wait
  // is bounded here because this is the only place that knows the student is looking at the gap.
  private handleDocumentOpenTimeout = () => {
    this.openTimeout = undefined;
    const { persistentUI: { problemWorkspace }, user } = this.stores;
    if (this.unmounted || this.getPrimaryDocument(problemWorkspace.primaryDocumentKey)) return;

    this.setState({ primaryDocumentMessage: "failed" });
    // The log message already carries the student, their class, the problem and any disconnect
    // counts, so only what is particular to this failure is worth naming.
    const openPath = problemWorkspace.primaryDocumentKey ? "saved" : this.primaryOpenPath;
    const detail = {
      waitedMs: kDocumentOpenTimeoutMs, openPath, startsInGroupDocument: this.startsInGroupDocumentAsStudent
    };
    Logger.log(LogEventName.PRIMARY_DOCUMENT_OPEN_FAILED, detail);
    reportErrorToRollbar(new Error("The student's primary document did not open"),
      { ...detail, userId: `${user.id}@${user.portal}` });
  };

  private getDefaultDocumentContentSpec() {
    const { appConfig: { defaultDocumentType, defaultDocumentTemplate, defaultDocumentTemplateEnabled } }
      = this.stores;
    // "group" has no default-content spec; degrade to the problem document.
    const type = defaultDocumentType === "group" ? ProblemDocument : defaultDocumentType;
    // Apply the template unless it has been explicitly switched off (undefined/legacy → apply).
    const template = defaultDocumentTemplateEnabled !== false ? defaultDocumentTemplate : undefined;
    return { type, content: DocumentContentModel.create(template) };
  }

  private getDefaultSectionedDocumentContent(defaultType: string, defaultContent?: DocumentContentModelType) {
    const { appConfig: { autoSectionProblemDocuments }, problem } = this.stores;
    // A non-empty document template provides its own content (and its own sections via dividers), so use it
    // for the problem document instead of the empty auto-sectioned default. getDefaultDocumentContentSpec
    // already yields empty content when the template is absent or switched off, so this covers those cases.
    const hasTemplateContent = !!defaultContent && !defaultContent.isEmpty;
    if ((defaultType === ProblemDocument) && autoSectionProblemDocuments && !hasTemplateContent) {
      // for problem documents, default content is a section header row and a placeholder tile
      // for each section that is present in the corresponding problem content
      return createDefaultSectionedContent({ sections: problem.sections });
    }
    return defaultContent;
  }

  private get startsInGroupDocumentAsStudent() {
    return this.stores.appConfig.startsInGroupDocument && this.stores.user.isStudent;
  }

  // Guarantees (opening if needed) the unit's default document without making it the workspace primary.
  private async guaranteeDefaultDocument() {
    const { db, sectionsLoadedPromise } = this.stores;
    const { type, content } = this.getDefaultDocumentContentSpec();
    await sectionsLoadedPromise;
    const documentContent = this.getDefaultSectionedDocumentContent(type, content);
    return db.guaranteeOpenDefaultDocument(type, documentContent);
  }

  private async openDefaultPrimaryDocument() {
    this.primaryOpenPath = "default";
    const defaultDocument = await this.guaranteeDefaultDocument();
    if (defaultDocument) {
      this.stores.persistentUI.problemWorkspace.setPrimaryDocument(defaultDocument);
    }
  }

  // Opens the given group's document as the primary. Called from the group-change reaction, which fires
  // again if membership moves while the resolve is in flight, so a result for a group the student has
  // since left is simply dropped. The reaction calls this only once the student has a current group, so
  // the group context db.requireGroupContext needs is already in place.
  private async openGroupPrimaryDocument(groupId: string): Promise<void> {
    const { db, persistentUI: { problemWorkspace }, user } = this.stores;
    const stale = () => this.unmounted || user.currentGroupId !== groupId;
    this.primaryOpenPath = "group";
    try {
      const groupDocument = await db.getOrCreateGroupDocument();
      if (stale()) return;
      if (!groupDocument) {
        throw new Error("getOrCreateGroupDocument returned no document");
      }
      problemWorkspace.setPrimaryDocument(groupDocument);
    } catch (err) {
      if (stale()) return;
      console.warn("Could not open the group document as the default; using the default document", err);
      // Only fall back while the workspace is still empty rather than replacing whatever is shown.
      if (!problemWorkspace.primaryDocumentKey) {
        await this.openDefaultPrimaryDocument().catch((fallbackErr) => {
          console.error("Fallback to the default document also failed", fallbackErr);
        });
      }
    }
  }

  private async guaranteeInitialDocuments() {
    const { appConfig: { defaultLearningLogDocument, defaultLearningLogTitle, initialLearningLogTitle,
              groupDocumentsEnabled, classWideDocuments },
            db, persistentUI: { problemWorkspace },
            unit: { planningDocument }, user: { type: role } } = this.stores;
    if (!problemWorkspace.primaryDocumentKey) {
      if (this.startsInGroupDocumentAsStudent) {
        // The group-change reaction opens the group document as the primary, but only once the student's
        // group is known. app.tsx can mount the workspace before a joinGroup it started has finished, so
        // until the reaction starts the group open, a timeout should report the wait for the group.
        this.primaryOpenPath = "waiting-for-group";
        // The student's own default document is still guaranteed, without being shown — 4-up and
        // publishing depend on it.
        const defaultDocument = await this.guaranteeDefaultDocument();
        if (!defaultDocument) {
          console.warn("Student's own default document was not created; 4-up and publishing need it");
        }
      } else {
        await this.openDefaultPrimaryDocument();
      }
    } else if (groupDocumentsEnabled || classWideDocuments?.length) {
      // Group documents and class-wide documents are both not loaded automatically like other
      // documents, so if the primary document is one of those, make sure it is opened properly.
      try {
        const primaryDocMetadata = await db.findFirestoreMetadata(problemWorkspace.primaryDocumentKey);
        if (primaryDocMetadata && isAxesType(primaryDocMetadata.type)) {
          db.openDocumentFromFirestoreMetadata(primaryDocMetadata);
        }
      } catch (e) {
        console.warn("Failed to check if primary document is a group document", e);
      }
    }
    // Guarantee the user starts with one learning log
    defaultLearningLogDocument && await db.guaranteeLearningLog(initialLearningLogTitle || defaultLearningLogTitle);
    planningDocument?.isEnabledForRole(role) && planningDocument.default &&
      await db.guaranteePlanningDocument(planningDocument.sections);
  }

  private renderDocument(className: string, side: WorkspaceSide, child?: JSX.Element) {
    const roleClassName = side === "primary" ? "primary-workspace" : "reference-workspace";
    return (
      <div
        className={`${className} ${roleClassName}`}
        onDragOver={this.handleDragOverSide}
        onDrop={this.handleDropSide(side)}
        onClick={this.handleClick}
      >
        {child}
      </div>
    );
  }

  // The failure wording was settled with the product owner, so it is not to be reworded in passing. It
  // names the two ways back in, because the alternative is a student who assumes the blank workspace is
  // the lesson.
  private renderPrimaryDocumentMessage(message?: "loading" | "failed") {
    if (message === "loading") {
      return (
        <div className="document-open-message loading" role="status">
          <p>Loading this document…</p>
        </div>
      );
    }
    if (message === "failed") {
      return (
        <div className="document-open-message failed" role="alert">
          <p>Something went wrong loading this document. Please reload the page or use the link to open again.</p>
        </div>
      );
    }
  }

  private renderComparisonPlaceholder() {
    const { appConfig } = this.stores;
    const placeholderContent = Array.isArray(appConfig.comparisonPlaceholderContent)
                                ? appConfig.comparisonPlaceholderContent.map(str => <div key={str}>{str}</div>)
                                : appConfig.comparisonPlaceholderContent;
    return (
      <div
        className="comparison-placeholder"
        onDragOver={(this.handleDragOverSide)}
        onDrop={this.handleDropSide("comparison")}
        onClick={this.handleClick}
      >
        {placeholderContent}
      </div>
    );
  }

  private isAcceptableImageDrag = (e: React.DragEvent<HTMLDivElement>) => {
    // make sure we have a primary document to drop onto
    return !!this.getPrimaryDocument(this.stores.persistentUI.problemWorkspace.primaryDocumentKey);
  };

  private handleDragOverSide = (e: React.DragEvent<HTMLDivElement>) => {
    if (this.imageDragDrop.dragOver(e) || e.dataTransfer.types.find((type) => type === DocumentDragKey)) {
      e.preventDefault();
    }
  };

  private handleDropSide = (side: WorkspaceSide) => {
    return (e: React.DragEvent<HTMLDivElement>) => {
      const {persistentUI, documents} = this.stores;
      const documentKey = e.dataTransfer && e.dataTransfer.getData(DocumentDragKey);
      if (documentKey) {
        const {problemWorkspace} = persistentUI;
        const document = documents.getDocument(documentKey);
        if (document) {
          if ((side === "primary") && !document.isPublished) {
            problemWorkspace.setPrimaryDocument(document);
          }
          else {
            problemWorkspace.viewComparisonDocument(document);
          }
        }
      }
      else {
        // try to get the row it was dropped on
        let rowNode = e.target as HTMLElement | null;
        while (rowNode && (rowNode.className !== "tile-row")) {
          rowNode = rowNode.parentNode as HTMLElement | null;
        }
        const rowId = (rowNode && rowNode.dataset && rowNode.dataset.rowId) || undefined;
        this.handleImageDrop(e, rowId);
      }
    };
  };

  private handleImageDrop = (e: React.DragEvent<HTMLDivElement>, rowId?: string) => {
    const {persistentUI, ui } = this.stores;
    this.imageDragDrop.drop(e)
      .then((url) => {
        const primaryDocument = this.getPrimaryDocument(persistentUI.problemWorkspace.primaryDocumentKey);
        if (primaryDocument?.content) {
          // insert the tile after the row it was dropped on otherwise add to end of document
          const rowIndex = rowId ? primaryDocument.content?.getRowIndex(rowId) : undefined;
          const rowInsertIndex = (rowIndex !== undefined ? rowIndex + 1 : primaryDocument.content?.rowOrder.length);
          primaryDocument.content.userAddTile(kImageTileType, {
            url,
            title: primaryDocument.content.getUniqueTitleForType(kImageTileType),
            insertRowInfo: {
              rowInsertIndex
            }
          });
        }
      })
      .catch((err) => {
        ui.alert(err.toString());
      });
  };

  private handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    // placeholder
  };

  private handleNewDocument = (type: string) => {
    const { appConfig, documents, ui, user } = this.stores;
    const isLearningLog = type === LearningLogDocument;
    const docType = isLearningLog ? LearningLogDocument : PersonalDocument;
    const defaultDocTitle = isLearningLog
                            ? appConfig.defaultLearningLogTitle
                            : appConfig.defaultDocumentTitle;
    const docTypeString = appConfig.getDocumentLabel(docType, 1);
    const docTypeStringL = appConfig.getDocumentLabel(docType, 1, true);
    const nextTitle = documents.getNextOtherDocumentTitle(user, docType, defaultDocTitle);
    ui.prompt({
        className: `create-${type}`,
        title: `Create ${docTypeString}`,
        text: `Name your new ${docTypeStringL}:`,
        defaultValue: `${nextTitle}`,
      })
      .then((title: string) => {
        this.handleNewDocumentOpen(docType, title)
        .catch(error => ui.setError(error));
      });
  };

  private handleOpenGroupDocument = async () => {
    const { db, persistentUI: { problemWorkspace }, ui } = this.stores;
    for (let attempt = 1; attempt <= kGroupDocumentOpenAttempts; attempt++) {
      try {
        const groupDocument = await db.getOrCreateGroupDocument();

        if (groupDocument) {
          problemWorkspace.setPrimaryDocument(groupDocument);
        }
        return;
      } catch (error) {
        // The user changed groups between the click and the resolve, so the resolve was abandoned before
        // writing anything. Ask again for the group they are in now: they asked to see their group's
        // document, and unless the unit starts students in one, nothing else will open it for them.
        if (error instanceof CanonicalSlotOwnerChangedError) continue;
        // Reached from an onClick with nothing awaiting it, so without this the user sees the click do
        // nothing at all. The sibling document-open handlers report the same way.
        ui.setError(error);
        return;
      }
    }
    // Every attempt was overtaken by another group change. Rare enough to be worth a trace, and not
    // worth an error display: the click is stale rather than broken, and the user can click again.
    console.warn("Gave up opening the group document: the user's group kept changing");
  };

  private defaultOtherDocumentContent = (type: OtherDocumentType) => {
    const { appConfig: { defaultDocumentTemplate, defaultDocumentTemplateEnabled } } = this.stores;
    const templateEnabled = defaultDocumentTemplateEnabled !== false;
    const template = (type === PersonalDocument && templateEnabled) ? defaultDocumentTemplate : undefined;
    return DocumentContentModel.create(template);
  };

  private handleNewDocumentOpen = async (type: OtherDocumentType, title: string) => {
    const { db, persistentUI: { problemWorkspace } } = this.stores;
    const content = this.defaultOtherDocumentContent(type);
    const newDocument = await db.createOtherDocument(type, {title, content});
    if (newDocument) {
      problemWorkspace.setPrimaryDocument(newDocument);
    }
  };

  private handleCopyDocument = (document: DocumentModelType) => {
    const { appConfig, ui } = this.stores;
    const docTypeString = document.getLabel(appConfig, 1);
    const docTypeStringL = document.getLabel(appConfig, 1, true);
    const originTitle = document?.properties?.get("originTitle");
    const baseTitle = appConfig.copyPreferOriginTitle && originTitle
                        ? originTitle
                        : document.title || this.stores.problem.title;
    ui.prompt(`Give your ${docTypeStringL} copy a new name:`,
              `Copy of ${baseTitle}`, `Copy ${docTypeString}`)
      .then((title: string) => {
        this.handleCopyDocumentOpen(document, title)
        .catch(error => ui.setError(error));
      });
  };

  private handleCopyDocumentOpen = async (document: DocumentModelType, title: string) => {
    const { db, persistentUI: { problemWorkspace } } = this.stores;
    const copyDocument = await db.copyOtherDocument(document, { title, asTemplate: true });
    if (copyDocument) {
      problemWorkspace.setPrimaryDocument(copyDocument);
    }
  };

  private handleDeleteDocument = (document: DocumentModelType) => {
    const { appConfig } = this.stores;
    const docTypeString = document.getLabel(appConfig, 1);
    const docTypeStringL = document.getLabel(appConfig, 1, true);
    this.stores.ui.confirm(`Delete this ${docTypeStringL}? ${document.title}`, `Delete ${docTypeString}`)
    .then((confirmDelete: boolean) => {
      if (confirmDelete) {
        document.setProperty("isDeleted", "true");
        // Replace the now-tombstoned primary with the default doc.
        this.openDefaultPrimaryDocument();
      }
    });
  };

  private handleAdminDestroyDocument = (document: DocumentModelType) => {
    const { appConfig, db, ui } = this.stores;
    const docTypeString = document.getLabel(appConfig, 1);
    const docTypeStringL = document.getLabel(appConfig, 1, true);
    const documentString = `${document.type} ${docTypeStringL} (${document.title || ""})`;
    ui.confirm(`Destroy this ${documentString} from the database and reload the page?`,
                `Destroy ${docTypeString}`)
    .then((confirmDelete: boolean) => {
      if (confirmDelete) {
        db.destroyFirebaseDocument(document);
        window.location.reload();
      }
    });
  };

  private getPrimaryDocument(documentKey?: string) {
    if (documentKey) {
      return this.stores.documents.getDocument(documentKey);
    }
  }
}
