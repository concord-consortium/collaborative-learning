import { act, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "mobx-react";
import React from "react";
import { ModalProvider } from "react-modal-hook";

import { EPanelId } from "../../components/app-header";
import { UnitModel } from "../../models/curriculum/unit";
import { createDocumentModel } from "../../models/document/document";
import { ProblemDocument } from "../../models/document/document-types";
import { specAppConfig } from "../../models/stores/spec-app-config";
import { specStores } from "../../models/stores/spec-stores";
import { UserModel } from "../../models/stores/user";
import { urlParams } from "../../utilities/url-params";
import { ClueAppHeaderComponent } from "./clue-app-header";

// Setting the primary document logs an event, which needs an initialized Logger.
jest.mock("../../models/document/log-document-event", () => ({
  logDocumentEvent: jest.fn()
}));

const kDocumentKey = "doc-1";

// "no key": no primary document. "not loaded": the key was restored but the document isn't in the
// store yet. "no content": the document is there but its content hasn't loaded.
type DocumentState = "loaded" | "no key" | "not loaded" | "no content";

interface IOptions {
  config?: boolean;
  urlParam?: boolean;
  userType?: "student" | "teacher";
  documentState?: DocumentState;
}

function renderHeader(options: IOptions = {}) {
  const { config = false, urlParam = false, userType = "student", documentState = "loaded" } = options;

  urlParams.chatTutor = urlParam;

  const user = UserModel.create({ id: "1", type: userType, name: "Test User" });
  user.setIsFirebaseConnected(true);
  // With the class switcher on, teachers get a separate header that never has the launcher. Turning
  // it off puts them in the same header as students, where only the isStudent check keeps it away.
  const appConfig = specAppConfig({ config: { chatTutorEnabled: config, showClassSwitcher: false } });
  // The drawer looks up the unit from the problem, so the problem has to belong to a real unit.
  const unit = UnitModel.create({
    code: "u1",
    title: "Test Unit",
    investigations: [
      { ordinal: 1, title: "Test Investigation", problems: [{ ordinal: 1, title: "Test Problem" }] }
    ]
  });
  const [investigation] = unit.investigations;
  const [problem] = investigation.problems;
  const stores = specStores({ appConfig, appMode: "test", user, unit, investigation, problem });

  const document = createDocumentModel({
    type: ProblemDocument,
    uid: "1",
    key: kDocumentKey,
    createdAt: 1,
    content: documentState === "no content" ? undefined : {}
  });
  if (documentState !== "not loaded") {
    stores.documents.add(document);
  }
  if (documentState !== "no key") {
    stores.persistentUI.problemWorkspace.setPrimaryDocument(document);
  }

  render(
    <ModalProvider>
      <Provider stores={stores}>
        <ClueAppHeaderComponent
          panels={[{ panelId: EPanelId.workspace, label: "Workspace", content: <div/> }]}
          current={EPanelId.workspace}
          onPanelChange={jest.fn()}
          showGroup={false}
        />
      </Provider>
    </ModalProvider>
  );
  return { stores };
}

const launcher = () => screen.queryByTestId("chat-tutor-launcher");
const sidebar = () => screen.queryByTestId("chat-tutor-sidebar");

describe("ClueAppHeaderComponent chat tutor launcher", () => {
  const originalUrlParams = { ...urlParams };

  beforeEach(() => {
    // Opening the drawer then uses DebugTransport, which has no backend.
    urlParams.chatDebug = true;
  });

  afterEach(() => {
    urlParams.chatTutor = originalUrlParams.chatTutor;
    urlParams.chatDebug = originalUrlParams.chatDebug;
  });

  describe("gating", () => {
    it.each`
      config   | urlParam | userType     | documentState   | shown
      ${true}  | ${false} | ${"student"} | ${"loaded"}     | ${true}
      ${false} | ${true}  | ${"student"} | ${"loaded"}     | ${true}
      ${true}  | ${true}  | ${"student"} | ${"loaded"}     | ${true}
      ${false} | ${false} | ${"student"} | ${"loaded"}     | ${false}
      ${true}  | ${false} | ${"teacher"} | ${"loaded"}     | ${false}
      ${false} | ${true}  | ${"teacher"} | ${"loaded"}     | ${false}
      ${true}  | ${false} | ${"student"} | ${"no key"}     | ${false}
      ${false} | ${true}  | ${"student"} | ${"no key"}     | ${false}
      ${true}  | ${false} | ${"student"} | ${"not loaded"} | ${false}
      ${false} | ${true}  | ${"student"} | ${"not loaded"} | ${false}
      ${true}  | ${false} | ${"student"} | ${"no content"} | ${false}
      ${false} | ${true}  | ${"student"} | ${"no content"} | ${false}
    `("config $config, URL param $urlParam, $userType, document $documentState: shown $shown",
      ({ shown, ...options }) => {
        renderHeader(options);
        // Guards against passing only because the header itself didn't render.
        expect(screen.getByRole("banner", { name: "CLUE Header" })).toBeInTheDocument();
        if (shown) {
          expect(launcher()).toBeVisible();
        } else {
          expect(launcher()).not.toBeInTheDocument();
        }
      });
  });

  describe("drawer", () => {
    const openDrawer = () => {
      const button = screen.getByTestId("chat-tutor-launcher");
      button.focus();
      fireEvent.click(button);
      expect(sidebar()).toContainElement(document.activeElement as HTMLElement);
    };

    it("keeps the launcher mounted but hidden while open", () => {
      renderHeader({ config: true });
      openDrawer();
      expect(launcher()).toBeInTheDocument();
      expect(launcher()).not.toBeVisible();
    });

    it.each([
      ["the close button", () => fireEvent.click(screen.getByTestId("chat-close"))],
      ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })]
    ])("restores focus to the launcher when closed with %s", (_name, close) => {
      renderHeader({ config: true });
      openDrawer();

      // Browsers ignore focus() on a hidden element but jsdom doesn't, so also check that the
      // launcher was already showing when it was focused.
      let hiddenWhenFocused: boolean | undefined;
      const handleFocusIn = (e: FocusEvent) => {
        if (e.target === launcher()) hiddenWhenFocused = launcher()?.hidden;
      };
      document.addEventListener("focusin", handleFocusIn);
      close();
      document.removeEventListener("focusin", handleFocusIn);

      expect(sidebar()).not.toBeInTheDocument();
      expect(launcher()).toBeVisible();
      expect(document.activeElement).toBe(launcher());
      expect(hiddenWhenFocused).toBe(false);
    });

    it("stays closed when a document loads again after its document went away", () => {
      const { stores } = renderHeader({ config: true });
      const { problemWorkspace } = stores.persistentUI;
      openDrawer();

      act(() => problemWorkspace.setPrimaryDocument(undefined));
      expect(sidebar()).not.toBeInTheDocument();
      expect(launcher()).not.toBeInTheDocument();

      act(() => problemWorkspace.setPrimaryDocument(stores.documents.getDocument(kDocumentKey)));
      expect(sidebar()).not.toBeInTheDocument();
      expect(launcher()).toBeVisible();
    });
  });
});
