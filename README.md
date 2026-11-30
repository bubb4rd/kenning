<p align="center">
  <a href="https://github.com/bubb4rd/kenning"><img src="apps/desktop/src-tauri/icons/128x128@2x.png" alt="Kenning" width="112" height="112"></a>
</p>

<h1 align="center">Kenning</h1>

<p align="center">
  <a href="https://github.com/bubb4rd/kenning/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/bubb4rd/kenning/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Tauri 2 + React" src="https://img.shields.io/badge/Tauri_2-React_19-2563eb?logo=tauri&logoColor=white">
  <img alt="macOS and Windows" src="https://img.shields.io/badge/macOS_%C2%B7_Windows-desktop-141413?logo=apple">
  <img alt="Works offline" src="https://img.shields.io/badge/Works-offline-0b7a50">
  <a href="LICENSE"><img alt="License: MIT and CC BY-SA 4.0" src="https://img.shields.io/badge/License-MIT_%2B_CC_BY--SA-53534d"></a>
</p>

<p align="center">Practice CompTIA exams the way they're actually set: performance-based questions, timed simulations, and a readiness estimate you can trust.</p>

<p align="center">
  <a href="#what-you-do-in-it">Screens</a> ·
  <a href="#packs">Packs</a> ·
  <a href="#ai-and-privacy">AI &amp; privacy</a> ·
  <a href="#build-from-source">Build</a> ·
  <a href="#pack-cli">Pack CLI</a> ·
  <a href="#content-rules">Content rules</a>
</p>

<p align="center"><img src="docs/assets/practice.png" alt="Kenning's Practice screen on a Security+ firewall PBQ: the scenario asks for HTTPS from anywhere and SSH only from the admin subnet to a DMZ web server, two allow rules are filled in, and the question queue on the right shows each question's opening line with 54 of 116 solved"></p>

Flashcards teach recall. Certification exams test application: pick the right control for a scenario, write firewall rules, read a log, put incident response in order. Kenning drills those formats directly. Every question explains why each wrong answer is wrong, practice is scheduled by how well you know an objective and how much it weighs on the exam, and it all runs on your machine with no account.

> [!NOTE]
> Kenning is early (0.1) and not affiliated with or endorsed by CompTIA. Every question is original, written against the public exam objectives. No brain dumps, ever.

## What you do in it

Each screen has one job.

| Screen | Its job |
|---|---|
| **Learn** | Take one objective from first read to an applied question, then move on. Opens on the objective you haven't started, or your weakest. |
| **Practice** | Answer the next question and know what's left. Immediate grading with a reason for every choice. |
| **Drill** | Rep one weak spot fast: one PBQ format or one objective, with a fresh variant every rep. |
| **Review** | Clear today's due cards. FSRS brings back what you miss within a day and spaces out what you know. |
| **Exam** | Sit a full timed simulation, PBQs first, then see your estimated score by domain against the pass mark. |
| **Explain** | Explain an objective from memory and see which key terms you used, then check it against the facts. |
| **Mastery** | See whether you'd pass today and which domain to fix first. |
| **Packs** | Switch certification, import a shared `.kpack`, or turn your own notes into questions. |
| **Author** | Write a question with a live learner preview that tells you what's still missing. |
| **AI & privacy** | See at a glance whether anything leaves your computer, and connect a tutor only if you want one. |

<table>
  <tr>
    <td width="50%"><img src="docs/assets/mastery.png" alt="Mastery: an estimated 595 on a gauge with the 750 pass mark, domain bars against a 75% target, and Security Operations marked fix first at 40%"></td>
    <td width="50%"><img src="docs/assets/learn.png" alt="Learn: objectives grouped by domain with mastery bars on the left, and the 4.1 lesson on securing computing resources with its key concepts on the right"></td>
  </tr>
  <tr>
    <td><b>Mastery.</b> One estimated score, and the domain costing you the most points.</td>
    <td><b>Learn.</b> Every objective and how well you know it, one lesson at a time.</td>
  </tr>
  <tr>
    <td><img src="docs/assets/review.png" alt="Review: a progress bar through 70 due cards, the card's history in plain words, and a multiple-choice question on a race condition"></td>
    <td><img src="docs/assets/exam.png" alt="Exam simulation: length and source settings, strict mode, and a past simulation scoring 600 against a pass line at 750"></td>
  </tr>
  <tr>
    <td><b>Review.</b> Today's queue with progress, and what each card's history means.</td>
    <td><b>Exam.</b> Full-length simulations, each scored against the pass line.</td>
  </tr>
</table>

### Question formats

Multiple choice, multiple response, true/false, flashcards, short answer, matching and ordering, plus six interactive PBQs:

- **Firewall rules**: write an ordered rule set, graded by sending test packets through it.
- **Configuration panel**: set the right options on a device or service.
- **Log analysis**: read realistic logs and say what happened.
- **Topology**: place devices and controls in a network diagram.
- **Terminal**: run commands in a simulated shell to investigate, then answer.
- **Hotspot**: mark the right parts of an exhibit.

Missed PBQs come back as variants with new subnets, shuffled choices or re-rolled values, so you learn the skill instead of the answer.

## Packs

| Pack | Exams | Questions | PBQs |
|---|---|---|---|
| CompTIA Security+ | SY0-701 (28 objectives) | 300 | 26 |
| CompTIA A+ | 220-1201 Core 1, 220-1202 Core 2 | 66 | 10 |
| CompTIA Network+ | N10-009 (17 objectives) | 55 | 9 |

A pack is content only: a blueprint (question count, time, scoring, domain weights), objectives and items. Adding an exam needs no code. Every item shows where it came from (Kenning curated, your own notes, AI-generated, or AI-generated and reviewed by a person), and you can filter practice and simulations by source.

Your own material works too. Import PDFs, Word (`.docx`) handouts, PowerPoint (`.pptx`) slide decks, Anki (`.apkg`) decks, Markdown notes, or CSV/Quizlet exports in **Packs** — headings, tables, lists, numbered steps, and `==cloze==` marks become questions with page or slide citations on your machine, with no AI involved. Packs are shared as `.kpack` files, checked against their SHA-256 before install.

## AI and privacy

Everything except the optional tutor works offline: curated packs, practice, simulations, review, mastery and notes-to-questions.

- **No-AI mode** guarantees zero AI network or CLI calls anywhere in the app.
- **Bring your own provider** when you want a tutor or AI grading: local models (Ollama, LM Studio), API keys (Anthropic, OpenAI, Google Gemini, OpenRouter, Meta), your own signed-in Claude Code or Codex CLI, or an ACP agent.
- **Keys stay in your OS keychain** (macOS Keychain or Windows Credential Manager), never in a file.
- **CLI bridges are opt-in** and run in an empty temp folder with their tools turned off. Kenning never sees your login.
- **Your progress lives in a local SQLite file.** There's no account and no server.

<p align="center"><img src="docs/assets/privacy.png" width="760" alt="AI & privacy: Nothing leaves this computer, a No-AI mode switch, and local model providers that aren't running"></p>

## Build from source & releases

Desktop installers (signed & notarized macOS universal `.dmg`, Windows `.exe`/`.msi`, Tauri updater metadata, and `.kpack` bundles) are built by [`.github/workflows/release.yml`](.github/workflows/release.yml) on `v*` tags — see [docs/releasing.md](docs/releasing.md) for signing setup and verification.

To build from source, you need Node 20.19+, pnpm 9 and stable Rust:

```sh
pnpm install
pnpm tauri dev       # the desktop app, with local SQLite
```

To work on the UI in a browser:

```sh
pnpm dev             # http://localhost:1420, progress kept in localStorage
```

Open `http://localhost:1420/?demo#/mastery` to load three weeks of sample study history (dev builds only). Every screen has an address: `#/learn`, `#/practice`, `#/review`, and so on.

```sh
pnpm test            # core, storage (SQLite + memory), AI policy and packgen
pnpm typecheck
```

<details>
<summary><b>Repository layout</b></summary>

```
apps/desktop          Tauri 2 shell and the React app
packages/core         item schemas, graders, PBQ engines, FSRS, mastery, exam simulation, notes-to-questions rules
packages/storage      Repository interface, SQLite migrations and adapter, localStorage fallback
packages/ai           provider layer: API keys, local models, CLI bridges, No-AI policy guard
packages/ui           question renderers, PBQ editors, exam score report, design tokens
tools/packgen         pack CLI: validate, review, generate, bundle
packs/                Security+, A+ and Network+ content packs
docs/product-plan.md  the plan behind all of it
```

</details>

## Pack CLI

`packgen` validates, reviews, generates and bundles packs.

```sh
pnpm packgen validate packs/secplus-701/pack.json
pnpm packgen review packs/secplus-701/pack.json
pnpm packgen generate packs/secplus-701/pack.json --objective 4.5 --type mcq.single --verify
pnpm packgen bundle packs/secplus-701/pack.json --out dist/secplus-sy0-701.kpack
```

`--verify` has the model solve each new question again without the answer key, and drops any where it disagrees.

## Content rules

- **No real exam questions.** Items are original and written against the public objectives. See [CONTRIBUTING.md](CONTRIBUTING.md).
- **Every item carries provenance** (`origin` + `method`), and the app shows it. No item may claim CompTIA as its origin.
- **AI-generated items stay marked** as `ai_generated` until a person reviews them; then they become `ai_generated_reviewed`.
- **Every choice explains itself.** Right and wrong answers each carry a `why`.

## License

App code is [MIT](LICENSE). Pack content in `packs/` is [CC BY-SA 4.0](packs/LICENSE).

CompTIA, Security+, A+ and Network+ are trademarks of CompTIA, Inc. Kenning is not affiliated with or endorsed by CompTIA.
