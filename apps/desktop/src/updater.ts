import { isTauriRuntime } from "./aiRuntime.ts";

export type UpdateCheckResult =
  | { status: "unavailable"; currentVersion: string; reason: string }
  | { status: "up_to_date"; currentVersion: string }
  | {
      status: "available";
      currentVersion: string;
      version: string;
      date?: string;
      body?: string;
      downloadAndInstall: (onProgress?: (percent: number | null) => void) => Promise<void>;
    }
  | { status: "error"; currentVersion: string; message: string };

import desktopPkg from "../package.json";

const FALLBACK_VERSION: string = desktopPkg.version || "0.2.1";

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return `${FALLBACK_VERSION} (browser)`;
  try {
    const { getVersion } = await import("@tauri-apps/api/app");
    return await getVersion();
  } catch {
    return FALLBACK_VERSION;
  }
}

export async function checkForAppUpdate(): Promise<UpdateCheckResult> {
  const currentVersion = await getAppVersion();
  if (!isTauriRuntime()) {
    return {
      status: "unavailable",
      currentVersion,
      reason: "Automatic updates are only available in the installed desktop app.",
    };
  }

  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check();
    if (!update) {
      return { status: "up_to_date", currentVersion };
    }

    return {
      status: "available",
      currentVersion,
      version: update.version,
      date: update.date,
      body: update.body,
      async downloadAndInstall(onProgress) {
        let downloaded = 0;
        let total = 0;
        await update.downloadAndInstall((event) => {
          if (event.event === "Started") {
            total = event.data.contentLength ?? 0;
            onProgress?.(total > 0 ? 0 : null);
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            onProgress?.(total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null);
          } else if (event.event === "Finished") {
            onProgress?.(100);
          }
        });
      },
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    if (/pubkey|public key|not configured|empty/i.test(raw)) {
      return {
        status: "unavailable",
        currentVersion,
        reason: "This development build does not include a release updater signing key.",
      };
    }
    return { status: "error", currentVersion, message: raw };
  }
}

export async function relaunchApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
