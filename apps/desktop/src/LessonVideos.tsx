import { NativeLessonPlayer } from "./NativeLessonPlayer.tsx";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { clipKey, VideoResource } from "@kenning/core";
import type { Repository, VideoMark } from "@kenning/storage";
import { Button, ChevronDownIcon, PlayIcon, Segmented } from "@kenning/ui";
import { isTauriRuntime } from "./aiRuntime.ts";

const preference = "kenning.onlineVideos.v1";
const consentKey = "kenning.onlineVideosConsent.v1";
const prefEvent = "kenning:online-videos-changed";

export type VideoMode = "click" | "ask" | "off";

export function getVideoMode(): VideoMode {
  try {
    if (localStorage.getItem(preference) === "off") return "off";
    return localStorage.getItem(consentKey) === "allow" ? "click" : "ask";
  } catch {
    return "off";
  }
}

export function setVideoMode(mode: VideoMode): boolean {
  try {
    if (mode === "off") {
      localStorage.setItem(preference, "off");
      localStorage.removeItem(consentKey);
    } else {
      localStorage.setItem(preference, "on");
      if (mode === "click") localStorage.setItem(consentKey, "allow");
      else localStorage.removeItem(consentKey);
    }
    window.dispatchEvent(new Event(prefEvent));
    return true;
  } catch {
    return false;
  }
}

function videosEnabled() {
  return getVideoMode() !== "off";
}

export function VideoSettings({ repo }: { repo?: Repository | null }) {
  const [mode, setMode] = useState<VideoMode>(getVideoMode);
  const [confirm, setConfirm] = useState(false);
  const [modeMessage, setModeMessage] = useState("");
  const [historyMessage, setHistoryMessage] = useState("");
  const id = useId();

  useEffect(() => {
    const sync = () => setMode(getVideoMode());
    window.addEventListener("storage", sync);
    window.addEventListener(prefEvent, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(prefEvent, sync);
    };
  }, []);

  const visitPolicy = (link: keyof typeof policyLinks) =>
    openLink(link)
      .then(() => setModeMessage(""))
      .catch(() => setModeMessage("Could not open your browser. Please try again."));

  return (
    <>
      <div className="st-kv-row">
        <div>
          <div className="st-kv-title" id={id}>
            Online lesson videos
          </div>
          <p className="st-kv-desc">
            YouTube ·{" "}
            <button type="button" className="lv-link" onClick={() => visitPolicy("terms")}>
              Terms
            </button>{" "}
            ·{" "}
            <button type="button" className="lv-link" onClick={() => visitPolicy("privacy")}>
              Privacy
            </button>
          </p>
          {modeMessage && (
            <p className="st-kv-desc" role="status">
              {modeMessage}
            </p>
          )}
        </div>
        <div className="lv-mode-control">
          <Segmented<VideoMode>
            label="Online lesson videos"
            size="sm"
            value={mode}
            onChange={(next) => {
              if (setVideoMode(next)) {
                setMode(next);
                setModeMessage("");
              } else {
                setModeMessage("Could not save the video setting.");
              }
            }}
            options={[
              { value: "click", label: "Load on click" },
              { value: "ask", label: "Ask first" },
              { value: "off", label: "Off" },
            ]}
          />
        </div>
      </div>
      {repo && (
        <div className="st-kv-row">
          <div>
            <div className="st-kv-title">Video history</div>
            {historyMessage && (
              <p className="st-kv-desc" role="status">
                {historyMessage}
              </p>
            )}
          </div>
          <div className="lv-actions">
            {confirm && (
              <Button variant="quiet" onClick={() => setConfirm(false)}>
                Cancel
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={async () => {
                if (!confirm) return setConfirm(true);
                try {
                  await repo.clearVideoMarks();
                  setHistoryMessage("Video history cleared.");
                } catch {
                  setHistoryMessage("Could not clear video history.");
                }
                setConfirm(false);
              }}
            >
              {confirm ? "Confirm removal" : "Clear video history"}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

const policyLinks = {
  terms: "https://www.youtube.com/t/terms",
  privacy: "https://policies.google.com/privacy",
};

export function videoUrl(video: VideoResource, embed: boolean) {
  const v = VideoResource.parse(video);
  const url = new URL(embed ? "https://www.youtube.com/embed/" + v.videoId : "https://www.youtube.com/watch");
  if (!embed) url.searchParams.set("v", v.videoId);
  if (v.startSeconds) url.searchParams.set(embed ? "start" : "t", String(v.startSeconds) + (embed ? "" : "s"));
  if (embed && v.endSeconds) url.searchParams.set("end", String(v.endSeconds));
  return url.href;
}

async function openLink(link: VideoResource | keyof typeof policyLinks) {
  if (typeof link !== "string" && !videosEnabled()) return;
  if (isTauriRuntime()) {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke(
      "open_learn_link",
      typeof link === "string" ? { target: link } : { target: link.videoId, start: link.startSeconds },
    );
  } else {
    window.open(
      typeof link === "string" ? policyLinks[link] : videoUrl(link, false),
      "_blank",
      "noopener,noreferrer",
    );
  }
}

function time(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// The packaged WebView needs separate identity and isolation checks on each OS.
// Browser preview uses its normal HTTPS/localhost Referer.
function allowsInline() {
  if (import.meta.env.VITE_LEARN_DISABLE_INLINE === "true") return false;
  return isTauriRuntime()
    ? typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal === "function" &&
      (navigator.platform.startsWith("Mac") ||
        (navigator.platform.startsWith("Win") && import.meta.env.VITE_LEARN_INLINE_PLATFORM === "windows"))
    : location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1";
}

function VideoPanel({
  video,
  mode,
  autoLoad,
  onRemember,
  close,
}: {
  video: VideoResource;
  mode: VideoMode;
  autoLoad: boolean;
  onRemember: () => boolean;
  close: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const external = useRef<HTMLButtonElement>(null);
  const pendingAutoLoad = useRef(autoLoad);
  const [width, setWidth] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [message, setMessage] = useState("");
  const [loaded, setLoaded] = useState(false);
  const inline = allowsInline();
  const native = isTauriRuntime();

  useLayoutEffect(() => {
    const el = box.current!;
    const scroller = el.closest(".main-scroll");
    const measure = () => {
      if (document.fullscreenElement) return;
      const height = Math.min(window.innerHeight, scroller?.clientHeight ?? window.innerHeight);
      const size = native
        ? Math.floor(Math.min(innerWidth - 56, ((innerHeight - 120) * 16) / 9))
        : Math.floor(Math.min(el.clientWidth, ((height - 16) * 16) / 9));
      setWidth(size);
      if (pendingAutoLoad.current) {
        pendingAutoLoad.current = false;
        if (inline && size >= 480 && videosEnabled()) {
          setMessage("");
          setLoaded(false);
          setAttempt(1);
          return;
        }
      }
      if (size < 480) {
        if (frame.current && document.activeElement === frame.current) external.current?.focus();
        setAttempt(0);
      }
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    if (scroller) observer?.observe(scroller);
    window.addEventListener("resize", measure);
    document.addEventListener("fullscreenchange", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      document.removeEventListener("fullscreenchange", measure);
    };
  }, [native, inline]);

  useEffect(() => {
    if (!attempt) return;
    frame.current?.focus({ preventScroll: true });
    frame.current?.scrollIntoView?.({ block: "nearest" });
    const stop = () => {
      if (document.hidden) setAttempt(0);
    };
    document.addEventListener("visibilitychange", stop);
    return () => document.removeEventListener("visibilitychange", stop);
  }, [attempt]);

  useEffect(() => {
    if (!attempt || loaded || native) return;
    const timer = window.setTimeout(() => {
      setAttempt(0);
      setMessage("The player is taking too long. Try again or open on YouTube.");
    }, 15000);
    return () => window.clearTimeout(timer);
  }, [attempt, loaded, native]);

  const visit = (link: Parameters<typeof openLink>[0]) =>
    openLink(link).catch(() => setMessage("Could not open your browser. Please try again."));

  const startLoad = () => {
    if (!videosEnabled()) return close();
    setMessage("");
    setLoaded(false);
    setAttempt((n) => n + 1);
  };

  const canLoadInline = inline && width >= 480;
  const needsConsent = mode === "ask";

  return (
    <div className="lv-panel" ref={box}>
      {attempt > 0 && native && (
        <NativeLessonPlayer
          video={video}
          close={close}
          failed={() => {
            setAttempt(0);
            setMessage("Player unavailable. Try again or open on YouTube.");
          }}
          external={() => {
            setAttempt(0);
            void visit(video);
          }}
        />
      )}
      {attempt > 0 ? (
        !native && (
          <iframe
            key={attempt}
            ref={frame}
            title={video.title + " on YouTube"}
            src={videoUrl(video, true)}
            style={{ width }}
            sandbox="allow-scripts allow-same-origin allow-presentation"
            referrerPolicy="strict-origin-when-cross-origin"
            allow="encrypted-media; fullscreen; picture-in-picture"
            allowFullScreen
            onLoad={() => setLoaded(true)}
          />
        )
      ) : (
        <>
          {needsConsent ? (
            <p>
              Loading or opening this video shares your IP address and video choice with YouTube. YouTube may use
              cookies and collect playback activity. By continuing you agree to the{" "}
              <button type="button" className="lv-link" onClick={() => visit("terms")}>
                YouTube Terms
              </button>{" "}
              and acknowledge the{" "}
              <button type="button" className="lv-link" onClick={() => visit("privacy")}>
                Google Privacy Policy
              </button>
              .
            </p>
          ) : (
            canLoadInline && <p>Video closed. Load again or open on YouTube.</p>
          )}
          <p role="status">
            {!inline
              ? "This version opens videos in your browser."
              : width < 480
                ? "More space is needed for inline video."
                : ""}
          </p>
        </>
      )}
      <div className="lv-actions">
        {canLoadInline && attempt === 0 && needsConsent && (
          <>
            <Button
              variant="primary"
              onClick={() => {
                if (!onRemember()) setMessage("Could not save your preference for next time.");
                if (!videosEnabled()) return close();
                setLoaded(false);
                setAttempt((n) => n + 1);
              }}
            >
              Always load on click
            </Button>
            <Button variant="secondary" onClick={startLoad}>
              Load once
            </Button>
          </>
        )}
        {canLoadInline && (attempt > 0 || !needsConsent) && (
          <Button variant={attempt ? "quiet" : "primary"} onClick={startLoad}>
            {attempt ? "Retry" : "Load from YouTube"}
          </Button>
        )}
        <button
          type="button"
          className="lv-action"
          ref={external}
          onClick={() => {
            setAttempt(0);
            void visit(video);
          }}
        >
          Open on YouTube ↗
        </button>
        <Button variant="quiet" onClick={close}>
          {attempt ? "Close video" : "Cancel"}
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
}

interface Props {
  repo: Repository;
  packId: string;
  examCode: string;
  objectiveId: string;
  videos: VideoResource[];
  onSettings?: () => void;
  covered: boolean;
}

export function LessonVideos({ repo, packId, examCode, objectiveId, videos, onSettings, covered }: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [autoLoad, setAutoLoad] = useState(false);
  const [marks, setMarks] = useState<VideoMark[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [mode, setMode] = useState<VideoMode>(getVideoMode);
  const [online, setOnline] = useState(navigator.onLine !== false);
  const enabled = mode !== "off";

  useEffect(() => {
    const update = () => {
      setOnline(navigator.onLine !== false);
      setMode(getVideoMode());
    };
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    window.addEventListener("storage", update);
    window.addEventListener(prefEvent, update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      window.removeEventListener("storage", update);
      window.removeEventListener(prefEvent, update);
    };
  }, []);

  useEffect(() => {
    if (covered || !enabled || !online) setAutoLoad(false);
  }, [covered, enabled, online]);

  useEffect(() => {
    let active = true;
    setMarks(null);
    repo
      .listVideoMarks(packId, examCode)
      .then((rows) => {
        if (active) setMarks(rows.filter((m) => m.objectiveId === objectiveId));
      })
      .catch(() => {
        if (active) setNotice("Could not load local video history.");
      });
    return () => {
      active = false;
    };
  }, [repo, packId, examCode, objectiveId]);

  async function toggle(v: VideoResource, mark: VideoMark | undefined, field: "saved" | "watched") {
    if (!marks || busy) return;
    const updated = {
      packId,
      examCode,
      objectiveId,
      resourceId: v.id,
      clip: clipKey(v),
      saved: !!mark?.saved,
      watched: !!mark?.watched,
      [field]: !mark?.[field],
    };
    setBusy(true);
    try {
      await repo.setVideoMark(updated);
      setMarks([...marks.filter((m) => m.resourceId !== v.id), updated]);
      setNotice("");
    } catch {
      setNotice("Could not save this change. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const visibleVideos = !expanded ? videos.slice(0, 1) : all ? videos : videos.slice(0, 3);
  const remainingCount = videos.length - 1;

  return (
    <section className="lv" aria-label="Lesson videos">
      {!enabled ? (
        <p>
          Online videos are disabled.{" "}
          <button className="lv-link" type="button" onClick={onSettings}>
            Settings → Privacy &amp; data
          </button>
        </p>
      ) : (
        !online && <p role="status">Offline. Reconnect to watch videos.</p>
      )}
      {notice && <p role="status">{notice}</p>}
      <ul id={id}>
        {visibleVideos.map((v) => {
          const mark = marks?.find((m) => m.resourceId === v.id && m.clip === clipKey(v));
          const active = selected === v.id && enabled && online && !covered;
          const triggerId = id + "-" + v.id;
          return (
            <li key={v.id}>
              <div className="lv-row">
                <button
                  id={triggerId}
                  type="button"
                  className="lv-select"
                  disabled={!enabled || !online}
                  aria-expanded={active}
                  onClick={() => {
                    if (active) {
                      select(null);
                      setAutoLoad(false);
                    } else {
                      select(v.id);
                      setAutoLoad(mode === "click");
                    }
                  }}
                >
                  <span className="lv-play" aria-hidden="true">
                    <PlayIcon size={14} />
                  </span>
                  <span className="lv-meta">
                    <bdi>{v.title}</bdi>
                    <span className="lv-sub">
                      <bdi>{v.instructor}</bdi> · YouTube
                      {v.startSeconds || v.endSeconds
                        ? " · " + time(v.startSeconds ?? 0) + (v.endSeconds ? " – " + time(v.endSeconds) : "")
                        : ""}
                    </span>
                  </span>
                </button>
                <div className="lv-actions">
                  {(["saved", "watched"] as const).map((field) => {
                    const label = field === "saved" ? "Save" : "Mark watched";
                    return (
                      <button
                        key={field}
                        type="button"
                        className="lv-action"
                        disabled={!marks || busy}
                        aria-label={label + " — " + v.title}
                        aria-pressed={!!mark?.[field]}
                        onClick={() => toggle(v, mark, field)}
                      >
                        {mark?.[field] ? (field === "saved" ? "✓ Saved" : "✓ Watched") : label}
                      </button>
                    );
                  })}
                </div>
              </div>
              {active && (
                <VideoPanel
                  video={v}
                  mode={mode}
                  autoLoad={autoLoad}
                  onRemember={() => {
                    const ok = setVideoMode("click");
                    if (ok) setMode("click");
                    return ok;
                  }}
                  close={() => {
                    select(null);
                    setAutoLoad(false);
                    document.getElementById(triggerId)?.focus();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {videos.length > 1 && (
        <div className="lv-more">
          <button
            className="lv-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => {
              const next = !expanded;
              setExpanded(next);
              if (!next) {
                setAll(false);
                if (selected && selected !== videos[0]?.id) {
                  select(null);
                  setAutoLoad(false);
                }
              }
            }}
          >
            {expanded
              ? "Show fewer"
              : `+${remainingCount} more ${remainingCount === 1 ? "video" : "videos"}`}{" "}
            <ChevronDownIcon size={15} />
          </button>
          {expanded && videos.length > 3 && !all && (
            <Button variant="quiet" onClick={() => setAll(true)}>
              Show all {videos.length} videos
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
