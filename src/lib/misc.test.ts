import { reportErrorToRollbar } from "./misc";

describe("reportErrorToRollbar", () => {
  afterEach(() => {
    delete (window as any).Rollbar;
  });

  it("files the error and its payload with Rollbar", () => {
    const error = jest.fn();
    (window as any).Rollbar = { error };
    const failure = new Error("document did not open");

    reportErrorToRollbar(failure, { waitedMs: 10000 });

    expect(error).toHaveBeenCalledWith(failure, { waitedMs: 10000 });
  });

  // The snippet is absent in the document editor, the authoring system and every test that does not
  // install it, and a failure report must never become a second failure.
  it("does nothing when Rollbar is not on the page", () => {
    expect(() => reportErrorToRollbar(new Error("no rollbar"))).not.toThrow();
  });

  it("does nothing when the snippet loaded without an error method", () => {
    (window as any).Rollbar = {};
    expect(() => reportErrorToRollbar(new Error("partial rollbar"))).not.toThrow();
  });
});
