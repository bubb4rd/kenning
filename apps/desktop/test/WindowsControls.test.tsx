import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import WindowsControls from "../src/WindowsControls.tsx";

const appWindow = vi.hoisted(() => ({
  minimize: vi.fn(),
  toggleMaximize: vi.fn(),
  close: vi.fn(),
  isMaximized: vi.fn(async () => false),
  onResized: vi.fn<(handler: () => Promise<void>) => Promise<() => void>>(),
}));

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => appWindow }));

it("forwards window actions and updates the restore button after a native resize", async () => {
  const user = userEvent.setup();
  const unlisten = vi.fn();
  appWindow.onResized.mockResolvedValue(unlisten);
  const { unmount } = render(<WindowsControls />);
  await user.click(screen.getByRole("button", { name: "Minimize" }));
  expect(appWindow.minimize).toHaveBeenCalledOnce();
  await user.click(screen.getByRole("button", { name: "Maximize" }));
  expect(appWindow.toggleMaximize).toHaveBeenCalledOnce();

  appWindow.isMaximized.mockResolvedValue(true);
  await act(async () => appWindow.onResized.mock.calls[0]![0]());
  await user.click(screen.getByRole("button", { name: "Restore" }));
  expect(appWindow.toggleMaximize).toHaveBeenCalledTimes(2);
  await user.click(screen.getByRole("button", { name: "Close window" }));
  expect(appWindow.close).toHaveBeenCalledOnce();
  unmount();
  await Promise.resolve();
  expect(unlisten).toHaveBeenCalledOnce();
});
