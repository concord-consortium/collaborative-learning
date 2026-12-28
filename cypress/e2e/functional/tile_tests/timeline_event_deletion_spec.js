/**
 * Deleting events on the Timeline, against the event creation fixture: one day, three model events
 * (Earthquake, Noise, Earthquake), none near noon. Covers what jsdom can't: the dialog over the real
 * page, focus coming back to the trashcan, and the document's Undo restoring a deleted event.
 */
const documentUrl = "/editor/?appMode=qa&unit=./demo/units/qa/content.json" +
  "&noStorage=true&document=./demo/docs/timeline-event-creation.json";

// One pane only, so a selector can't be satisfied by a read-only copy of the tile.
const kDocEditorSettings = JSON.stringify({
  showLocalReadOnly: false, showRemoteReadOnly: false, minimalAISummary: false
});

const tile = () => cy.get(".canvas-area .timeline-tile").first();
const plot = () => tile().find(".timeline-plot");
const toolbarButton = name => cy.get(`.tile-toolbar .toolbar-button.${name}`).filter(":visible");
const labels = () => tile().find(".event-label-button");

context("Timeline event deletion", { browser: { family: "chromium" } }, () => {
  beforeEach(() => {
    cy.visit(documentUrl, {
      onBeforeLoad(win) {
        win.localStorage.setItem("clue-doc-editor-settings", kDocEditorSettings);
      }
    });
    cy.get(".canvas-area .timeline-tile", { timeout: 30000 }).should("have.length", 1);
    labels().should("have.length", 3);
    // Selecting the tile shows its toolbar; the station label is clear of the graph.
    tile().find(".metadata-display").click();
  });

  it("cancels an event being created, with no dialog", () => {
    toolbarButton("add-event").click();
    plot().should("have.class", "placing").realClick();
    tile().find(".pending-event-window").should("exist");
    toolbarButton("delete").click();
    tile().find(".pending-event-window").should("not.exist");
    cy.get(".custom-modal").should("not.exist");
    labels().should("have.length", 3);
  });

  it("asks first, deletes on Delete Event, and comes back on Undo", () => {
    // Selecting an event brings it into view, leaving its label the only one shown.
    labels().eq(1).click();
    labels().should("have.length", 1).and("have.text", "2");
    toolbarButton("delete").click();
    cy.get(".custom-modal").should("contain.text", "You are about to delete an Event. Are you sure?");
    cy.get(".custom-modal button").contains("Cancel").click();
    labels().should("have.length", 1).and("have.text", "2");
    toolbarButton("delete").should("have.focus");

    toolbarButton("delete").click();
    cy.get(".custom-modal button").contains("Delete Event").click();
    // A delete leaves the view where it was, so the event's label simply goes, and leaves no event
    // selected.
    labels().should("not.exist");
    toolbarButton("delete").should("have.focus").and("have.attr", "aria-disabled", "true");
    tile().find(".event-delete-button").should("not.exist");

    // The canvas handles cmd-z (see canvas.tsx), which is Ctrl+Z off macOS; press it with focus inside
    // the tile. Undo comes before View All, which is itself an undoable change.
    tile().find(".metadata-display").click();
    cy.window().then(win => {
      cy.realPress([win.navigator.platform.startsWith("Mac") ? "Meta" : "Control", "z"]);
    });
    labels().should("have.length", 1).and("have.text", "2");
    toolbarButton("view-all").click();
    labels().should("have.length", 3);
  });

  it("marks an event with a delete button only once it is selected", () => {
    tile().find(".event-delete-button").should("not.exist");
    toolbarButton("delete").should("have.attr", "aria-disabled", "true");
    labels().eq(1).click();
    tile().find(".event-delete-button").should("be.visible").click();
    cy.get(".custom-modal button").contains("Delete Event").click();
    labels().should("not.exist");
    // The button went with its event, so focus moves to a control that stays.
    cy.focused().should("match", ".timeline-container .timeline-button");
  });
});
