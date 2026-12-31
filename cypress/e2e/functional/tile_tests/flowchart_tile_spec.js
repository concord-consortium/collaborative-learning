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

  it("zooms from the toolbar, and adds a shape in view after zooming in", () => {
    beforeTest();
    const viewport = () => tile().find(".react-flow__viewport");
    const clickTimes = (name, times) => {
      for (let i = 0; i < times; i++) toolbarButton(name).click();
    };
    toolbarButton("fit-all").should("have.attr", "aria-disabled", "true");

    clickTimes("zoom-in", 3);
    viewport().should("have.attr", "style").and("contain", "scale(1.3)");
    clickTimes("zoom-out", 3);
    viewport().should("have.attr", "style").and("contain", "scale(1)");

    clickTimes("zoom-in", 10);
    toolbarButton("zoom-in").should("have.attr", "aria-disabled", "true");
    viewport().should("have.attr", "style").and("contain", "scale(2)");

    // Zoomed in on the middle, the spot new shapes went to before is out of view.
    toolbarButton("rectangle").click();
    tile().find(".flowchart-canvas").then($canvas => {
      const canvas = $canvas[0].getBoundingClientRect();
      shapes().first().then($shape => {
        const shape = $shape[0].getBoundingClientRect();
        expect(shape.left).to.be.at.least(canvas.left);
        expect(shape.top).to.be.at.least(canvas.top);
        expect(shape.right).to.be.at.most(canvas.right);
        expect(shape.bottom).to.be.at.most(canvas.bottom);
      });
    });
    toolbarButton("fit-all").should("not.have.attr", "aria-disabled");
  });
});
