import React from "react";
import { render, screen } from "@testing-library/react";
import { Chat } from "./chat";
import { ChatTurn } from "./transport";
import { TutorReplyText } from "./tutor-reply-text";
import { UseChatResult } from "./use-chat";

const renderReply = (text: string) => render(<div data-testid="reply"><TutorReplyText text={text} /></div>);

describe("TutorReplyText", () => {
  it("renders bold and lists instead of showing their markers", () => {
    renderReply("Look at **Sensor 1** first.\n\n- pick an input\n- connect it");
    expect(screen.getByText("Sensor 1").tagName).toBe("STRONG");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByTestId("reply")).not.toHaveTextContent("**");
  });

  it.each([
    ["underscores inside words", "Read sensor_1_value and snake_case_name."],
    ["asterisks between spaces", "So 3 * 4 = 12 and 5 * 6 = 30."],
    ["an underscore in a URL", "See https://example.com/a_b/c_d."],
    ["an underscore and an asterisk in inline code", "Try `x_y = 3 * 4` now."],
  ])("shows %s as written, without emphasis", (_case, reply) => {
    renderReply(reply);
    const shown = screen.getByTestId("reply");
    expect(shown.querySelector("em, strong")).toBeNull();
    expect(shown.textContent).toBe(reply.replace(/`/g, ""));
  });

  it("keeps emphasis at word edges", () => {
    renderReply("A **bold** word, an *italic* one, and an _underscored_ one.");
    const reply = screen.getByTestId("reply");
    expect(Array.from(reply.querySelectorAll("strong, em")).map(e => e.textContent))
      .toEqual(["bold", "italic", "underscored"]);
  });

  it("adds no backslash inside a code block that follows one closed at the end of a code line", () => {
    renderReply("```\nlet s = 1;```\n```\nsensor_1 = 3 * 4\n```");
    const blocks = Array.from(screen.getByTestId("reply").querySelectorAll("code")).map(code => code.textContent);
    expect(blocks).toEqual(["let s = 1;", "sensor_1 = 3 * 4\n"]);
  });

  it("adds no backslash inside fenced code", () => {
    renderReply("```\nsensor_1 = 3 * 4\n```\n\nThen sensor_2.");
    const reply = screen.getByTestId("reply");
    expect(reply.querySelector("code")!.textContent).toBe("sensor_1 = 3 * 4\n");
    expect(reply).toHaveTextContent("Then sensor_2.");
    expect(reply.querySelector("em")).toBeNull();
  });

  it("shows raw HTML as text rather than parsing it", () => {
    renderReply("Try <b onclick=\"x()\">this</b> block.");
    const reply = screen.getByTestId("reply");
    expect(reply.querySelector("b")).toBeNull();
    expect(reply).toHaveTextContent("<b onclick=\"x()\">this</b>");
  });

  it("keeps a link's text without making it a link", () => {
    renderReply("See [the guide](https://example.com/guide) or https://example.com/raw.");
    const reply = screen.getByTestId("reply");
    expect(reply.querySelector("a")).toBeNull();
    expect(reply).toHaveTextContent("See the guide or https://example.com/raw.");
  });

  it("shows an image's alt text instead of the image", () => {
    renderReply("Compare ![the temperature graph](https://example.com/x.png) with yours");
    const reply = screen.getByTestId("reply");
    expect(reply.querySelector("img")).toBeNull();
    expect(reply).toHaveTextContent("Compare the temperature graph with yours");
  });

  it("shows a task item's box as text, not a form control, and says its state in words", () => {
    renderReply("- [x] pick an input\n- [ ] connect it");
    expect(screen.queryByRole("checkbox")).toBeNull();
    const items = screen.getAllByRole("listitem");
    expect(items.map(item => item.querySelector("[aria-hidden]")!.textContent)).toEqual(["[x]", "[ ]"]);
    expect(items.map(item => item.querySelector(".visually-hidden")!.textContent)).toEqual(["Done:", "Not done:"]);
    expect(items.map(item => item.textContent)).toEqual(["[x]Done: pick an input", "[ ]Not done: connect it"]);
  });

  it("keeps each footnote's text on its own line, without ids or a page landmark", () => {
    renderReply("See a[^1] and b[^2].\n\n[^1]: one\n[^2]: two");
    const reply = screen.getByTestId("reply");
    expect(reply.querySelector("[id]")).toBeNull();
    expect(screen.queryByRole("contentinfo")).toBeNull();
    const paragraphs = Array.from(reply.querySelectorAll("p")).map(p => p.textContent);
    expect(paragraphs.slice(-2)).toEqual(["1: one", "2: two"]);
  });

  it("shows a GitHub alert as a quote headed by its name", () => {
    renderReply("> [!TIP]\n> try the sensor first");
    const quote = screen.getByTestId("reply").querySelector("blockquote");
    expect(quote!.querySelector("strong")).toHaveTextContent("Tip");
    expect(quote).toHaveTextContent(/^Tip\s*try the sensor first$/);
  });

  it.each([
    ["a closing fence indented under its opener", "```\ncode\n  ```\n\n> [!TIP]\n> try the sensor"],
    ["a closing fence at the end of a code line", "```\nlet s = 1;```\n\n> [!TIP]\n> try the sensor"],
  ])("renders an alert after %s", (_case, reply) => {
    renderReply(reply);
    expect(screen.getByTestId("reply").querySelector(".reply-fallback")).toBeNull();
    expect(screen.getByTestId("reply").querySelector("blockquote")).toHaveTextContent(/^Tip\s*try the sensor$/);
  });

  it("shows a wide table inside an area the keyboard can scroll", () => {
    renderReply("| reading | value |\n|--|--|\n| light | 42 |");
    const region = screen.getByRole("group", { name: "Table" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region.querySelector("table")).toHaveTextContent("light");
  });

  it("drops the attributes a code fence's info string would add", () => {
    renderReply("```js id=\"main\" tabindex=\"0\" role=\"alert\" style=\"position:fixed\"\nlet x = 1;\n```");
    const code = screen.getByTestId("reply").querySelector("code");
    expect(code).toHaveTextContent("let x = 1;");
    expect(code!.attributes).toHaveLength(0);
  });

  it("shows a code fence that names dangerouslySetInnerHTML as text", () => {
    renderReply("```js dangerouslySetInnerHTML={{__html:'<b>x</b>'}}\nlet x = 1;\n```");
    expect(screen.getByTestId("reply").querySelector("b")).toBeNull();
    expect(screen.getByTestId("reply")).toHaveTextContent("let x = 1;");
  });

  const kEveryForm = [
    "# H1", "## H2", "### H3", "#### H4", "##### H5", "###### H6", "Setext\n===",
    "**b** *i* ~~d~~ ==m== `c` <span id=\"x\">raw</span>", "line one  \nline two",
    "&amp; &copy; &#169; &#x41;", "[link](https://e.com) <https://e.com> <a@b.com> ![alt](https://e.com/x.png)",
    "- [x] done\n- [ ] todo", "1. one\n2. two", "- outer\n  - inner\n    1. deep", "> quote\n> > nested",
    "> [!NOTE]\n> note", "```js id=\"y\" class=\"z\"\ncode\n```", "| a | b |\n|:--|--:|\n| 1 | 2 |", "---",
    "x[^n]\n\n[^n]: foot", "<script>alert(1)</script>",
  ].join("\n\n");
  const kAllowedTags = new Set(["P", "STRONG", "EM", "DEL", "MARK", "SUP", "CODE", "PRE", "BLOCKQUOTE",
    "UL", "OL", "LI", "BR", "HR", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SPAN"]);
  // The attributes the renderer adds itself: a cell's alignment class and a task box's two spans.
  const addedAttributes = (el: Element) => {
    if ((el.tagName === "TH" || el.tagName === "TD") && /^align-(left|right)$/.test(el.className)) return ["class"];
    if (el.tagName === "SPAN" && el.getAttribute("aria-hidden") === "true") return ["aria-hidden"];
    if (el.tagName === "SPAN" && el.className === "visually-hidden") return ["class"];
    return [];
  };

  it.each([false, true])("produces only text tags, with only the renderer's own attributes, from every "
    + "Markdown form (announce: %s)", (announce) => {
    render(<div data-testid="reply"><TutorReplyText text={kEveryForm} announce={announce} /></div>);
    const reply = screen.getByTestId("reply");
    const tableRegions = Array.from(reply.querySelectorAll("div.reply-table"));
    expect(tableRegions).toHaveLength(announce ? 0 : 1);
    tableRegions.forEach(region =>
      expect(region.getAttributeNames().sort()).toEqual(["aria-label", "class", "role", "tabindex"]));
    const elements = Array.from(reply.querySelectorAll("*")).filter(el => !tableRegions.includes(el));
    const tags = new Set(elements.map(el => el.tagName));
    ["SUP", "BR", "MARK", "DEL", "TABLE", "HR", "BLOCKQUOTE"].forEach(tag => expect(tags).toContain(tag));
    expect(elements.length).toBeGreaterThan(40);
    elements.forEach(el => {
      expect(kAllowedTags.has(el.tagName) ? el.tagName : `unexpected <${el.tagName}>`).toBe(el.tagName);
      const attributes = el.getAttributeNames().filter(name => !addedAttributes(el).includes(name));
      expect(`${el.tagName} ${attributes.join(" ")}`.trim()).toBe(el.tagName);
    });
    expect(reply.querySelectorAll("ul ul, ul ol").length).toBe(2);
  });

  it("keeps a numbered list's starting number, so a list split by a code block keeps counting", () => {
    renderReply("1. first\n\n```\ncode\n```\n\n2. second\n3. third");
    const lists = screen.getByTestId("reply").querySelectorAll("ol");
    expect(lists).toHaveLength(2);
    expect(lists[0].getAttribute("start")).toBeNull();
    expect(lists[1].getAttribute("start")).toBe("2");
  });

  it.each([
    ["a top-level fence", "```\n> [!NOTE]\n```"],
    ["an indented fence", " ```\n> [!NOTE]\n ```"],
    ["a fence in a list item", "1. Step\n\n   ```\n   > [!NOTE]\n   ```"],
  ])("leaves an alert marker inside %s as written", (_case, reply) => {
    renderReply(reply);
    expect(screen.getByTestId("reply").querySelector("code")!.textContent!.trim()).toBe("> [!NOTE]");
  });

  it("keeps a table column's alignment", () => {
    renderReply("| a | b |\n|:--|--:|\n| 1 | 2 |");
    const cells = screen.getByTestId("reply").querySelectorAll("td");
    expect(cells[0]).toHaveClass("align-left");
    expect(cells[1]).toHaveClass("align-right");
  });

  it("leaves no empty paragraph after a reference link's definition", () => {
    renderReply("[link][1]\n\n[1]: https://e.com");
    const paragraphs = screen.getByTestId("reply").querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);
    expect(paragraphs[0]).toHaveTextContent("link");
  });

  it.each([
    ["a long run of backticks", "`".repeat(3990)],
    ["an unclosed image with a long run of spaces", `![a](${" ".repeat(3900)}`],
    ["markup in a code fence's info string",
      `\`\`\`js t="<a>${"<a> x </a>".repeat(27)}${"<a>".repeat(27)}"\nlet x = 1;\n\`\`\``],
    ["markup in the info string of a fence that opens a bulleted list item",
      `- \`\`\`js t="<a>${"<a> x </a>".repeat(27)}${"<a>".repeat(27)}"\n  let x = 1;\n  \`\`\``],
    ["markup in the info string of a fence that opens a numbered list item",
      `1. \`\`\`js t="<a>${"<a> x </a>".repeat(27)}${"<a>".repeat(27)}"\n   let x = 1;\n   \`\`\``],
    ["markup in the info string of a fence behind a form feed",
      `\f\`\`\`js t="<a>${"<a> x </a>".repeat(27)}${"<a>".repeat(27)}"\nlet x = 1;\n\`\`\``],
    ["a very long reply", "word ".repeat(1000)],
    ["repeated empty links", "[](".repeat(2000)],
    ["repeated link openers", "[a](".repeat(1000)],
    ["repeated autolink openers", "<http://".repeat(400)],
    ["empty links split by spaces", ("[](".repeat(333) + " ").repeat(3)],
    ["an HTML comment, which the parser would delete", "Use x <!-- the secret --> then y"],
  ])("shows %s as plain text without parsing it", (_case, reply) => {
    renderReply(reply);
    expect(screen.getByTestId("reply").querySelector(".reply-fallback")!.textContent).toBe(reply);
  });

  it.each([
    ["Look at [Sensor 1]: it reads 42 now.", "Look at [Sensor 1]: it reads 42 now."],
    ["[Step 2]: connect the light sensor.", "[Step 2]: connect the light sensor."],
    ["---\nFirst connect the sensor.\n---\nThen run it.", "First connect the sensor."],
  ])("keeps all of %j", (reply, kept) => {
    renderReply(reply);
    expect(screen.getByTestId("reply").textContent!.replace(/\u2060/g, "")).toContain(kept);
  });

  it("shows a label followed by a colon in code exactly as written", () => {
    renderReply("Try `{ [key]: 42 }` here.\n\n```js\nconst lookup = { [key]: 42 };\n```");
    const code = [...screen.getByTestId("reply").querySelectorAll("code")].map(element => element.textContent);
    expect(code).toEqual(["{ [key]: 42 }", "const lookup = { [key]: 42 };\n"]);
  });

  it("still formats a reply with an ordinary number of brackets", () => {
    renderReply(`**Note**: ${"see [Sensor 1](x) ".repeat(30)}`);
    expect(screen.getByTestId("reply").querySelector(".reply-fallback")).toBeNull();
    expect(screen.getByText("Note").tagName).toBe("STRONG");
  });

  it("renders a heading as bold text, not a document heading", () => {
    renderReply("## Next step\n\nConnect the blocks.");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getByText("Next step").tagName).toBe("STRONG");
  });
});

describe("Chat reply formatting", () => {
  const chat = (turns: ChatTurn[]): UseChatResult => ({
    turns, status: "idle", error: null, pending: false, timedOut: false,
    sendMessage: jest.fn(async () => undefined), header: "Doc · 1.1",
  });

  it("puts no table scroll area or tab stop in the hidden announcement", () => {
    render(<Chat chat={chat([
      { id: "a1", sender: "assistant", text: "Readings:\n\n| sensor | value |\n|--|--|\n| light | 42 |" },
    ])} />);
    const live = screen.getByTestId("chat-live");
    expect(live.querySelector("table")).toHaveTextContent("light");
    expect(live.querySelector("[tabindex], [role]")).toBeNull();
    expect(screen.getAllByRole("group", { name: "Table" })).toHaveLength(1);
  });

  it("formats Ada's reply but leaves the student's own text as typed", () => {
    render(<Chat chat={chat([
      { id: "u1", sender: "user", text: "why is **this** bold?" },
      { id: "a1", sender: "assistant", text: "Because **Sensor 1** matters." },
    ])} />);
    expect(screen.getByTestId("chat-row-user")).toHaveTextContent("why is **this** bold?");
    expect(screen.getByTestId("chat-row-assistant").querySelector("strong")).toHaveTextContent("Sensor 1");
  });

  it("announces the reply without its formatting markers", () => {
    render(<Chat chat={chat([{ id: "a1", sender: "assistant", text: "Look at **Sensor 1** first." }])} />);
    expect(screen.getByTestId("chat-live")).toHaveTextContent(/^Ada said: Look at Sensor 1 first\.$/);
  });
});
