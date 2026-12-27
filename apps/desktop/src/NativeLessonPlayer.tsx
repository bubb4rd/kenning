import { createPortal } from "react-dom";
import { useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { VideoResource } from "@kenning/core";
import { Button } from "@kenning/ui";

interface Props {
  video: VideoResource;
  close: () => void;
  external: () => void;
  failed: () => void;
}

// Keep native bounds within a modal so scrolling the lesson cannot put controls
// underneath an independent child view. The remote document has no JS bridge.
export function NativeLessonPlayer({ video, close, external, failed }: Props) {
  const panel = useRef<HTMLDialogElement>(null);
  const slot = useRef<HTMLDivElement>(null);
  const failure = useRef(failed);
  useLayoutEffect(() => {
    failure.current = failed;
  });
  useLayoutEffect(() => {
    const dialog = panel.current!;
    const region = slot.current!;
    const session = crypto.getRandomValues(new Uint32Array(4)).join("-");
    let stopped = false;
    let pending = false;
    let dirty = false;
    let tick = 0;
    let invalidFrames = 0;
    // A resize event can see the new viewport and the previous dialog bounds.
    // Coalesce events and wait for layout before handing a rectangle to Wry.
    const schedule = () => {
      cancelAnimationFrame(tick);
      tick = requestAnimationFrame(() => void position());
    };
    const dispose = () => invoke("close_lesson_player", { session }).catch(() => failure.current());
    const position = async () => {
      if (stopped) return;
      if (pending) {
        dirty = true;
        return;
      }
      const d = dialog.getBoundingClientRect();
      const r = region.getBoundingClientRect();
      if (
        r.width < 480 ||
        r.height < 270 ||
        r.bottom > innerHeight ||
        r.right > innerWidth ||
        d.bottom > innerHeight ||
        d.right > innerWidth
      ) {
        if (++invalidFrames <= 3) schedule();
        else failure.current();
        return;
      }
      invalidFrames = 0;
      pending = true;
      try {
        await invoke("show_lesson_player", {
          session,
          videoId: video.videoId,
          start: video.startSeconds,
          end: video.endSeconds,
          bounds: [r.x / innerWidth, r.y / innerHeight, r.width / innerWidth, r.height / innerHeight],
        });
      } catch {
        if (!stopped) failure.current();
      } finally {
        pending = false;
        if (stopped) void dispose();
        else if (dirty) {
          dirty = false;
          schedule();
        }
      }
    };
    dialog.showModal();
    const observer = new ResizeObserver(schedule);
    observer.observe(region);
    observer.observe(dialog);
    window.addEventListener("resize", schedule);
    return () => {
      stopped = true;
      cancelAnimationFrame(tick);
      window.removeEventListener("resize", schedule);
      observer.disconnect();
      void dispose();
      dialog.close();
    };
  }, [video]);

  return createPortal(
    <dialog
      ref={panel}
      className="lv-dialog"
      aria-label={video.title}
      aria-modal="true"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="lv-actions">
        <Button variant="secondary" onClick={close}>
          Close video
        </Button>
        <Button variant="quiet" onClick={external}>
          Open on YouTube ↗
        </Button>
      </div>
      <div className="lv-native-slot" ref={slot} />
    </dialog>,
    document.body,
  );
}
