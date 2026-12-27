# Video lessons in Learn

**Pilot implementation · Based on v0.7.0 (`f3d794e`)**

The sections below describe the intended release. The pilot uses a separate, temporary Wry child view aligned to an in-app dialog on macOS, so the lesson cannot scroll under the player. The privileged app document forbids frames. Only the browser preview uses an iframe in the reading sheet. Windows defaults to external links while native validation is pending. First-time playback prompts for YouTube terms and privacy acceptance with an explicit opt-in to load on click (versioned and revocable in Settings → Privacy & data). See [test status and outstanding release gates](learn-resources-qa.md) and [catalog review records](learn-video-sources.csv).

A learner studying RAID can open a short explanation in the same lesson, close it and start recall. A learner on a plane can complete the same lesson with exactly the same credit. Both paths must work in the smallest supported window at maximum zoom.

**Start by proving** one real video in packaged macOS and Windows builds before mapping the whole catalog. Keep the official YouTube player isolated from Kenning's privileged desktop code. If a platform fails the isolation, sizing or playback checks, offer a clearly labeled external link there and keep inline playback marked incomplete.

## What ships together

- Optional, ordered resources on any objective. The first supported type is a YouTube video or a timestamped section. A new instructor on YouTube requires content review only. A new host requires its own validation, privacy review and playback implementation.
- An accessible **Videos** disclosure inside **Read**, local resource details, one player, a browser fallback and an independent setting to disable online resources.
- Reviewed coverage of both A+ cores, Network+ and Security+. Every objective gets a review outcome. Leave the list empty when there is no suitable video. Existing and imported packs without resources retain their current layout.
- Local, reversible **Mark watched** and **Save for later** actions. Keep these user decisions separate from grades, streaks, checked takeaways, reading time, mastery, recommendations and review scheduling.

Defer automatic resume, personal URL entry, instructor preferences, discovery, labs and AI features to the follow-up stages below. No runtime search, backend, Data API key, downloads or hosted video copies are needed for this first release.

## Learner experience

Add the disclosure immediately after the objective heading and before the Markdown lesson in [LearnView](../apps/desktop/src/LearnView.tsx). Render it independently of whether the objective has lesson text. Preserve the existing stage bar, skip action, course reading references and footer. Keep **Read** as the initial stage.

| Situation | What the learner sees and can do |
| --- | --- |
| No resources | No disclosure, placeholder, reserved space or request. |
| Available | Show the primary video row directly in Read (local title, instructor, YouTube attribution, optional chapter bounds, Save and Mark watched). If an objective has more than one video, show a compact “+N more” disclosure that expands to the first three in author order, then “Show all”. Display and expansion are entirely local. |
| First selection | Before opt-in (“Ask first”), show an explanation that YouTube receives connection and video information, the applicable privacy and terms links, “Always load on click” (saves versioned consent), “Load once”, “Open on YouTube ↗” and Cancel. Once opted into “Load on click”, selecting a video loads the player directly in one click. Cancel leaves focus and reading position intact. |
| Ready | Put one responsive player directly below the selected title. Preserve YouTube's controls, captions, branding and fullscreen. Playback begins inside the player. Keep Close, Save and Open on YouTube outside it. |
| Changing clips | Stop and dispose of the previous player first. Preserve takeaway checks. Bring the selected heading into view only if needed. Never advance to the next video automatically. |
| Disabled or known offline | Keep titles, local actions and reading available. Explain the state. While disabled, suppress both online actions and offer a settings link. When connectivity returns, wait for a new request. |
| Blocked, private, removed or slow | Offer Retry, Open on YouTube and Continue reading. Keep an external action visible even if the player cannot report an error. Explain a timeout as a loading problem. Never assert removal based on a timeout. |
| Leaving | Close on collapse, objective, stage, pack or screen change. Tear down before showing a covering drawer or dialog. Stop playback on minimize or backgrounding. Never reopen on focus, navigation back or restart. |

Use the existing sheet, typography, icon set and light/dark tokens. Avoid a separate media rail and nested scrolling lists. At most one resource can be selected. On close return focus to its trigger. On a lesson transition keep Learn's existing heading focus. After a drawer closes, retain the selected title and offer an explicit reload.

## Layout and accessibility contract

[Learn's stylesheet](../apps/desktop/src/app.css) caps the stage at 840 CSS px. The sheet has 28 px of padding per side at default density and 20 px in a workspace up to 780 px wide. Both the sheet and main scroller can hide overflow. A clean page scrollbar alone cannot establish that content fits.

1. Size from the **actual inner width** of the resource area. Use existing workspace queries for the whole lesson and a nested inline-size container for the resource rows. Use wrapping text, zero minimum inline sizes on shrinking children and flexible row heights. Keep the same reading and focus order at every width.
2. At 580 CSS px or less of resource width, stack the title, attribution and wrapping actions. Above that, let actions sit alongside the text if they fit. Allow long words to break. Never require hover or a tooltip to read the title. Avoid fixed-width time badges that can squeeze out the action.
3. Prefer 16:9 with a 480 × 270 CSS px player or larger. For the pilot use **480 × 270 as Kenning's conservative inline threshold**. Center and constrain the player to available width and usable viewport height after persistent chrome. Scroll the heading out of view if necessary. If it cannot fit, show the same selection and timestamped external action with “More space needed for inline video”. Retain the lesson and local actions. Do not change the user's zoom or sidebar preference.
4. On resize, zoom, display change or fullscreen exit, remeasure. Preserve the same player when it still fits. When it no longer fits, stop it, give focus to the replacement action if focus was inside, and announce the change once. Avoid repeated mounting near the threshold. Test the minimum window first. If inline is unavailable there, try reduced sheet padding and retest before accepting a fallback. Treat browser-only access in a supported window as a documented limitation requiring review.
5. Use a real disclosure button with expanded state, a labeled list, a distinct player title, named actions, visible focus and polite status announcements. Support keyboard traversal into and out of the player. Let the player handle its own shortcuts and fullscreen exit. Provide a reachable Close button even when Escape stays inside the frame. Keep all controls clear of clipping and the macOS title bar.
6. Target 44 CSS px interactive areas, text contrast of at least 4.5:1 and 3:1 for control boundaries and focus indicators. Distinguish selection, errors and watched state with text or icons alongside color. Honor reduced motion, forced colors and system theme changes. Review captions and equivalent written coverage before selecting a primary video.

YouTube [requires at least 200 × 200 with room for controls](https://developers.google.com/youtube/terms/required-minimum-functionality) and recommends the larger size above. Keep all Kenning overlays off the player. The [verification plan](learn-resources-qa.md) includes reflow, text scaling and native window tests.

## Pack and storage design

Extend [Objective](../packages/core/src/pack.ts) with an optional ordered `resources` array. Use a strict discriminated schema for known types. Omit the property entirely on old packs. Example shape for a hypothetical networking lesson using a placeholder ID follows.

```json
{
  "resources": [
    {
      "id": "subnetting-example",
      "type": "video",
      "provider": "youtube",
      "videoId": "EXAMPLE1234",
      "title": "Work through a subnetting example",
      "instructor": "Example instructor",
      "startSeconds": 120,
      "endSeconds": 480
    }
  ]
}
```

- Proposed limits per objective are 32 entries, 64 characters per stable slug, 160 per plain text title and 100 per instructor. Reject blank labels, control or directional override characters, repeated IDs, duplicate clip ranges and unknown executable fields. Require an 11-character video ID from `[A-Za-z0-9_-]`. Optional times are safe whole seconds, beginning at zero or later, with the end strictly after the start. Verify real duration during review. End time is absolute. [YouTube documents both parameters](https://developers.google.com/youtube/player_parameters).
- Treat every imported entry as untrusted. Reject malformed resources before installing or replacing a pack and identify the exact exam, objective and field. Preserve the prior pack on failure. Fail validation in CI for invalid bundled resources. For a well-formed link that later breaks, keep the lesson usable.
- Use a tuple of pack ID, exam code, objective ID and resource ID for local state. Also compare provider, video ID and time range before restoring state. Keep marks across title edits and reordering. Changing the clip starts fresh. Never transfer video state on an exam mastery crosswalk alone.
- Keep authored resources inside the existing pack JSON. Add separate local records for personal marks in [SQLite](../packages/storage/src/sqlite.ts) and [memory](../packages/storage/src/memory.ts), with migration, snapshot and deletion tests. Exclude marks and consent from shared packs, tutor prompts, logs and exports intended for others. Provide clear-history and delete-with-pack behavior. A failed save must leave the lesson usable and the mark visibly unsaved.
### Bundle compatibility

**Reproduced on v0.7.0.** An in-memory A+ v1 bundle passed CLI verification. After adding one objective resource and recomputing its valid SHA-256 digest, the [CLI verifier](../tools/packgen/src/bundle.ts) returned a checksum mismatch. The current pack parser accepted the same payload but discarded the field. The [desktop importer](../apps/desktop/src/LibraryView.tsx) checks the digest before parsing, while the CLI checks it after parsing. This creates a silent data loss risk on re-export.

Use an explicit `kenning.kpack.v2` envelope for resource-bearing bundles. Publish a minimum reader version. Continue to read v1 unchanged and offer a deliberate resource-free v1 export with a warning. Both v2 readers should verify the same serialized payload before schema transformations, validate manifest identity and counts, then validate the full content before installation. Reject unsupported bundle versions clearly. Test round trips both ways. A checksum does not establish who authored a pack. Plain JSON lacks this version guard, so label it as an authoring format and warn about older readers.

## Desktop isolation and privacy

**The highest-risk test is a real remote player inside the installed app.** The [current CSP](../apps/desktop/src-tauri/tauri.conf.json) defaults to local content and the [main window](../apps/desktop/src-tauri/capabilities/default.json) has database privileges. The app also registers native commands. Verify the following before enabling inline playback.

- Prototype an official embed in an isolated playback context. Keep third-party scripts out of the privileged app document. If using a frame, restrict `frame-src` to the exact player origin and grant only necessary media permissions. If using a dedicated WebView, give it a distinct identity and no privileged capabilities. Verify native commands are inaccessible in either case. [Tauri's capability documentation](https://v2.tauri.app/security/capabilities/) explains command scoping and overlapping permissions.
- Construct embed and watch URLs from validated IDs and integer times in trusted code. Reject arbitrary URLs, HTML, iframe options, redirects and custom schemes in resource configuration. Render labels as plain text. Restrict external opening to explicit user actions and validated HTTPS destinations. Revalidate at the native boundary. Keep remote navigation, downloads and popups out of the app shell. Respect required YouTube links. Test the default browser handoff.
- Validate [desktop client identification](https://developers.google.com/youtube/terms/required-minimum-functionality) on both native engines. Use the registered app identity for the player request only. Never spoof a site or override headers globally. Exercise [errors 100, 101, 150 and 153](https://developers.google.com/youtube/iframe_api_reference) when observable. Plain frames cannot reliably report playback success. If using a bridge, verify exact origin, source window, message schema and active session. Drop late events and remove listeners, timers and player instances on exit.
- No provider requests during startup, import, list display, hover or opening Read. No remote thumbnails, preconnects or background link checks. Require an explicit video click before connecting, and explicit acceptance of YouTube's terms and privacy disclosure before enabling one-click loading. Do not send notes, answers, local IDs or study history. Stop the player immediately when online resources are disabled. [YouTube's policies](https://developers.google.com/youtube/terms/developer-policies) cover disclosure, acceptance, data retention and playback. Review applicability to the distributed app before rollout. Keep consent versioned and revocable. Use [a WebView for desktop embedding](https://support.google.com/youtube/answer/171780?hl=en). Avoid promising website-only privacy features in the app.
- Update [AI & privacy](../apps/desktop/src/SettingsView.tsx), onboarding and README together. Scope “Nothing leaves this computer” to AI activity where appropriate. Show online-video status separately. No-AI mode continues to block AI. Users can independently disable online resources. Explain that YouTube may receive IP, video choice, player events and cookies when loaded, including before Play. Clearing local marks cannot clear YouTube's records.

## Content review

Use exam version and topic meaning together. Kenning currently has 116 objectives with written lessons. Assign each a primary recommendation, supplementary clips or a documented gap. Keep reviewer, checked date, source link, chapter bounds, caption status, topic rationale and embedding outcome in an editorial record outside the runtime pack.

| Pack | Objectives | Pilot check |
| --- | ---: | --- |
| [A+ Core 1](https://www.professormesser.com/free-a-plus-training/220-1201/220-1201-video/220-1201-training-course/) | 27 | 220-1201 3.4 separates storage and RAID. Test two videos in one lesson. |
| [A+ Core 2](https://www.professormesser.com/free-a-plus-training/220-1202/220-1202-video/220-1202-training-course/) | 36 | 220-1202 1.9 includes multiple Linux lessons. Test ordering and repeated objective IDs across cores. |
| [Network+](https://www.professormesser.com/network-plus/n10-009/n10-009-video/n10-009-training-course/) | 25 | Kenning 3.1 covers monitoring under Messer 3.2. Review all of 1.6–1.7 and 3.1–3.4 by topic. |
| [Security+](https://www.professormesser.com/security-plus/sy0-701/sy0-701-video/sy0-701-comptia-security-plus-course/) | 28 | SY0-701 1.2 spans several concepts. Test long lists and partial coverage. |

[Professor Messer's teaching FAQ](https://www.professormesser.com/about/) invites YouTube embeds or direct site links and asks instructors to reach out. Confirm applicability to Kenning's distribution before public release. Review other instructors independently. Keep third-party media outside the pack license. Check links before release and when reported broken. Replace or remove broken recommendations in versioned pack updates.

## Delivery sequence

| Stage | Deliverable and exit condition |
| --- | --- |
| 0 · Feasibility | One real clip and a blocked case on each packaged platform. Record identity, isolation, fullscreen, keyboard, network and minimum-window results. Decide inline eligibility per platform. |
| 1 · Pack support | Schema, CLI, round trips, migrations and old-reader compatibility fixtures pass. No changes to learning outcomes. |
| 2 · Learn pilot | One reviewed objective per exam plus empty, malformed and long-list fixtures. Privacy controls, local marks, external fallback and the [QA gates](learn-resources-qa.md) pass. |
| 3 · Catalog | Complete 116 review outcomes, verify actual coverage separately from gaps, update documentation and run a limited desktop release. A local release flag can disable embedding while retaining validated external actions. A second off state disables all online actions. |
| 4 · Extensions | Add local personal links for imported notes and decks, then preferences and explicit bookmarks. Keep user additions separate from installed pack updates. Evaluate automatic resume only after player API, retention and consent review. |
| 5 · Optional discovery | Separate design review for opt-in search, query preview, quotas, credentials, data expiry and source quality. Never upload imported documents automatically. Give each non-YouTube host the same isolation and accessibility review. |

Release owners should estimate catalog review separately from player engineering after the pilot. Record actual effort, failed matches and platform workarounds. The earlier rough estimate did not cover this expanded scope.
