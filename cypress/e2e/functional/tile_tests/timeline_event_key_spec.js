/**
 * The Timeline tile's event marks and Event Key, against the fixture in QA investigation 4.
 *
 * These cover what jsdom cannot: jsdom applies no stylesheets and computes no layout, so it cannot
 * tell a rectangle colored from its icon from one colored from the pale button color, nor a
 * narrow event that degenerates to a line from one that renders as a bordered blob.
 *
 * The fixture holds ten events over one day across seven types: the five labels that have colors,
 * Unknown, and Landslide, which is not a label. Events 2 and 5 are minutes long, narrower than the
 * rectangle's 2px of border, which is what makes them the degenerate case.
 *
 * The tile sits in the curriculum Problem panel, which is read-only, so these exercise a reader's
 * filtering. That a reader's choices stay in their own pane is checked in Jest, where one model
 * can be rendered in two panes at once; what these cover is that the marks come and go on screen.
 *
 * The editable path -- a toggle that writes `hiddenEventTypes` and survives a reload -- has no
 * browser coverage, only Jest. Adding it needs a workspace document holding a Timeline tile with
 * several event types, which the QA unit does not have.
 */
const keyCheckbox = label =>
  cy.get(".timeline-key").contains("label", label).find("input[type=checkbox]");

function beforeTest() {
  const queryParams = `${Cypress.config("qaUnitStudent8Investigation4")}`;
  cy.visit(queryParams);
  cy.waitForLoad();
  cy.get(".timeline-tile", { timeout: 30000 }).should("exist");
  // The Key renders once the shared models resolve. Waiting for it here keeps the no-scrolling
  // check below from measuring a tile that has not finished growing.
  cy.get(".timeline-key .event-type-entry", { timeout: 30000 }).should("have.length", 7);
}

context("Timeline event marks and Event Key", () => {
  it("draws every event, and lists each type in the Event Key", () => {
    beforeTest();

    cy.log("ten events, numbered from one");
    cy.get(".event-label-button").should("have.length", 10);
    cy.get(".event-label-button").first().should("have.text", "1");
    cy.get(".event-label-button").last().should("have.text", "10");

    cy.log("each label draws in its own color, and Unknown and Landslide in the default gray");
    ["blue", "orange", "red", "yellow", "magenta", "default"].forEach(word => {
      cy.get(`.event-overlay.${word}-event`).should("exist");
    });
    cy.get(".event-overlay.default-event").should("have.length", 2);

    cy.log("the key lists every type, gray ones included, so each can be switched off");
    cy.get(".timeline-key .event-type-entry").should("have.length", 7);
    cy.get(".timeline-key").should("contain.text", "Unknown").and("contain.text", "Landslide");
  });

  it("colors a rectangle from its icon color, not the pale button color", () => {
    beforeTest();

    // The blue entry's `select`. The button beside it stays on `base`, so a rule that colored
    // both from the same value would fail one of these.
    cy.get(".event-overlay.blue-event").first()
      .should("have.css", "border-top-color", "rgb(66, 166, 255)")
      .and("have.css", "background-color", "rgba(66, 166, 255, 0.4)");
    cy.get(".event-label-button.blue-event").first()
      .should("have.css", "background-color", "rgb(170, 215, 255)");
  });

  it("draws an event too narrow to fill as a single line in the icon color", () => {
    beforeTest();

    // Event 2 spans three minutes of a one-day view. The telling measure is the content box: a
    // degenerate event has none at all, so what shows is border only, in the icon color. A
    // rectangle that lost its border, or stopped being border-box, would fail this.
    cy.get(".event-overlay.orange-event").first().then($el => {
      const el = $el[0];
      expect(el.getBoundingClientRect().width, "outer width").to.be.closeTo(2, 0.5);
      expect(el.clientWidth, "interior width").to.equal(0);
    });

    cy.log("a wide event keeps an interior for its translucent fill");
    cy.get(".event-overlay.blue-event").first().then($el => {
      expect($el[0].clientWidth, "interior width").to.be.greaterThan(10);
    });
  });

  it("switches a type's marks off and on from the Event Key", () => {
    beforeTest();

    cy.get(".event-overlay.blue-event").should("have.length", 2);
    cy.get(".full-timeline-event.blue-event").should("have.length", 2);

    cy.log("unchecking Earthquake removes its marks from the graph and the Full Timeline");
    keyCheckbox("Earthquake").uncheck();
    cy.get(".event-overlay.blue-event").should("not.exist");
    cy.get(".full-timeline-event.blue-event").should("not.exist");
    cy.get(".event-overlay.orange-event").should("exist");

    cy.log("checking it again brings them back");
    keyCheckbox("Earthquake").check();
    cy.get(".event-overlay.blue-event").should("have.length", 2);
    cy.get(".full-timeline-event.blue-event").should("have.length", 2);
  });

  it("keeps each event's number when a type is switched off", () => {
    beforeTest();

    // Event 1 is an Earthquake. With Earthquakes hidden the first button is event 2, and it must
    // still read 2.
    keyCheckbox("Earthquake").uncheck();
    cy.get(".event-overlay.red-event").should("exist");
    cy.get(".event-label-button").first().should("have.text", "2");
    cy.get(".event-label-button").should("have.length", 8);
  });

  it("steps Prev and Next over switched-off events", () => {
    beforeTest();

    cy.log("Next from nothing selected reaches event 1, then event 2, while everything is shown");
    cy.get(".event-label").should("have.text", "10 events");
    cy.get(".next-button").click();
    cy.get(".event-label").should("have.text", "Event 1 of 10");
    cy.get(".next-button").click();
    cy.get(".event-label").should("have.text", "Event 2 of 10");

    cy.log("with Noise off, Next from event 1 skips event 2 and lands on 3");
    cy.get(".prev-button").click();
    keyCheckbox("Noise").uncheck();
    cy.get(".event-label").should("have.text", "Event 1 of 10");
    cy.get(".next-button").click();
    cy.get(".event-label").should("have.text", "Event 3 of 10");
  });

  // A read-only tile can't size its own row, so the fixture gives it room for the Key's two rows.
  it("fits the tile without scrolling at the height the fixture gives it", () => {
    beforeTest();

    cy.get(".timeline-tile").then($el => {
      const el = $el[0];
      expect(el.scrollHeight, "vertical overflow").to.be.at.most(el.clientHeight + 1);
      expect(el.scrollWidth, "horizontal overflow").to.be.at.most(el.clientWidth + 1);
    });
  });
});
