<p align="center">
  <a href="https://github.com/bubb4rd/kenning">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/brand/kenning-gradient-on-dark.png">
      <source media="(prefers-color-scheme: light)" srcset="docs/brand/kenning-gradient-on-light.png">
      <img src="docs/brand/kenning-gradient-on-dark.png" alt="Kenning" width="128" height="128">
    </picture>
  </a>
</p>

<h1 align="center">Kenning</h1>

<p align="center">
  <a href="https://github.com/bubb4rd/kenning/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/bubb4rd/kenning/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS and Windows" src="https://img.shields.io/badge/macOS_%C2%B7_Windows-desktop-191919?logo=apple&logoColor=white">
  <img alt="Offline-first" src="https://img.shields.io/badge/Offline--first-local_SQLite-9309fe">
  <img alt="Tauri 2 and React 19" src="https://img.shields.io/badge/Tauri_2-React_19-7c3aed?logo=tauri&logoColor=white">
  <a href="#license"><img alt="License: MIT and CC BY-SA 4.0" src="https://img.shields.io/badge/License-MIT_%2B_CC_BY--SA_4.0-53534d"></a>
</p>

<p align="center">Practice IT certification exams the way they're actually set: performance-based questions, timed simulations, and a readiness estimate you can trust.</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#screens">Screens</a> ·
  <a href="#packs">Packs</a> ·
  <a href="#privacy-and-ai">Privacy &amp; AI</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="#pack-cli">Pack CLI</a> ·
  <a href="#faq">FAQ</a>
</p>

<p align="center"><img src="docs/assets/practice.png" alt="Kenning's Practice screen on a Security+ firewall PBQ: the scenario asks for HTTPS from anywhere and SSH only from the admin subnet to a DMZ web server, two allow rules are filled in, and the question queue sits on the right"></p>

Flashcards teach recall. Certification exams test application: pick the right control for a scenario, write firewall rules, read a log, put incident response in order. Kenning drills those formats directly. Every choice explains why it is right or wrong, practice adapts to how well you know each objective and how much it weighs on the exam, and everything runs locally on your machine with no account.

> [!NOTE]
> Kenning is an independent open-source project and is not affiliated with or endorsed by CompTIA. Every curated question is original, written against the public exam objectives. No brain dumps, ever.

## Install

Download an installer from [Releases](https://github.com/bubb4rd/kenning/releases) or [build from source](#build-from-source):

- **macOS** (Apple Silicon & Intel, macOS 12+): download `Kenning_<version>_universal.dmg`, open it, and drag **Kenning** to Applications. Release builds are signed with a Developer ID and notarized by Apple.
- **Windows** (64-bit): download `Kenning_<version>_x64-setup.exe` (NSIS) or the `.msi` installer. It installs for your user account.
- **Content packs**: versioned `.kpack` bundles and `SHA256SUMS.txt` are published alongside each release and can be imported directly in **Packs**.

<details>
<summary><b>Verify a download</b></summary>

Keep the downloaded `.kpack` bundles and `SHA256SUMS.txt` in the same folder, then check their hashes:

```sh
# macOS / Linux
shasum -a 256 -c SHA256SUMS.txt
```

```powershell
# Windows (PowerShell)
Get-FileHash .\secplus-sy0-701.kpack -Algorithm SHA256
```

On macOS, you can also verify Gatekeeper and notarization on the installed app:

```sh
spctl --assess --type execute --verbose=4 /Applications/Kenning.app
```

</details>

<details>
<summary><b>Updating</b></summary>

Signed desktop releases support in-app updates via **AI & privacy → Check for updates**. Kenning only installs updates signed with the project's release key, and your local SQLite study history stays intact across upgrades. You can also download the newest installer from [Releases](https://github.com/bubb4rd/kenning/releases) at any time.

</details>

## Screens

Each screen has one job.

| Screen | Its job |
|---|---|
| **Today** | Tell you what to study next: due reviews first, then the objective costing you the most exam points. Opens here. |
| **Mastery** | See whether you'd pass today and which domain is costing you the most points. |
| **Learn** | Take one objective from first read to an applied question, then move on. Opens on the objective you haven't started, or your weakest. |
| **Practice** | Answer the next question and know what's left. Immediate grading with a reason for every choice. |
| **Drill** | Rep one weak spot fast: one PBQ format or one objective, with a fresh variant every rep. |
| **Review** | Clear today's due cards. FSRS brings back what you miss within a day and spaces out what you know. |
| **Exam** | Sit a full timed simulation, PBQs first, then see your estimated score by domain against the pass mark. |
| **Explain** | Explain an objective from memory, see which key terms you used, and check it against the facts. |
| **Packs** | Switch certifications, import or export verified `.kpack` bundles, or turn your own study files into questions. |
| **Author** | Write a question with a live learner preview that flags anything still missing. |
| **AI & privacy** | Check AI routing, manage online videos, toggle No-AI mode, connect an optional tutor, or check for updates. |

<kbd>⌘</kbd><kbd>K</kbd> (<kbd>Ctrl</kbd><kbd>K</kbd> on Windows) opens search and jump, <kbd>⌘</kbd><kbd>\</kbd> toggles the sidebar, <kbd>⌘</kbd><kbd>1</kbd>–<kbd>⌘</kbd><kbd>0</kbd> switches screens in sidebar order, <kbd>⌘</kbd><kbd>,</kbd> opens AI & privacy, and <kbd>⌘</kbd><kbd>[</kbd> / <kbd>⌘</kbd><kbd>]</kbd> go back and forward. Kenning reopens on the pack and exam you last studied.

While answering, <kbd>A</kbd>–<kbd>H</kbd> or <kbd>1</kbd>–<kbd>8</kbd> pick a choice, <kbd>T</kbd> / <kbd>F</kbd> answer true or false, <kbd>Space</kbd> flips a flashcard, and <kbd>Enter</kbd> checks the answer and then moves to the next question. In an exam simulation the same keys answer, <kbd>Enter</kbd> or <kbd>N</kbd> goes to the next question, <kbd>P</kbd> goes back, and <kbd>M</kbd> flags it for review.

<table>
  <tr>
    <td colspan="2"><img src="docs/assets/today.png" alt="Today screen showing the next step, clear 70 due review cards, with the weakest objective and a simulation queued after it, beside an estimated score against the pass mark and two weeks of daily answers"></td>
  </tr>
  <tr>
    <td colspan="2"><b>Today.</b> The next thing to study, your estimated score, and the last two weeks.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/assets/mastery.png" alt="Mastery screen showing an estimated exam score gauge against the pass mark, domain mastery bars against a target line, and the weakest domain highlighted to fix first"></td>
    <td width="50%"><img src="docs/assets/learn.png" alt="Learn screen showing exam objectives grouped by domain with mastery bars on the left and a focused objective lesson on the right"></td>
  </tr>
  <tr>
    <td><b>Mastery.</b> One estimated score, and the domain costing you the most points.</td>
    <td><b>Learn.</b> Every objective and how well you know it, one lesson at a time.</td>
  </tr>
  <tr>
    <td><img src="docs/assets/review.png" alt="Review screen showing a spaced-repetition progress bar, plain-language card history, and a scenario-based multiple-choice question"></td>
    <td><img src="docs/assets/exam.png" alt="Exam simulation screen showing length, source filter, strict mode toggle, and past simulations scored against the pass line"></td>
  </tr>
  <tr>
    <td><b>Review.</b> Today's FSRS queue with progress and plain-language card history.</td>
    <td><b>Exam.</b> Timed simulations, PBQs first, each scored against the pass line.</td>
  </tr>
</table>

### Question formats

Standard formats — multiple choice, multiple response, true/false, flashcards, short answer, matching, and ordering — alongside six interactive performance-based questions (PBQs):

- **Firewall rules**: write an ordered rule set, graded by sending test packets through it.
- **Configuration panel**: set the right options on a device or service.
- **Log analysis**: inspect realistic logs and diagnose what happened.
- **Topology**: place devices and controls in a network diagram.
- **Terminal**: run commands in a simulated shell to investigate, then answer.
- **Hotspot**: mark the right parts of an exhibit.

Missed PBQs return as fresh variants with new subnets, shuffled choices, or re-rolled values so you learn the skill rather than memorizing a single answer.

## Packs

Kenning ships with curated CompTIA exam packs that continue to grow across releases:

| Pack | Exam codes | Source |
|---|---|---|
| **CompTIA Security+** | `SY0-701` | [`packs/secplus-701/`](packs/secplus-701/pack.json) |
| **CompTIA A+** | `220-1201` (Core 1) · `220-1202` (Core 2) | [`packs/aplus/`](packs/aplus/pack.json) |
| **CompTIA Network+** | `N10-009` | [`packs/netplus-009/`](packs/netplus-009/pack.json) |

Run `pnpm packgen stats <pack.json>` (or check the release notes) for current item, objective, and PBQ counts.

A pack is purely declarative content: an exam blueprint (question count, time limit, scoring scale, domain weights), objectives, and items. Adding a new certification requires no app code. Every item carries its provenance — Kenning curated, your own notes, AI-generated, or AI-generated and reviewed by a person — and practice and simulations can be filtered by source. Shared `.kpack` bundles are verified against their SHA-256 digest before install.

### Study from your own material

Import **PDF** (`.pdf`), **Word** (`.docx`), **PowerPoint** (`.pptx`), **Anki** (`.apkg`), **Markdown** (`.md`), or **CSV / Quizlet** (`.csv`, `.tsv`) files directly in **Packs**. Headings, tables, lists, numbered steps, and `==cloze==` marks become practice items with page or slide citations right on your machine — completely offline, with no AI involved.

## Videos in Learn

In **Learn → Read**, expand **Videos** and select a title. Choose **Load from YouTube** to watch in Learn on supported systems or **Open on YouTube** for the browser. The macOS pilot uses an isolated player within the app. Windows currently opens the browser. Browser preview uses an inline frame. Small windows offer a browser fallback.

**Save** flags a lesson in the syllabus. **Mark watched** is optional. Neither action changes mastery, reading progress or grades. Personal marks stay on the device and in personal study backups. Shared packs contain only the resource references. Under **Settings → Privacy & data**, turn off online videos independently of AI or clear saved and watched marks.

The [catalog](docs/learn-video-sources.csv) links to third-party lessons from Professor Messer. Videos belong to their respective creators. Availability, advertising and captions depend on YouTube and the creator. Kenning does not download or distribute the videos.

Packs with video resources use the v2 bundle format. Use **Export v1 without videos** or `pnpm packgen bundle packs/aplus/pack.json --legacy --out aplus-legacy.kpack` for older readers, including v0.7.0. Older JSON readers may discard video references. See the [pack authoring and review notes](docs/learn-resources.md).

## Privacy and AI

```mermaid
flowchart LR
  subgraph local["Your machine"]
    direction TB
    db["Study history (SQLite)"] --> app(("Kenning"))
    packs["Curated & personal packs<br>.kpack · PDF · DOCX · PPTX · Anki"] --> app
    localai["Local models<br>Ollama · LM Studio"] -.->|optional| app
  end
  app -.->|opt-in API key in OS keychain| cloud["Cloud AI APIs"]
  app -.->|opt-in, tools disabled| cli["Claude / Codex CLI · ACP"]
  app -.->|manual update check| gh["GitHub Releases"]
  app -.->|explicit video selection and load| yt["YouTube"]
```

Written lessons, practice, PBQs, timed simulations, review, mastery and document import work offline. Expanding a video list is local. Loading the player or opening an external link contacts a third party. YouTube can receive your IP address and video selection before you press Play, use cookies and collect playback activity. Kenning does not pass answers, notes, prompts or grades to the player. See [YouTube Terms](https://www.youtube.com/t/terms) and [Google Privacy Policy](https://policies.google.com/privacy). Clearing marks in Kenning does not remove activity from YouTube.

- **No-AI mode**: a hard policy guard that blocks every AI network request and CLI invocation app-wide.
- **Bring your own provider** (when you want a tutor or AI grading): local models (**Ollama**, **LM Studio**), API keys (**Anthropic**, **OpenAI**, **Google Gemini**, **OpenRouter**, **Meta**), opt-in **Claude Code** or **Codex** CLI bridges, or an **ACP** agent.
- **Credentials stay protected**: desktop builds keep API keys in your OS keychain (macOS Keychain or Windows Credential Manager), never in a plaintext file.
- **Sandboxed CLI & ACP bridges**: opt-in bridges launch in an empty temporary folder with their tools turned off. Kenning never reads your login.
- **No account, no telemetry**: your progress lives in a local SQLite database on your machine.

<p align="center"><img src="docs/assets/privacy.png" width="760" alt="AI & privacy screen showing Nothing leaves this computer, a No-AI mode switch, and local Ollama and LM Studio provider settings"></p>

## Build from source

Requires Node 20.19+, pnpm 9, and stable Rust.

```sh
pnpm install
pnpm tauri dev       # desktop app with local SQLite and OS keychain
```

To work on the UI in a browser without Rust:

```sh
pnpm dev             # http://localhost:1420 (progress kept in localStorage)
```

Open `http://localhost:1420/?demo#/mastery` in dev builds to load sample study history. Every screen has a hash route (`#/learn`, `#/practice`, `#/review`, `#/exam`, `#/mastery`, and so on).

```sh
pnpm test            # core, storage (SQLite + memory), AI policy, and packgen
pnpm typecheck
```

Desktop releases, macOS notarization, Windows signing, and updater metadata are driven by [`.github/workflows/release.yml`](.github/workflows/release.yml) and version-checked with `pnpm release:check` / `pnpm release:bump`. See [`docs/releasing.md`](docs/releasing.md) for the full release runbook.

<details>
<summary><b>Repository layout</b></summary>

```text
apps/desktop          Tauri 2 shell and React desktop app
packages/core         item schemas, graders, PBQ engines, FSRS, mastery, exam simulation, local parsers
packages/storage      Repository interface, SQLite migrations and adapter, localStorage fallback
packages/ai           provider layer: local models, API keys, CLI/ACP bridges, No-AI policy guard
packages/ui           question renderers, PBQ editors, exam score report, design tokens
tools/packgen         pack CLI: validate, stats, eval, review, generate, bundle, verify-bundle
packs/                curated exam content packs
scripts/              release version sync and build utilities
docs/                 product plan, releasing guide, screenshots, and brand assets
```

</details>

## Pack CLI

`packgen` validates, evaluates, reviews, generates, and bundles content packs.

```sh
pnpm packgen validate packs/secplus-701/pack.json
pnpm packgen stats packs/secplus-701/pack.json
pnpm packgen eval packs/secplus-701/pack.json --static-only --strict
pnpm packgen review packs/secplus-701/pack.json
pnpm packgen generate packs/secplus-701/pack.json --objective 4.5 --type mcq.single --verify
pnpm packgen bundle packs/secplus-701/pack.json --out dist/secplus-sy0-701.kpack
pnpm packgen verify-bundle dist/secplus-sy0-701.kpack
```

- `eval` runs CI-enforced static checks (`--static-only --strict`), plus optional citation URL verification (`--check-urls`) and cross-family blind solving (`--solve`).
- `--verify` during `generate` has a model solve each candidate question without seeing the answer key and drops any where it disagrees.

## Content rules and contributing

- **No real exam questions.** Every curated item is original and written against the public exam objectives. See [`CONTRIBUTING.md`](CONTRIBUTING.md).
- **Every item carries provenance** (`origin` + `method`), surfaced in the UI. No item may claim CompTIA as its origin.
- **AI-generated items stay marked** as `ai_generated` until a human reviews them and promotes them to `ai_generated_reviewed`.
- **Every choice explains itself.** Both right and wrong answers carry a `why`.

## FAQ

<details>
<summary><b>Do I need an AI subscription or API key to use Kenning?</b></summary>

No. Curated packs, practice, all six PBQ types, timed exam simulations, FSRS spaced repetition, mastery tracking, and offline document/notes import all work without AI or an internet connection. Turn on **No-AI mode** in **AI & privacy** to guarantee zero AI calls anywhere in the app.

</details>

<details>
<summary><b>Are these real CompTIA exam questions?</b></summary>

No. Kenning strictly forbids brain dumps and leaked material. Every curated item is written from scratch against the public exam objectives, with verifiable citations and visible provenance tags.

</details>

<details>
<summary><b>Can I add another certification or study my own notes?</b></summary>

Yes. Drop PDF, Word, PowerPoint, Anki `.apkg`, Markdown, or CSV/Quizlet files into **Packs** to generate local practice items with citations, or create a standalone `.kpack` bundle for any exam blueprint without changing app code.

</details>

<details>
<summary><b>Where is my study data stored?</b></summary>

In a local SQLite database on your machine (or `localStorage` when running the browser dev preview). There is no account, server, or telemetry.

</details>

---

**Documentation:** [Product plan](docs/product-plan.md) · [Releasing](docs/releasing.md) · [Brand assets](docs/brand/README.md) · [Contributing](CONTRIBUTING.md)

## License

App code (`apps/`, `packages/`, `tools/`) is licensed under [MIT](LICENSE). Curated pack content in `packs/` is licensed under [CC BY-SA 4.0](packs/LICENSE).

CompTIA, Security+, A+, and Network+ are trademarks of CompTIA, Inc. Kenning is an independent project and is not affiliated with or endorsed by CompTIA.
