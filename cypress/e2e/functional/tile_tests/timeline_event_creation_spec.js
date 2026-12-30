/**
 * Creating a student event on the Timeline, against an editable document holding one Timeline tile.
 *
 * These cover what jsdom cannot: jsdom computes no layout, so it cannot show that the 90-second
 * window is drawn across a quarter of a 6-minute view, that dragging a handle moves an edge under
 * the pointer, or that the saved event lands among the model's marks in the right color.
 *
 * The fixture spans one day with three model events (Earthquake, Noise, Earthquake), none near
 * noon, so an event made at the center of the full view overlaps none of them.
 * The new event is a Traffic, the only red one.
 *
 * The plot and the handles capture the pointer on pointerdown, so clicks and drags go through the
 * Chrome DevTools Protocol as real pointer input. Other browsers skip the suite.
 *
 * Nothing here needs the seismic services: the data range comes from the SharedSeismogram's own
 * start and end times, so the graph can stay blank.
 */
const documentUrl = "/editor/?appMode=qa&unit=./demo/units/qa/content.json" +
  "&noStorage=true&document=./demo/docs/timeline-event-creation.json";

// One pane only, so a selector can't be satisfied by a read-only copy of the tile. See the highlight
// references spec for why the copies make assertions ambiguous.
const kDocEditorSettings = JSON.stringify({
  showLocalReadOnly: false, showRemoteReadOnly: false, minimalAISummary: false
});

const tile = () => cy.get(".canvas-area .timeline-tile").first();
const plot = () => tile().find(".timeline-plot");
const addEventButton = () => cy.get(".tile-toolbar .toolbar-button.add-event").filter(":visible");

// cypress-real-events' realMouseMove sends its moves with no button held, and Chrome releases a
// pointer capture on the first such move, so the drag never reaches the handle. Send the whole
// press, move and release with the left button down.
function dragBy($el, dx) {
  // The app's iframe, from which CDP's tab-relative coordinates are measured.
  const win = $el[0].ownerDocument.defaultView;
  const frame = [...win.parent.document.querySelectorAll("iframe")].find(f => f.contentWindow === win);
  const frameRect = frame.getBoundingClientRect();
  const scale = frameRect.width / frame.offsetWidth;
  const rect = $el[0].getBoundingClientRect();
  const x = frameRect.x + (rect.x + rect.width / 2) * scale;
  const y = frameRect.y + (rect.y + rect.height / 2) * scale;
  const mouse = (type, atX, buttons) => Cypress.automation("remote:debugger:protocol", {
    command: "Input.dispatchMouseEvent",
    params: { type, x: atX, y, button: "left", buttons, clickCount: 1 }
  });
  return mouse("mousePressed", x, 1)
    .then(() => mouse("mouseMoved", x + dx * scale / 2, 1))
    .then(() => mouse("mouseMoved", x + dx * scale, 1))
    .then(() => mouse("mouseReleased", x + dx * scale, 0));
}

function armAndOpenAtCenter() {
  addEventButton().click();
  plot().should("have.class", "placing").realClick();
  // Not `be.visible`: the overlay passes the pointer through to the graph, so Cypress's hit test
  // finds the graph at the window's center and calls the window covered.
  tile().find(".pending-event-window").should($win => {
    expect($win[0].getBoundingClientRect().width).to.be.greaterThan(0);
  });
}

context("Timeline student event creation", { browser: { family: "chromium" } }, () => {
  beforeEach(() => {
    cy.visit(documentUrl, {
      onBeforeLoad(win) {
        win.localStorage.setItem("clue-doc-editor-settings", kDocEditorSettings);
      }
    });
    cy.get(".canvas-area .timeline-tile", { timeout: 30000 }).should("have.length", 1);
    tile().find(".event-label-button").should("have.length", 3);
    tile().find(".range-duration").should("have.text", "1 day");
    // Selecting the tile shows its toolbar. The station label is clear of the graph, where a click
    // would zoom.
    tile().find(".metadata-display").click();
    // TileToolbarButton disables with aria-disabled, never the disabled attribute.
    addEventButton().should("not.have.attr", "aria-disabled");
  });

  it("opens a 90-second window in a 6-minute view, widens it by drag, and saves it in order", () => {
    armAndOpenAtCenter();
    tile().find(".range-duration").should("have.text", "6 minutes");

    cy.log("the window covers a quarter of the plot: 90 of 360 seconds");
    plot().then($plot => {
      const plotWidth = $plot[0].getBoundingClientRect().width;
      tile().find(".pending-event-window").then($win => {
        expect($win[0].getBoundingClientRect().width).to.be.closeTo(plotWidth / 4, 2);
      });
    });

    cy.log("dragging the end handle right by a tenth of the plot widens the window by as much");
    plot().then($plot => {
      const dx = $plot[0].getBoundingClientRect().width * 0.1;
      tile().find(".pending-event-window").then($win => {
        const before = $win[0].getBoundingClientRect().width;
        cy.wrap(null).then(() => dragBy($win.find(".pending-event-handle.end"), dx));
        tile().find(".pending-event-window").should($after => {
          expect($after[0].getBoundingClientRect().width).to.be.closeTo(before + dx, 2);
        });
      });
    });

    cy.log("Save Event waits for a type");
    tile().find(".save-event-button").should("be.disabled");
    tile().find("[data-testid=pending-event-type-header]").click();
    tile().find("[data-testid=list-item-traffic]").click();
    tile().find(".save-event-button").should("be.enabled").click();
    tile().find(".pending-event-window").should("not.exist");

    cy.log("in the full view the new event is third of four, between Noise and Earthquake, in red");
    cy.get(".tile-toolbar .toolbar-button.view-all").filter(":visible").click();
    tile().find(".event-label-button").should("have.length", 4)
      .then($buttons => [...$buttons].map(b => b.textContent))
      .should("deep.equal", ["1", "2", "3", "4"]);
    tile().find(".event-label-button").eq(2).should("have.class", "red-event");
    tile().find(".event-overlay").eq(2).should("have.class", "red-event");
    tile().find(".event-overlay.red-event").should("have.length", 1);

    cy.log("a table made from the Timeline holds the student's event with the model's");
    cy.get(".tile-toolbar .toolbar-button.data-set-view").filter(":visible").first().click();
    cy.get(".canvas-area .table-tool").should("contain.text", "Traffic").and("contain.text", "student");
  });

  it("keeps a view of 6 minutes or less and opens a window a quarter as wide", () => {
    // Each Zoom In halves the view, so eight of them narrow one day to 5 minutes 37.5 seconds,
    // still centered on noon.
    for (let i = 0; i < 8; i++) {
      cy.get(".tile-toolbar .toolbar-button.zoom-in").filter(":visible").click();
    }
    tile().find(".range-duration").should("have.text", "5 minutes, 37.5 seconds");
    armAndOpenAtCenter();
    tile().find(".range-duration").should("have.text", "5 minutes, 37.5 seconds");
    plot().then($plot => {
      const plotWidth = $plot[0].getBoundingClientRect().width;
      tile().find(".pending-event-window").should($win => {
        expect($win[0].getBoundingClientRect().width).to.be.closeTo(plotWidth / 4, 2);
      });
    });
  });

  it("fans the labels of events on one spot, so each shows", () => {
    // Event 1 runs 02:00 to 03:30; a new event opened at its middle shares its center.
    addEventButton().click();
    plot().should("have.class", "placing").then($plot => {
      const { width, height } = $plot[0].getBoundingClientRect();
      cy.wrap($plot).realClick({ x: Math.round(width * 2.75 / 24), y: Math.round(height / 2) });
    });
    tile().find("[data-testid=pending-event-type-header]").click();
    tile().find("[data-testid=list-item-traffic]").click();
    tile().find(".save-event-button").click();
    cy.get(".tile-toolbar .toolbar-button.view-all").filter(":visible").click();
    tile().find(".range-duration").should("have.text", "1 day");
    tile().find(".event-label-button").should("have.length", 4).should($buttons => {
      const lefts = [...$buttons].map(b => b.getBoundingClientRect().left).sort((a, b) => a - b);
      // Fanned 5px apart, give or take the browser's rounding, so the two still overlap.
      expect(lefts[1] - lefts[0]).to.be.within(4.5, 20);
    });
  });

  it("ends the tile just under the Event Key, without scrolling", () => {
    tile().find(".timeline-key").then($key => {
      tile().should($tile => {
        const el = $tile[0];
        const inner = el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).borderBottomWidth);
        expect(inner - $key[0].getBoundingClientRect().bottom, "space below the Key").to.be.within(13, 17);
        expect(el.scrollHeight, "vertical overflow").to.be.at.most(el.clientHeight);
      });
    });
  });

  it("cancels with Escape, restoring the view from before the zoom", () => {
    armAndOpenAtCenter();
    tile().find(".range-duration").should("have.text", "6 minutes");

    // Escape counts only with focus in the tile or its toolbar; the type picker is where the
    // keyboard path from Add Event puts it.
    tile().find("[data-testid=pending-event-type-header]").focus();
    cy.realPress("Escape");
    tile().find(".pending-event-window").should("not.exist");
    tile().find(".range-duration").should("have.text", "1 day");
    tile().find(".event-label-button").should("have.length", 3);
  });

  it("cancels an unsaved event on View All, or on Next, back in zoom mode", () => {
    armAndOpenAtCenter();
    cy.get(".tile-toolbar .toolbar-button.view-all").filter(":visible").click();
    tile().find(".pending-event-window").should("not.exist");
    tile().find(".range-duration").should("have.text", "1 day");
    plot().should("have.class", "zoom-in");
    addEventButton().should("not.have.class", "selected");

    armAndOpenAtCenter();
    // Next goes from the view as drawn, so let the zoom to the new event finish.
    tile().find(".range-duration").should("have.text", "6 minutes");
    tile().find(".next-button").click();
    tile().find(".pending-event-window").should("not.exist");
    // Nothing was selected, so Next goes to the first event after the view around noon.
    tile().find(".event-row .event-label").should("have.text", "Event 3 of 3");
    plot().should("have.class", "zoom-in");
  });
});
