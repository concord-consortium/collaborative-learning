import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Chat } from "./chat";
import { UseChatResult } from "./use-chat";

// Counts renders of each reply: the error boundary is the root of every TutorReplyText render.
const mockReplyRenders = jest.fn();
jest.mock("react-error-boundary", () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => { mockReplyRenders(); return children; },
}));

describe("TutorReplyText in the chat", () => {
  it("does not render the replies again while the student types", () => {
    const chat: UseChatResult = {
      turns: [{ id: "a1", sender: "assistant", text: "Look at **Sensor 1**." }],
      status: "idle", error: null, pending: false, timedOut: false,
      sendMessage: jest.fn(async () => undefined), header: "Doc · 1.1",
    };
    render(<Chat chat={chat} />);
    const rendersBeforeTyping = mockReplyRenders.mock.calls.length;
    expect(rendersBeforeTyping).toBeGreaterThan(0);
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "w" } });
    fireEvent.change(screen.getByTestId("chat-input"), { target: { value: "wh" } });
    expect(screen.getByTestId("chat-input")).toHaveValue("wh");
    expect(mockReplyRenders).toHaveBeenCalledTimes(rendersBeforeTyping);
  });
});
