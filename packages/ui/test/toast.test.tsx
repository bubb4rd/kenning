import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUserError, ToastProvider, useToast } from "../src/index.ts";

afterEach(() => {
  cleanup();
});

function TriggerHarness({ onRetry, onSettings }: { onRetry: () => void; onSettings: () => void }) {
  const { pushError } = useToast();
  return (
    <button
      type="button"
      onClick={() =>
        pushError(new Error("TypeError: Load failed to https://api.anthropic.com/v1/messages"), {
          id: "net-err",
          action: "AI rephrase",
          providerName: "Claude Sonnet 5.5",
          actions: [
            { label: "Retry", onClick: onRetry },
            { label: "AI settings", onClick: onSettings },
          ],
        })
      }
    >
      Trigger failure
    </button>
  );
}

describe("parseUserError & ToastProvider", () => {
  it("normalizes offline, model, policy, and raw JSON errors into direct human copy with zero em dashes", () => {
    const offline = parseUserError("TypeError: Load failed", { providerName: "Claude Sonnet 5.5" });
    expect(offline.kind).toBe("offline");
    expect(offline.title).toBe("Could not reach Claude Sonnet 5.5");
    expect(offline.title).not.toContain("—");
    expect(offline.hint).not.toContain("—");

    const pbq = parseUserError('Provider "Ollama (Local)" has PBQ generation disabled.');
    expect(pbq.kind).toBe("policy");
    expect(pbq.tone).toBe("warning");
    expect(pbq.title).toBe("Local PBQ generation is off");

    const model = parseUserError('error: {"message":"model claude-sonnet-5-5-medium is not recognized"}');
    expect(model.kind).toBe("model");
    expect(model.title).toContain("claude-sonnet-5-5-medium");
    expect(model.rawDetails).toContain("not recognized");
  });

  it("renders a floating action toast with collapsible details, recovery buttons, and Escape dismiss", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const onSettings = vi.fn();

    render(
      <ToastProvider>
        <TriggerHarness onRetry={onRetry} onSettings={onSettings} />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Trigger failure" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Could not reach Claude Sonnet 5.5")).toBeTruthy();
    // Raw technical error stays hidden until Details is expanded
    expect(screen.queryByText(/api\.anthropic\.com/)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText(/api\.anthropic\.com/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();

    // Trigger again and dismiss with Escape
    await user.click(screen.getByRole("button", { name: "Trigger failure" }));
    expect(screen.getByRole("alert")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not swallow Escape when an aria-modal dialog is open", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <TriggerHarness onRetry={vi.fn()} onSettings={vi.fn()} />
        <div role="dialog" aria-modal="true">
          Modal content
        </div>
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "Trigger failure" }));
    expect(screen.getByRole("alert")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("alert")).toBeTruthy();
  });
});
