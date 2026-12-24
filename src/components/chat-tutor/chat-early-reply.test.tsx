import React from "react";
import { render, screen } from "@testing-library/react";
import { Chat } from "./chat";
import { ChatTurn } from "./transport";
import { UseChatResult } from "./use-chat";

// While a turn is saving, its parent records a pending delivery and the status is generating.
const savingTurn = (turns: ChatTurn[]): UseChatResult => ({
  turns, status: "generating", error: null, pending: true, timedOut: false,
  sendMessage: jest.fn(async () => undefined), recover: jest.fn(async () => undefined), header: "Doc · 1.1",
  delivery: { id: "d1", messageId: "m1", state: "unknown", code: "FL_REQUEST_PENDING" },
});

const question: ChatTurn = { id: "m1", sender: "user", text: "Why?" };
const reply: ChatTurn = { id: "reply-m1", sender: "assistant", text: "Because." };

describe("Chat while a turn whose reply is already shown is saving", () => {
  it("shows the typing dots until the reply arrives", () => {
    render(<Chat chat={savingTurn([question])} />);
    expect(screen.getByTestId("chat-typing")).toBeInTheDocument();
    expect(screen.getByTestId("chat-live")).toHaveTextContent("");
  });

  it("hides the dots and announces the reply, with the composer still locked and no notice", () => {
    render(<Chat chat={savingTurn([question, reply])} />);
    expect(screen.queryByTestId("chat-typing")).not.toBeInTheDocument();
    expect(screen.getByTestId("chat-live")).toHaveTextContent("Ada said: Because.");
    expect(screen.getByTestId("chat-input")).toHaveAttribute("readonly");
    expect(screen.getByTestId("chat-send")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Check for reply" })).not.toBeInTheDocument();
  });

  // The saved reply and the parent's idle status reach the panel separately.
  it("keeps the announcement in place when the saving turn finishes", () => {
    const { rerender } = render(<Chat chat={savingTurn([question, reply])} />);
    rerender(<Chat chat={savingTurn([question, { ...reply, safetyLevel: "clear" }])} />);
    expect(screen.getByTestId("chat-live")).toHaveTextContent("Ada said: Because.");
    rerender(<Chat chat={{ ...savingTurn([question, reply]), status: "idle", pending: false, delivery: undefined }} />);
    expect(screen.getByTestId("chat-live")).toHaveTextContent("Ada said: Because.");
  });

  it("shows the dots for a new question asked after an earlier reply", () => {
    const earlier: ChatTurn[] =
      [{ id: "m0", sender: "user", text: "Hi" }, { id: "a0", sender: "assistant", text: "Hello." }];
    render(<Chat chat={savingTurn([...earlier, question])} />);
    expect(screen.getByTestId("chat-typing")).toBeInTheDocument();
  });
});
