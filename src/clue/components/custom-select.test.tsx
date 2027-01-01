import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { CustomSelect, ICustomDropdownItem } from "./custom-select";

// useDropdown's open effect re-queries the list inside a requestAnimationFrame, so tests that
// open the list have to let that frame (jsdom polyfills it with a ~16ms setTimeout) run before
// asserting on focus.
async function flushOpenEffect() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 20));
  });
}

function makeItems(selectedText: string): ICustomDropdownItem[] {
  return ["January", "February", "March", "April"].map(text => ({
    text,
    selected: text === selectedText,
    onClick: jest.fn()
  }));
}

function openList() {
  fireEvent.click(screen.getByTestId("custom-select-header"));
}

describe("CustomSelect", () => {
  it("selects the clicked item and closes the list", async () => {
    render(<CustomSelect items={makeItems("March")} />);
    openList();
    await flushOpenEffect();

    const header = screen.getByTestId("custom-select-header");
    expect(header).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getAllByRole("option").find(o => o.textContent === "April")!);

    expect(header).toHaveAttribute("aria-expanded", "false");
    expect(header).toHaveTextContent("April");
  });
});

describe("CustomSelect accessibility", () => {

  // Bug A (part 1): useDropdown's own getItemProps stamps aria-selected onto whichever item has
  // the keyboard cursor, not onto the item the student actually chose, so a screen reader
  // announces every option it arrows past as "selected". CustomSelect now overrides aria-selected
  // after spreading the hook's itemProps so it reflects the real selection instead.
  it("marks only the chosen item with aria-selected, regardless of keyboard cursor", async () => {
    render(<CustomSelect items={makeItems("March")} />);
    openList();
    await flushOpenEffect();

    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(4);
    const marchOption = options.find(o => o.textContent === "March");
    expect(marchOption).toHaveAttribute("aria-selected", "true");
    options.filter(o => o !== marchOption).forEach(o => {
      expect(o).not.toHaveAttribute("aria-selected", "true");
    });

    // Moving the keyboard cursor with ArrowDown must not relabel some other item as "selected" -
    // that was the whole bug: the hook used to stamp aria-selected onto the cursor position.
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    const optionsAfterMove = screen.getAllByRole("option");
    const marchAfterMove = optionsAfterMove.find(o => o.textContent === "March");
    expect(marchAfterMove).toHaveAttribute("aria-selected", "true");
    optionsAfterMove.filter(o => o !== marchAfterMove).forEach(o => {
      expect(o).not.toHaveAttribute("aria-selected", "true");
    });
  });

  // Bug A (part 2): useDropdown's open effect looks in the DOM for `[aria-selected="true"]` to
  // decide where to focus when the list opens, falling back to item 0 if nothing matches. Before
  // this fix nothing ever carried that attribute at open time, so opening always focused the
  // first item (e.g. the WaveRunner month list silently landing on a month 12 back). Now that the
  // chosen item itself carries aria-selected="true", the hook's own effect finds and focuses it.
  it("focuses the chosen item when the list opens, not the first item", async () => {
    render(<CustomSelect items={makeItems("March")} />);
    openList();
    await flushOpenEffect();

    const options = screen.getAllByRole("option");
    const marchOption = options.find(o => o.textContent === "March");
    const januaryOption = options.find(o => o.textContent === "January");
    expect(document.activeElement).toBe(marchOption);
    expect(document.activeElement).not.toBe(januaryOption);
  });

  // A React Aria Popover around the list (the WaveRunner date picker) closes on Escape, and a
  // tile's focus trap, listening on document in the capture phase, deselects the tile.
  it("stops Escape from propagating past the list, without swallowing other keys", async () => {
    const onAncestorKeyDown = jest.fn();
    render(
      <div onKeyDown={onAncestorKeyDown}>
        <CustomSelect items={makeItems("March")} />
      </div>
    );
    openList();
    await flushOpenEffect();

    const listbox = screen.getByRole("listbox");
    fireEvent.keyDown(listbox, { key: "Escape" });
    expect(onAncestorKeyDown).not.toHaveBeenCalled();
    // The hook's own Escape behavior (closing the list) must still happen.
    expect(screen.getByTestId("custom-select-header")).not.toHaveClass("show-list");

    // The same with focus left on the header, where a mouse click puts it, and against a listener
    // that runs before React's.
    const onDocumentKeyDown = jest.fn();
    document.addEventListener("keydown", onDocumentKeyDown, true);
    openList();
    await flushOpenEffect();
    screen.getByTestId("custom-select-header").focus();
    fireEvent.keyDown(screen.getByTestId("custom-select-header"), { key: "Escape" });
    document.removeEventListener("keydown", onDocumentKeyDown, true);
    expect(onDocumentKeyDown).not.toHaveBeenCalled();
    expect(screen.getByTestId("custom-select-header")).not.toHaveClass("show-list");

    // Re-open and confirm a key CustomSelect does not special-case (ArrowDown) still reaches
    // ancestors normally - the wrapper must not swallow everything indiscriminately.
    openList();
    await flushOpenEffect();
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "ArrowDown" });
    expect(onAncestorKeyDown).toHaveBeenCalledTimes(1);
  });
});

describe("CustomSelect action items", () => {
  it("runs an action item's onClick without moving the selection to it", async () => {
    const onAction = jest.fn();
    render(
      <CustomSelect items={[
        { text: "Do it", isAction: true, onClick: onAction },
        { text: "March", selected: true },
        { text: "April" }
      ]} />
    );
    openList();
    await flushOpenEffect();

    fireEvent.click(screen.getByRole("option", { name: "Do it" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("option", { name: "March" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: "Do it" })).not.toHaveAttribute("aria-selected");

    openList();
    await flushOpenEffect();
    expect(document.activeElement).toBe(screen.getByRole("option", { name: "March" }));
  });

  it("never starts with an action item as the selection", () => {
    const { container } = render(
      <CustomSelect title="" titlePrefix="Name" items={[
        { text: "Do it", isAction: true },
        { text: "March" }
      ]} />
    );
    expect(container.querySelector("[data-test=custom-select-title]")).toHaveTextContent(/^March$/);
    expect(screen.getByRole("option", { name: "Do it", hidden: true })).not.toHaveAttribute("aria-selected");
  });

  it("still makes a chosen normal item the selection", async () => {
    const { container } = render(
      <CustomSelect title="" titlePrefix="Name" items={[{ text: "March" }, { text: "April" }]} />
    );
    openList();
    await flushOpenEffect();

    fireEvent.click(screen.getByRole("option", { name: "April" }));
    expect(screen.getByRole("option", { name: "April" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: "March" })).not.toHaveAttribute("aria-selected");
    expect(container.querySelector("[data-test=custom-select-title]")).toHaveTextContent(/^April$/);
  });
});

describe("CustomSelect allowNoSelection", () => {
  it("selects nothing until an item is marked selected, and focuses the first item on open", async () => {
    const { container, rerender } = render(<CustomSelect allowNoSelection items={makeItems("")} />);
    openList();
    await flushOpenEffect();

    const options = screen.getAllByRole("option");
    options.forEach(o => {
      expect(o).not.toHaveAttribute("aria-selected");
      expect(o).not.toHaveClass("selected");
    });
    expect(document.activeElement).toBe(options[0]);
    expect(container.querySelector(".header")).toHaveTextContent("");

    rerender(<CustomSelect allowNoSelection items={makeItems("March")} />);
    expect(screen.getByRole("option", { name: "March" })).toHaveAttribute("aria-selected", "true");
    expect(container.querySelector(".header")).toHaveTextContent(/^March$/);

    rerender(<CustomSelect allowNoSelection items={makeItems("")} />);
    expect(screen.getByRole("option", { name: "March" })).not.toHaveAttribute("aria-selected");
  });

  it("shows only what the caller marks, even after a click on an unmarked item", async () => {
    const items = makeItems("");
    const { container, rerender } = render(<CustomSelect allowNoSelection items={items} />);
    openList();
    await flushOpenEffect();
    fireEvent.click(screen.getByRole("option", { name: "March" }));
    rerender(<CustomSelect allowNoSelection items={items} />);
    expect(container.querySelector(".header")).toHaveTextContent("");
  });

  it("still falls back to the first item without the prop", () => {
    render(<CustomSelect items={makeItems("")} />);
    expect(screen.getByTestId("custom-select-header")).toHaveTextContent(/^January$/);
  });
});

describe("MultiSelect", () => {
  // The caller owns the selection, as a real one does: each click toggles its item.
  function MultiHarness({ initial = [] as string[], title }: { initial?: string[], title?: string }) {
    const [chosen, setChosen] = React.useState(initial);
    const items: ICustomDropdownItem[] = ["January", "February", "March"].map(text => ({
      text,
      selected: chosen.includes(text),
      onClick: () => setChosen(prev => prev.includes(text) ? prev.filter(t => t !== text) : [...prev, text])
    }));
    return <CustomSelect multiSelect items={items} title={title} />;
  }

  const header = () => screen.getByTestId("custom-select-header");
  const option = (name: string) => screen.getAllByRole("option").find(o => o.textContent === name)!;

  it("toggles an item on a click and leaves the list open", async () => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    expect(header()).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(option("February"));
    expect(option("February")).toHaveAttribute("aria-selected", "true");
    expect(header()).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(option("February"));
    expect(option("February")).not.toHaveAttribute("aria-selected");
    expect(header()).toHaveAttribute("aria-expanded", "true");
  });

  it("marks every selected item, and the list as multi-selectable", async () => {
    render(<MultiHarness initial={["January", "March"]} />);
    openList();
    await flushOpenEffect();

    expect(screen.getByRole("listbox")).toHaveAttribute("aria-multiselectable", "true");
    expect(option("January")).toHaveAttribute("aria-selected", "true");
    expect(option("February")).not.toHaveAttribute("aria-selected");
    expect(option("March")).toHaveAttribute("aria-selected", "true");
    expect(option("March")).toHaveClass("selected");
  });

  it("lists the selected items in the header, in item order, and in its tooltip", () => {
    render(<MultiHarness initial={["March", "January"]} />);
    expect(header()).toHaveTextContent("January, March");
    expect(header()).toHaveAttribute("title", "January, March");
  });

  it("shows nothing selected rather than defaulting to the first item", () => {
    render(<MultiHarness />);
    expect(header()).not.toHaveTextContent("January");
  });

  it("shows a title in place of the selected items", () => {
    render(<MultiHarness initial={["January"]} title="Choose months" />);
    expect(header()).toHaveTextContent("Choose months");
  });

  it.each([["Enter", "Enter"], ["Space", " "]])("toggles the focused item on %s and stays open", async (_name, key) => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    expect(option("February")).not.toHaveAttribute("aria-selected");
    option("February").focus();
    fireEvent.keyDown(option("February"), { key });

    expect(option("February")).toHaveAttribute("aria-selected", "true");
    expect(header()).toHaveAttribute("aria-expanded", "true");
  });

  it("closes on Escape", async () => {
    render(<MultiHarness />);
    openList();
    await flushOpenEffect();

    expect(header()).toHaveAttribute("aria-expanded", "true");
    option("January").focus();
    fireEvent.keyDown(option("January"), { key: "Escape" });

    expect(header()).toHaveAttribute("aria-expanded", "false");
  });
});
