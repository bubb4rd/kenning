// Run after building the desktop frontend. All network requests stay inside this fixture.
import { chromium } from "playwright-core";
import { resolve } from "node:path";
import assert from "node:assert/strict";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const sizes = [
  [900, 600],
  [1024, 768],
  [1200, 820],
  [1366, 768],
  [1920, 1080],
  [1026, 768],
];
const scales = [0.9, 1, 1.1, 1.25, 1.4];
let checks = 0;
const failures = [];
try {
  for (const native of [false, true]) {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    let loads = 0;
    const unexpected = [];
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      if (u.hostname === "www.youtube.com" && u.pathname.startsWith("/embed/")) {
        loads++;
        return route.fulfill({ status: 200, contentType: "text/plain", body: "Player fixture" });
      }
      if (u.origin !== "https://kenning.test") {
        unexpected.push(u.origin);
        return route.abort();
      }
      return route.fulfill({ path: resolve("apps/desktop/dist", u.pathname.slice(1) || "index.html") });
    });
    await page.goto("https://kenning.test/#learn");
    await page.locator(".lv-toggle").click();
    if (native)
      await page.evaluate(() => {
        // Test the real dialog and native layout handoff without giving the fixture IPC.
        Object.defineProperty(navigator, "platform", { value: "MacIntel" });
        window.__TAURI_INTERNALS__ = {
          invoke: async (cmd, args) => {
            if (cmd === "show_lesson_player") window.playerBounds = args.bounds;
            if (cmd === "close_lesson_player") delete window.playerBounds;
          },
        };
      });
    await page.locator(".lv-select").first().click();
    assert.equal(loads, 0);
    await page.getByText("Load from YouTube").click();
    await page.waitForSelector(native ? ".lv-native-slot" : ".lv iframe");
    for (const mode of ["native-estimate", "root"])
      for (const [w, h] of sizes)
        for (const zoom of scales) {
          const factor = mode === "root" ? 1 : zoom;
          await page.setViewportSize({ width: Math.round(w / factor), height: Math.round(h / factor) });
          for (const collapsed of [false, true])
            for (const theme of ["light", "dark"]) {
              const state = { mode, w, h, zoom, collapsed, theme, native };
              const errors = await page.evaluate(measure, state);
              if (errors.length) failures.push({ state, errors });
              checks++;
            }
        }
    await page.setViewportSize({ width: 480, height: 680 });
    await page.waitForSelector(native ? ".lv-native-slot" : ".lv iframe", { state: "detached" });
    await page.getByText(/More space is needed/).waitFor();
    if (native) await page.waitForFunction(() => !window.playerBounds);
    assert.equal(loads, native ? 0 : 1);
    await page.evaluate(() => {
      document.querySelector(".lv-select bdi").textContent = "W".repeat(160);
    });
    for (const width of [320, 480, 640, 900, 1200])
      for (const zoom of [1, 2]) {
        await page.setViewportSize({ width, height: 620 });
        for (const theme of ["light", "dark"]) {
          const state = { mode: "root", zoom, theme, collapsed: true, native, stress: true, width };
          const errors = await page.evaluate(measure, state);
          if (errors.length) failures.push({ state, errors });
          checks++;
        }
      }
    assert.deepEqual(unexpected, []);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log({ checks, failed: failures.length });
if (failures.length) throw Error(JSON.stringify(failures.slice(0, 5)));

async function measure({ mode, zoom, theme, collapsed, native, stress }) {
  const root = document.documentElement;
  root.style.fontSize = mode === "root" ? zoom * 100 + "%" : "";
  root.dataset.uiScale = String(zoom * 100);
  root.dataset.theme = theme;
  document.querySelector(".app").classList.toggle("is-collapsed", collapsed || innerWidth <= 820);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  // Wait for the view to acknowledge a resize, bounded to catch missing handoffs.
  if (native && !stress) {
    const deadline = performance.now() + 250;
    while (performance.now() < deadline) {
      const slot = document.querySelector(".lv-native-slot")?.getBoundingClientRect();
      if (!slot) break;
      const desired = [slot.x / innerWidth, slot.y / innerHeight, slot.width / innerWidth, slot.height / innerHeight];
      if (window.playerBounds?.every((v, i) => Math.abs(v - desired[i]) < 0.0001)) break;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  }
  const errors = [];
  for (const el of document.querySelectorAll(
    ".toolbar,.main-scroll,.learn-stage,.learn-sheet,.learn-sheet-body,.learn-title-row,.learn-study-bar,.learn-sheet-footer,.lv,.lv *:not(svg):not(path),.lv-dialog,.lv-dialog *:not(svg):not(path)",
  )) {
    const r = el.getBoundingClientRect();
    if (!r.width || !el.clientWidth) continue;
    if (el.scrollWidth > el.clientWidth + 1 || r.left < 0 || r.right > innerWidth + 1)
      errors.push([el.className || el.tagName, el.scrollWidth, el.clientWidth]);
  }
  const r = document.querySelector(native ? ".lv-native-slot" : ".lv iframe")?.getBoundingClientRect();
  if (!stress && (!r || r.width < 480 || r.height < 270 || r.height > innerHeight))
    errors.push(["player", r?.width, r?.height]);
  if (native && r && (r.bottom > innerHeight || r.top < 0 || !window.playerBounds))
    errors.push(["native bounds", r.top, r.bottom]);
  if (native && r && window.playerBounds) {
    const target = [r.x, r.y, r.width, r.height];
    const factors = [innerWidth, innerHeight, innerWidth, innerHeight];
    if (window.playerBounds.some((v, i) => Math.abs(v * factors[i] - target[i]) > 1))
      errors.push(["stale bounds", target, window.playerBounds]);
  }
  return errors;
}
