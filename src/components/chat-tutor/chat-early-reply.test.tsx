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
const earlyReply: ChatTurn = { id: "reply-m1", sender: "assistant", text: "Because.", early: true };

describe("Chat while a turn with an early reply is saving", () => {
  it("shows the typing dots until the reply arrives", () => {
    render(<Chat chat={savingTurn([question])} />);
    expect(screen.getByTestId("chat-typing")).toBeInTheDocument();
    expect(screen.getByTestId("chat-live")).toHaveTextContent("");
  });

  it("hides the dots and announces the early reply, with the composer still locked and no notice", () => {
    render(<Chat chat={savingTurn([question, earlyReply])} />);
    expect(screen.queryByTestId("chat-typing")).not.toBeInTheDocument();
    expect(screen.getByTestId("chat-live")).toHaveTextContent("Ada said: Because.");
    expect(screen.getByTestId("chat-input")).toHaveAttribute("readonly");
    expect(screen.getByTestId("chat-send")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Check for reply" })).not.toBeInTheDocument();
  });

  it("keeps the dots while an earlier reply that was not early is the newest turn", () => {
    const saved: ChatTurn = { id: "a0", sender: "assistant", text: "Earlier." };
    render(<Chat chat={savingTurn([saved])} />);
    expect(screen.getByTestId("chat-typing")).toBeInTheDocument();
  });
});
