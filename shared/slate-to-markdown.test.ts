import { slateToMarkdown } from "./slate-to-markdown";

const slate = (children: any[]) => JSON.stringify({ object: "value", document: { children } });
const chip = { type: "m2s-variable", reference: "v1", children: [{ text: "" }] };

describe("slateToMarkdown variable chips", () => {
  it("drops a chip when no renderer is given", () => {
    expect(slateToMarkdown(slate([{ type: "paragraph", children: [{ text: "a " }, chip, { text: " b" }] }])))
      .toBe("a  b");
  });

  it("renders a chip with the given renderer, inside lists too", () => {
    const item = { type: "list-item", children: [{ text: "x " }, chip] };
    const value = slate([{ type: "bulleted-list", children: [item] }]);
    expect(slateToMarkdown(value, { variableChip: id => `<${id}>` })).toBe("- x <v1>");
  });

  it("renders a chip from an older document, which keeps its id in data", () => {
    const oldChip = { object: "inline", type: "m2s-variable", data: { reference: "v1" }, nodes: [] };
    const value = slate([{ type: "paragraph", children: [oldChip] }]);
    expect(slateToMarkdown(value, { variableChip: id => `<${id}>` })).toBe("<v1>");
  });
});
