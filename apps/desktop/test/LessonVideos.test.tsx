// @vitest-environment-options {"url":"https://kenning.test/"}
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRepository } from "@kenning/storage";
import { ObjectiveResources, type VideoResource } from "@kenning/core";
import { LessonVideos, VideoSettings, getVideoMode, videoUrl } from "../src/LessonVideos.tsx";

const clip: VideoResource = {
  id: "one",
  provider: "youtube",
  type: "video",
  videoId: "abc-def_123",
  title: "RAID",
  instructor: "Teacher",
  startSeconds: 31,
  endSeconds: 52,
};
const secondClip: VideoResource = {
  id: "two",
  provider: "youtube",
  type: "video",
  videoId: "xyz-987_654",
  title: "Storage Arrays",
  instructor: "Teacher",
};
const props = () => ({
  packId: "a",
  objectiveId: "3.4",
  examCode: "core-1",
  repo: new MemoryRepository(),
  covered: false,
  videos: [clip],
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("lesson videos", () => {
  it("only accepts bounded plain data, unique IDs and clips, and valid ranges", () => {
    for (const change of [
      { videoId: "https://x.y" },
      { id: "../x" },
      { html: "<iframe>" },
      { startSeconds: -1 },
      { endSeconds: 31 },
      { title: "a\u202eb" },
      { provider: "unknown" },
    ]) {
      expect(ObjectiveResources.safeParse([{ ...clip, ...change }]).success).toBe(false);
    }
    for (const second of [
      { ...clip, id: "two" },
      { ...clip, startSeconds: 30 },
    ]) {
      expect(ObjectiveResources.safeParse([clip, second]).success).toBe(false);
    }
    expect(videoUrl(clip, true)).toBe("https://www.youtube.com/embed/abc-def_123?start=31&end=52");
    expect(videoUrl(clip, false)).toBe("https://www.youtube.com/watch?v=abc-def_123&t=31s");
  });

  it("shows primary video inline, asks on first click, and never reloads after covering UI", async () => {
    // happy-dom blocks remote frame loading. Check the request attributes and lifecycle only.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const p = props();
    const view = render(<LessonVideos {...p} />);
    expect(screen.queryByText(/more video/)).toBeNull();
    fireEvent.click(screen.getByText("RAID"));
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByText("Load once"));
    expect(getVideoMode()).toBe("ask");
    const frame = document.querySelector("iframe")!;
    expect(frame.getAttribute("src")).toBe(videoUrl(clip, true));
    expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation");
    view.rerender(<LessonVideos {...p} covered />);
    view.rerender(<LessonVideos {...p} />);
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByText("Load once"));
    fireEvent.click(screen.getByText("Close video"));
    expect(document.activeElement?.textContent).toContain("RAID");
    await waitFor(() => expect(screen.getByText("Save").hasAttribute("disabled")).toBe(false));
  });

  it("remembers opt-in for 1-click loading while still stopping safely for covering UI", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const p = { ...props(), videos: [clip, secondClip] };
    const view = render(<LessonVideos {...p} />);
    expect(screen.queryByText("Storage Arrays")).toBeNull();
    fireEvent.click(screen.getByText("RAID"));
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByText("Always load on click"));
    expect(getVideoMode()).toBe("click");
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(videoUrl(clip, true));

    // Close and reopen in 1 click without a consent prompt.
    fireEvent.click(screen.getByText("Close video"));
    expect(document.querySelector("iframe")).toBeNull();
    fireEvent.click(screen.getByText("+1 more video"));
    fireEvent.click(screen.getByText("Storage Arrays"));
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(videoUrl(secondClip, true));

    // Covering UI stops playback and never auto-reloads when uncovered.
    view.rerender(<LessonVideos {...p} covered />);
    view.rerender(<LessonVideos {...p} />);
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByText("Load from YouTube")).toBeTruthy();
    fireEvent.click(screen.getByText("Load from YouTube"));
    expect(document.querySelector("iframe")?.getAttribute("src")).toBe(videoUrl(secondClip, true));

    // Collapsing extra videos closes a non-primary active video.
    fireEvent.click(screen.getByText("Show fewer"));
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.queryByText("Storage Arrays")).toBeNull();
  });

  it("keeps changes visibly unsaved on a storage error and offers a narrow-screen handoff", async () => {
    const p = props();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(470);
    vi.spyOn(p.repo, "setVideoMark").mockRejectedValueOnce(new Error("Disk full"));
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<LessonVideos {...p} />);
    fireEvent.click(screen.getByText("RAID"));
    expect(screen.queryByText("Always load on click")).toBeNull();
    expect(screen.queryByText("Load once")).toBeNull();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText(/Open on YouTube/));
    expect(open).toHaveBeenCalledWith(videoUrl(clip, false), "_blank", "noopener,noreferrer");
    await waitFor(() => expect(screen.getByText("Save").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByText("Save"));
    await screen.findByText(/Could not save this change/);
    expect(screen.queryByText("✓ Saved")).toBeNull();
    expect(await p.repo.listVideoMarks("a", "core-1")).toEqual([]);
  });

  it("retains local controls while online access is off, supports 3-way settings, and scopes marks to the clip", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
    const p = props();
    const view = render(<VideoSettings repo={p.repo} />);
    fireEvent.click(screen.getByRole("radio", { name: "Load on click" }));
    expect(getVideoMode()).toBe("click");
    fireEvent.click(screen.getByRole("radio", { name: "Off" }));
    expect(getVideoMode()).toBe("off");
    view.rerender(<LessonVideos {...p} />);
    expect(screen.getByText("RAID").closest("button")?.disabled).toBe(true);
    await waitFor(() => expect(screen.getByText("Save").hasAttribute("disabled")).toBe(false));
    fireEvent.click(screen.getByText("Save"));
    await screen.findByText("✓ Saved");
    fireEvent.click(screen.getByText("Mark watched"));
    await screen.findByText("✓ Watched");
    expect(await p.repo.listResponses("a")).toEqual([]);
    view.rerender(<LessonVideos {...p} videos={[{ ...clip, startSeconds: 10 }]} />);
    expect(screen.queryByText("✓ Saved")).toBeNull();
    view.rerender(<VideoSettings repo={p.repo} />);
    fireEvent.click(screen.getByText("Clear video history"));
    fireEvent.click(screen.getByText("Confirm removal"));
    await screen.findByText("Video history cleared.");
    expect(await p.repo.listVideoMarks("a", "core-1")).toEqual([]);
  });

  it("shows video setting errors next to Online lesson videos even without a repository", async () => {
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    render(<VideoSettings />);
    fireEvent.click(screen.getByRole("radio", { name: "Load on click" }));
    expect(await screen.findByText("Could not save the video setting.")).toBeTruthy();
  });
});
