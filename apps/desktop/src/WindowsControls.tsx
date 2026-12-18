import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

export default function WindowsControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    const refresh = async () => setMaximized(await appWindow.isMaximized());
    void refresh();
    const unsubscribe = appWindow.onResized(refresh);
    return () => {
      void unsubscribe.then((unlisten) => unlisten());
    };
  }, []);

  return (
    <div className="window-controls" role="group" aria-label="Window controls">
      <button type="button" aria-label="Minimize" onClick={() => getCurrentWindow().minimize()}>
        <svg width="12" height="12" aria-hidden="true"><path d="M1 6.5h10" /></svg>
      </button>
      <button
        type="button"
        aria-label={maximized ? "Restore" : "Maximize"}
        onClick={() => getCurrentWindow().toggleMaximize()}
      >
        <svg width="12" height="12" aria-hidden="true">
          <path d={maximized ? "M1.5 3.5h7v7h-7z M3.5 3.5v-2h7v7h-2" : "M1.5 1.5h9v9h-9z"} />
        </svg>
      </button>
      <button type="button" aria-label="Close window" onClick={() => getCurrentWindow().close()}>
        <svg width="12" height="12" aria-hidden="true"><path d="M1 1l10 10M11 1 1 11" /></svg>
      </button>
    </div>
  );
}
