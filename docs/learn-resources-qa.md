# Learn video release checks

**Pilot verification, 2026-12-17.** Use this with the [feature scope](learn-resources.md). The test target is the whole Learn window, including navigation, menus, lesson content and keyboard access. A player that fits while the learner cannot reach Recall fails.

## Results and limits

- The workspace tests, type checks, desktop frontend build, Rust tests and strict static evaluations for all three packs passed. The A+ CLI bundle verified both with videos and with the legacy export. The catalog has 144 distinct video IDs across 116 objectives. The [source log](learn-video-sources.csv) records the page heading checks. Actual playback and caption checks remain pending.
- After the desktop build, `pnpm test:learn-layout` ran 520 geometry checks in headless Chrome with all requests intercepted. The run included both the iframe and the dialog with simulated native commands, two zoom models, an extra window near the sidebar threshold, long text and reflow cases. The final run had zero failures. It caught and fixed a clipped Recall button with doubled text and stale native bounds on resize. This is DOM geometry evidence. Native scaling, physical display changes, assistive technology and actual player controls still need hands-on verification.
- On macOS, `cargo run --example lesson_player_smoke` from `apps/desktop/src-tauri` opened an empty hidden test window and made a real network request to YouTube. The independent child view loaded Professor Messer's Network+ SNMP player, accepted a resize, exposed a video element and had neither Tauri global. This checks the native host directly. It does not exercise the full UI, press Play, check audio, or prove every native permission boundary.
- Before distribution, test packaged builds, review third-party terms and confirm creator usage. Verify playback, captions, fullscreen, privacy and the detailed checks below. Windows defaults to browser links. The `VITE_LEARN_INLINE_PLATFORM=windows` build setting enables the experimental Windows native path for testing. `VITE_LEARN_DISABLE_INLINE=true` forces external links. Online videos can also be turned off in Settings.

## Build the fixtures

Use a deterministic local player substitute for layout and failure tests. Keep live YouTube out of routine CI. Use a real approved clip in packaged builds for final playback, caption, privacy and WebView checks.

| Fixture | Exercise |
| --- | --- |
| Empty | Legacy pack and an objective without resources. Compare to the same lesson on v0.7.0. |
| Single | One clip, no duration, no Markdown lesson. Confirm a learner can skip or proceed. |
| Multiple | A+ storage and RAID, Linux and Linux commands, Security+ concepts, Network+ monitoring. Include a chapter with start and end times. |
| Stress | 32 entries with repeated instructors, long titles, an unbroken 160-character word, CJK and right-to-left text, long objective name, completed and saved marks. |
| Errors | Offline, disabled, timeout, private, removed, blocked embed, missing identity, failed local write, delayed event from a previous objective. |
| Hostile | An imported pack with invalid fields, a forged digest, an ID collision across exams and a remote test frame attempting navigation and native access. Test one fault at a time. |

## Window and zoom matrix

Use [the supported presets](../apps/desktop/src/scale.ts) of **90%, 100%, 110%, 125% and 140%**. The Rust clamp is wider than the choices exposed to users. The [window configuration](../apps/desktop/src-tauri/tauri.conf.json) specifies a 900 × 600 minimum and a 1200 × 820 default.

| Logical window size | Risk to check at every preset |
| --- | --- |
| 900 × 600 | Minimum width and short height, wrapped title, toolbar, visible player controls, reachable footer |
| 1024 × 768 | Sidebar transition and taller content, drawer return focus |
| 1200 × 820 | Default reading measure and alignment with lesson text |
| 1366 × 768 | Short laptop display, fullscreen exit, captions and bottom controls |
| 1920 × 1080 | Stage stays centered, width capped, small text at 90% |

**Automated layout pass.** Cross the five sizes, five presets, both sidebar preferences and light/dark themes. This gives 100 configurations per rendering path. Exercise collapsed, expanded, selected and fallback states in each. Record the effective sidebar state because the app can reduce it automatically. Use a real layout engine for geometry. The current happy-dom suite can check semantics and state changes only.

- Run an approximate native layout sweep using the viewport divided by the zoom factor with default root text size. Run the fallback sweep at the original viewport using the app's actual root-font scaling. Do not combine the two. An estimated 643 × 429 CSS px at 900 × 600 and 140% precedes chrome, sidebar and gutters. Record measured native dimensions separately.
- Sweep one pixel below, at and above the 820 px viewport sidebar change, 580 px workspace rule, 580 px resource row rule and 480 × 270 px player threshold. Measure each relevant container independently. Resize in both directions while a clip is selected. Include a user zoom change via the menu, shortcut, reset and restart.
- Watch the transition from 820 to 821 CSS px in particular. The sidebar can expand from 60 to 232 px. At 821 px, subtracting 232 px, about 49 px of screen gutters, 40 px of sheet padding and 2 px of borders leaves about 498 px before scrollbar space. Verify the actual width after the sidebar transition. Include 1026 × 768 at 125% native zoom to approach this boundary.
- Add a 320 CSS px viewport and a separate 200% text-size case in a browser harness as accessibility stress tests. Verify computed text actually grows and content reflows. These checks follow W3C guidance on [reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) and [text resizing](https://www.w3.org/WAI/WCAG22/Understanding/resize-text.html). They do not imply that Kenning currently exposes 200% desktop zoom.

**Native pass.** On packaged macOS and Windows, run the full five-by-five window and preset grid with the stress fixture. At minimum and default sizes repeat with both sidebar states and themes. Test actual playback at minimum, default and large sizes, including the 90% and 140% extremes. Check Windows display scaling at 100%, 125% and 150%, macOS standard and Retina displays where available, and moving the window between displays. Include high contrast, reduced motion, keyboard-only, VoiceOver and Narrator passes. Mark missing hardware coverage explicitly.

## Acceptance checks

### Geometry and interaction

- [ ] At every width, verify the title bar, pack switcher, syllabus trigger, stage tabs, objective heading, skip control, selection, action labels, lesson and footer. No unexpected horizontal scrolling, cropped labels, overlapping targets or unreachable controls. Vertical reading scroll is expected.
- [ ] Check scroll width versus client width within 1 CSS px on each relevant ancestor. Inspect child rectangles against clipping ancestors after scrolling into view. Check focus rings visually. Hidden overflow in the sheet or main scroller can mask a failure.
- [ ] The player remains fully visible with controls and captions when scrolled into position. No overlay covers it. Below threshold the same lesson, title, timestamped browser action and marks remain accessible. No blank frame or automatic external launch.
- [ ] Resize and change zoom while playing. Within the supported area preserve playback and focus without a second player. Across the threshold dispose once and announce the fallback. Growing the window must not start playback.
- [ ] Open and close the syllabus, tutor, command palette and settings. Check no hidden audio, orphan frame, stolen focus, scroll reset or lost checkmarks. Return from fullscreen using keyboard and the native control. Tab and Shift+Tab can leave the player.
- [ ] Verify screen reader names, expanded state, status and focus return. Check theme changes during loading and errors. Ensure information survives loss of color and animation. Check captions for accuracy on each primary clip.
- [ ] Compare two otherwise identical lesson runs, one without videos and one with a watched clip. Reading minutes, progress, recall items, grades, mastery and scheduling must match with fixed time and seed.

### Privacy and failure recovery

- [ ] Capture resource-related network traffic from a cold start through import, expanding Videos, cancellation and hover. Expect zero provider requests. Repeat after restart and with online resources disabled. Verify no third-party thumbnail or DNS preload.
- [ ] On explicit load inspect player origin, app identification and outbound parameters. No notes, prompts, answers, local paths or credentials. Verify the privacy text matches observed traffic. Disable while playing and verify teardown. No silent reload after reconnect.
- [ ] Use the isolated test frame to attempt a harmless native command and database read against an empty test profile. Expect denial and no side effects. Test forged or stale player events, popups, downloads, external schemes and top navigation. Reject unapproved actions without broadening the primary window's permissions.
- [ ] Exercise blocked embedding, missing identity, slow response and loss of connectivity. Confirm a manual retry creates a single session, opening externally requires a user action, and reading always works. Do not report success from iframe load alone.
- [ ] Loop 20 switches across lessons, packs and stages. Count frames, listeners, timers and active audio. Expect at most one active session and none after leaving. Confirm no background audio on minimize.

### Pack and local state

- [ ] Validate all starter packs. Test desktop-to-CLI and CLI-to-desktop bundle verification, raw JSON import, unchanged v1 bundles, legacy export, interrupted updates and reinstall. Check resources survive a round trip with identical order and chapter bounds.
- [ ] Reject bad IDs, injected markup in executable fields, unsupported providers, non-finite or reversed times, oversized lists, duplicate IDs and digest tampering. Render labels as text. A failed import preserves the installed pack and progress.
- [ ] Use both A+ exams with the same objective and resource IDs. Verify independence. Change a title, reorder entries and then replace a clip. Only the replacement loses its old marks. Check SQLite and browser persistence, migrations, clear-history, deletion, export and restored snapshots.
- [ ] Check every catalog entry against the intended exam version and lesson topic. Record gaps separately from approved recommendations. Verify the destination, segment timing, embedding outcome and caption status on real clips before release.

## Evidence and stop conditions

For each run record build, OS, WebView version, window size, zoom, OS scale, measured viewport and player dimensions, theme, sidebar preference, fixture, expected and observed behavior, result and issue link. Keep diagnostics free of personal study data. Record skipped tests as unverified.

**Block the feature** for unexpected network traffic, privileged remote access, lost progress, inaccessible navigation or misleading privacy disclosures. **Disable inline playback on the affected platform** for unresolved player identity, control clipping or lifecycle failures, then rerun all fallback and offline checks. A browser-only result cannot be counted as a successful inline test. Remove individual broken mappings without delaying unrelated lessons.

Run the repository checks from the project root once implementation exists. Add geometry automation and packaged WebView tests separately.

```sh
pnpm test
pnpm typecheck
pnpm packgen validate packs/aplus/pack.json
pnpm packgen validate packs/netplus-009/pack.json
pnpm packgen validate packs/secplus-701/pack.json
pnpm --filter @kenning/desktop build
```
