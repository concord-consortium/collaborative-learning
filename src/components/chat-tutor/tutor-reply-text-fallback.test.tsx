import React from "react";
import { render, screen } from "@testing-library/react";
import { TutorReplyText } from "./tutor-reply-text";

jest.mock("markdown-to-jsx", () => ({
  __esModule: true,
  default: () => { throw new Error("parser failure"); },
}));

describe("TutorReplyText when the parser throws", () => {
  beforeEach(() => jest.spyOn(console, "error").mockImplementation(() => undefined));
  afterEach(() => jest.restoreAllMocks());

  it("shows the reply as plain text instead of failing the page", () => {
    render(<div data-testid="reply"><TutorReplyText text="Look at **Sensor 1**." /></div>);
    expect(screen.getByTestId("reply")).toHaveTextContent("Look at **Sensor 1**.");
    // The fallback class keeps the reply's line breaks (white-space: pre-wrap in chat.scss).
    expect(screen.getByTestId("reply").querySelector(".reply-fallback")).toHaveTextContent("Look at");
  });
});
