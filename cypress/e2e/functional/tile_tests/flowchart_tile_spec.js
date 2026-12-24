import ClueCanvas from '../../../support/elements/common/cCanvas';

const clueCanvas = new ClueCanvas;

const tile = () => cy.get(".primary-workspace .flowchart-tool-tile");
const toolbarButton = name => cy.get(`.flowchart-toolbar .toolbar-button.${name}`);
const shapes = () => tile().find(".react-flow__node");

function beforeTest() {
  cy.visit(`${Cypress.config("qaUnitStudent5")}`);
  cy.waitForLoad();
  clueCanvas.addTile("flowchart");
  tile().should("exist");
}

context("Flowchart tile", () => {
  it("starts in Select, and comes back to it after a shape or a wire is added", () => {
    beforeTest();
    toolbarButton("select").should("have.class", "selected");

    toolbarButton("rectangle").click();
    toolbarButton("select").should("have.class", "selected");
    shapes().should("have.length", 1);
    tile().find("[data-testid=flowchart-selection-box]").should("have.length", 1);

    toolbarButton("diamond").click();
    toolbarButton("wire-end-arrow").click();
    toolbarButton("select").should("not.have.class", "selected");
    shapes().eq(0).find(".flowchart-point[data-handleid=right]").click({ force: true });
    shapes().eq(1).find(".flowchart-point[data-handleid=left]").click({ force: true });
    tile().find(".react-flow__edge").should("have.length", 1);
    toolbarButton("select").should("have.class", "selected");
    toolbarButton("wire-end-arrow").should("not.have.class", "selected");
  });

  it("rings a shape under the pointer in the hover color, and shows the arrow over it", () => {
    beforeTest();
    toolbarButton("rectangle").click();
    // The new shape is selected, and a selected shape shows no hover; pressing empty canvas clears it.
    tile().find(".react-flow__pane").click(300, 150);
    tile().find("[data-testid=flowchart-selection-box]").should("not.exist");
    shapes().first().trigger("mouseover").trigger("mouseenter");
    tile().find("[data-testid=flowchart-hover-box]").should("have.attr", "stroke", "#bbdd00");
    shapes().first().should("have.css", "cursor", "default");
  });
});
