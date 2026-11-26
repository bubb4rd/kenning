# Kenning: Product Plan (v0 draft)

> *Kenning*: an Old Norse poetic device that describes a thing by what it does or relates to ("whale-road" = sea). It fits a tool that teaches you to recognize a concept from every angle, not just its flashcard definition.

## 1. The problem

Flashcards teach **recall** ("What port is LDAPS?"). Exams like CompTIA Security+ test **application**: given a scenario, pick the best control, configure a firewall, read a log, put incident-response steps in order. Most students pass flashcard decks and still fail because:

- They never practice the **formats** the exam uses, especially performance-based questions (PBQs).
- They don't know **which objectives** they're weak on, so they study evenly instead of where it matters.
- Practice-question banks are static. After one pass, you've memorized the answers, not the material.
- Explanations say *why the right answer is right* but rarely *why each wrong answer is wrong*, which is where the learning happens.

## 2. Product thesis

Kenning models a course as a **map of objectives and concepts**. From that map it **generates practice in any format**: recall cards, scenario MCQs, multi-select questions and interactive PBQs. It then **schedules practice by mastery and exam weight**, so every session targets what will move your score most.

One knowledge model, many ways to practice it.

## 3. Who it's for

| Segment | Need | Priority |
|---|---|---|
| **Me: Security+ candidate** | Realistic exam simulation, PBQ practice, readiness signal | **First user. Drives the MVP** |
| **Friends on other CompTIA exams** (A+ first, then Network+, CySA+) | Same engine, a different exam pack | **Early.** The pack system must be generic from day one |
| **Friends with schoolwork** | Turn their own notes and slides into practice | **Early.** Uploads ship in Phase 2, not later |
| Instructors / bootcamps | Assign practice, see class weak spots | Later / maybe |

Build for Security+ first, because it's the content I need. But nothing in the engine may be Security+-specific. Security+ is just the first **Course Pack**. A second CompTIA pack should be content-only work (blueprint + objectives + items), with no code changes.

## 4. Core concepts (the domain model)

```
Course Pack (e.g. "CompTIA Security+ SY0-701")
 ├─ Exam Blueprint    : format rules (question count, time, scoring, item-type mix, domain weights)
 ├─ Domain            : "4.0 Security Operations" (28%)
 │   └─ Objective     : "4.5 Given a scenario, modify enterprise capabilities to enhance security"
 │       └─ Concept   : "Firewall rules", "Implicit deny", "ACL ordering"
 │           ├─ Facts       : atomic, card-able ("Rules are evaluated top-down; first match wins")
 │           ├─ Procedures  : ordered steps ("Incident response: Preparation → Detection → ...")
 │           └─ Scenarios   : situations that call for the concept
 └─ Item Bank         : generated + curated items, each tagged to ≥1 objective/concept
```

**Items are data, not code.** Every question, from a T/F to a firewall PBQ, is a JSON document conforming to an item-type schema. One renderer per item type. This makes items:
- generatable by AI (it outputs structured JSON, which is then validated),
- gradable deterministically,
- versionable, reviewable and reportable.

### 4a. Provenance: every piece of content says where it came from

Each item, fact and source chunk carries a provenance record. The UI always shows it as a badge, and every practice mode can filter on it ("only Kenning Curated", "only my notes").

| Badge | Meaning | Examples |
|---|---|---|
| **CompTIA Exam Objectives** | The official public objective list for an exam version. Used for the course *structure* only | "CompTIA Security+ SY0-701 Objectives, 4.5" |
| **Kenning Curated** | Written or reviewed by Kenning (me, for now) | Seed MCQs, PBQs, concept facts in the Security+ pack |
| **Personal Upload** | Comes from the user's own files. Shows the file name, plus publisher/title if the user enters it | "Personal Upload · Ch. 4 Lecture Notes.pdf", "Personal Upload · CompTIA Official Study Guide (user-provided)" |
| **Shared by \<friend\>** *(later)* | A pack or deck a friend shared | "Shared by Sam · BIO 201 Midterm" |

A second axis records **how** the item was made, shown as a smaller tag:
- `Human-authored`
- `AI-generated`, with a link to the source chunk(s) it was grounded in
- `AI-generated · reviewed`, meaning AI-generated and then approved by a curator
- `Rule-generated`: made by a deterministic generator in No-AI mode (§10b)

**Rule:** the "CompTIA" badge appears only on content CompTIA actually published: the objectives, and the exam format facts in the blueprint. Kenning-written questions about CompTIA objectives are **Kenning Curated**, never "CompTIA". Labeling them CompTIA would misrepresent who wrote them and run into trademark problems. If a user uploads a CompTIA-published book, it's still a **Personal Upload**, with the title noted.

Provenance record (stored on every item, fact and chunk):

```json
{
  "origin": "kenning_curated | personal_upload | comptia_objectives | shared",
  "sourceRef": { "title": "Ch. 4 Lecture Notes.pdf", "publisher": null, "page": 12, "chunkIds": ["..."] },
  "method": "human | ai_generated | ai_generated_reviewed | rule_generated",
  "provider": "anthropic-api | openai-api | ollama | ... | null",
  "packVersion": "secplus-sy0-701@0.3.0",
  "createdAt": "2026-11-26T00:00:00Z"
}
```

## 5. Practice formats

### 5a. Standard items

| Type | Use | Exam-sim eligible? |
|---|---|---|
| Recall card (front/back, spaced) | Facts: ports, acronyms, definitions | No |
| True / False + justify | Quick misconception checks ("WPA2-Enterprise uses a PSK"). The *justify* step makes it more than a coin flip | No |
| Single-answer MCQ (scenario) | The bulk of the real exam | **Yes** |
| Multiple-response ("Choose two") | Common on CompTIA exams | **Yes** |
| Fill-in / short answer | Active recall of terms and commands | No |
| "Explain it back" (AI-graded) | Feynman-style check: user explains, AI grades against concept facts | No |

> **Note on true/false:** the real Security+ exam has **no true/false items**. It uses single- and multiple-response MCQs plus PBQs. Kenning keeps T/F for *practice mode* (it's fast and good for misconceptions) but leaves it out of *exam simulation* so the simulation stays faithful.

### 5b. Performance-based questions (PBQs)

PBQs are interactive scenarios. Each archetype is a reusable widget with a declarative scenario plus a grading rule:

| PBQ archetype | Example | Grading approach |
|---|---|---|
| **Drag-and-drop matching** | Match attacks to descriptions; controls to categories (technical/managerial/operational/physical) | Per-pair, partial credit |
| **Ordering** | Order of volatility; IR lifecycle; steps to harden a server | Kendall-tau distance or position-exact |
| **Firewall / ACL config** | Write rules so the web server is reachable on 443 but SSH only from the admin subnet | **Simulate test packets** against the user's ruleset. Any correct ruleset passes, not just the canonical one |
| **Network topology placement** | Place WAF, IDS, jump box, load balancer into DMZ/internal/screened subnet | Per-slot validity (multiple valid placements allowed) |
| **Log / artifact analysis** | Read firewall/auth/web logs and identify attack type, source IP, affected host | Field-level answers |
| **Config selection panels** | Pick wireless settings (WPA3, RADIUS, EAP-TLS) per site requirement; pick cert types | Per-field, constraint-based |
| **Terminal sim (limited)** | Run `nmap`, `dig`, `netstat`, `chmod` against a fake host and answer questions | Answer fields + required-command checks |

**The key design decision is state-based grading.** For config-style PBQs, Kenning grades the *resulting state* (does traffic X get allowed or denied?) rather than string-matching an answer key. That lets AI generate scenarios without a single brittle "correct" answer, and it teaches the concept instead of the expected answer.

Example item (firewall PBQ):

```json
{
  "type": "pbq.firewall",
  "provenance": { "origin": "kenning_curated", "method": "ai_generated_reviewed", "packVersion": "secplus-sy0-701@0.1.0" },
  "objectives": ["4.5"],
  "concepts": ["firewall-rules", "implicit-deny", "least-privilege"],
  "difficulty": 0.6,
  "scenario": "A web server at 10.0.2.10 must be reachable from the internet over HTTPS only. Admins on 10.0.9.0/24 need SSH to it. Nothing else should reach it.",
  "topology": { "zones": ["internet", "dmz:10.0.2.0/24", "admin:10.0.9.0/24"] },
  "editor": { "fields": ["action", "src", "dst", "port", "proto"], "maxRules": 5, "defaultPolicy": "deny" },
  "tests": [
    { "src": "203.0.113.5", "dst": "10.0.2.10", "port": 443, "proto": "tcp", "expect": "allow" },
    { "src": "203.0.113.5", "dst": "10.0.2.10", "port": 80,  "proto": "tcp", "expect": "deny"  },
    { "src": "10.0.9.15",   "dst": "10.0.2.10", "port": 22,  "proto": "tcp", "expect": "allow" },
    { "src": "203.0.113.5", "dst": "10.0.2.10", "port": 22,  "proto": "tcp", "expect": "deny"  }
  ],
  "scoring": "fraction_of_tests_passed",
  "explanation": "..."
}
```

## 6. Modes

| Mode | What it does |
|---|---|
| **Learn** | Concept walkthrough → a few recall items → one applied item. For new material |
| **Practice** (default) | Adaptive mixed session. Picks objectives by *weakness × exam weight*, interleaves item types, explains immediately |
| **Drill** | User picks one objective or PBQ archetype and reps it |
| **Review** | Spaced-repetition queue (FSRS) for facts and items you've missed |
| **Exam Simulation** | Faithful replica of the real exam: see §7 |
| **Explain-it-back** | User teaches the concept; AI grades it and points out gaps |

## 7. Exam Simulation (Security+)

Mirror the real testing experience as closely as public information allows. **Encode these as the pack's Blueprint, not as hardcoded values**, and verify each against CompTIA's current exam page before launch:

- Up to **90 questions**, **90 minutes**, countdown timer
- **PBQs presented first** (typically 3–5), then MCQs
- **Flag for review**, free navigation back and forth, review screen before submit
- Domain mix matched to blueprint weights (SY0-701: General Security Concepts 12%, Threats/Vulns/Mitigations 22%, Security Architecture 18%, Security Operations 28%, Program Management & Oversight 20%)
- **Scaled score 100–900, passing 750.** CompTIA doesn't publish its scaling, so Kenning's score is an *estimate* and labeled as one
- No feedback until submit, then a full breakdown by domain, objective and item type, plus time spent per item
- Optional "strict" mode: no pausing, UI styled like a testing center (Pearson VUE-like layout, **not** its branding)

**Version risk:** SY0-701 will be retired and replaced. Blueprints must be versioned per pack (`SY0-701`, then its successor), with objective mappings so mastery carries over where objectives overlap.

## 8. Learning engine

**Mastery model.** Each user has a mastery estimate per concept and per objective, updated after each response using item difficulty, correctness, response time and hints used. Start with a simple Elo/IRT-style update; move to Bayesian Knowledge Tracing if needed.

**Item selection** (Practice mode):
```
priority(objective) = exam_weight × (1 − mastery) × recency_decay × variety_bonus
```
Then pick an item type the user hasn't seen recently for that objective. Interleaving formats is the point: the same concept as a card, then a scenario, then a PBQ.

**Spaced repetition.** FSRS for atomic facts and missed items. Missed applied items get re-queued as *variants*, not the identical question, so the user can't memorize the answer.

**Readiness score.** Predicted exam score from mastery × blueprint weights, with a confidence band. Show it only once there's enough data (for example, after one full simulation plus N practice items). Never imply a guarantee.

## 9. Content pipeline

```
Sources ──► Ingest ──► Knowledge map ──► Item generation ──► Validation ──► Item bank
                                                                  │
                                    user reports / stats ◄────────┘ (retire bad items)
```

**Sources**
1. **CompTIA Exam Objectives** (the public PDF) form the skeleton of the map for each CompTIA pack. Reference and map to them; don't redistribute the PDF itself.
2. **Kenning Curated packs**: concept facts and seed items, authored or reviewed by a human. This is the primary content for CompTIA exams.
3. **Personal Uploads** (notes, slides, PDFs of books the user owns) are parsed, chunked and attached to objectives. For schoolwork with no official objectives, Kenning proposes a topic outline from the uploads and the user edits it. Uploads stay private to that user's machine unless they explicitly share a pack.

All three carry provenance (§4a) end to end: an item generated from an upload links back to the exact page or slide it came from.

**Generation (AI).** For each concept × item type, an LLM produces item JSON grounded in source chunks. Every distractor gets a "why it's wrong" explanation.

**Validation (critical, since bad questions destroy trust):**
- Schema validation (Zod/JSON Schema) for every item
- **Independent solve:** a second model pass answers the item cold. If it disagrees with the key, the item is rejected or flagged
- Checks for exactly one correct answer (or exactly N for "choose N")
- PBQs: run the grading engine against the reference solution *and* known-wrong solutions
- Live stats: items with abnormal miss rates or many user reports get pulled for review

**Hard rule: no brain dumps.** Kenning never ingests or reproduces actual exam questions. That violates CompTIA's candidate agreement and could get users' certifications revoked. Generated items are original and objective-based.

## 10. Architecture: desktop-first, local-first

**Targets:** macOS (required, ships first), Windows (likely, kept buildable from day one), web (maybe, later). A desktop app fits the product: the real exam is taken at a desktop, PBQs need screen space and drag-and-drop, and a local app works offline with your uploads kept on your own machine.

**Recommended shell: Tauri 2** (Rust shell + web UI in the OS's native webview).

| Option | For | Against |
|---|---|---|
| **Tauri 2** *(recommended)* | ~10 MB installers, low memory, one codebase for macOS + Windows; the UI is a normal web app, so a web version reuses it; built-in updater, SQLite, keychain plugins | Some Rust for native bits; uses Safari's WebKit on macOS and WebView2 on Windows, so test both |
| Electron | Most mature, all-Node, identical Chromium everywhere | 100 MB+ installers, heavier memory use |
| Native Swift | Best Mac feel | Rules out Windows and web; PBQ drag-drop UI is far more work |

| Layer | Choice | Why |
|---|---|---|
| Shell | Tauri 2 | See above |
| UI | React + TypeScript + Vite (not Next.js, which doesn't fit Tauri's static bundle) | Same UI later runs as a web app |
| Item schemas | Zod → JSON Schema | One schema validates AI output, drives the renderer and types the grader |
| PBQ renderers | React component per archetype, plus `dnd-kit` for drag-and-drop | Each archetype = schema + renderer + grader |
| Grading | Pure TS functions | Runs fully offline; the same code would run server-side for a web version |
| Local data | **SQLite** (Tauri SQL plugin), with `sqlite-vec` for upload-chunk search | Everything works offline; one file per user, easy to back up |
| Storage interface | `Repository` layer between the UI and the database | Desktop uses SQLite now; web can use Postgres/an API later without touching the UI |
| Upload parsing | PDF (pdf.js), PPTX/DOCX (text extraction), Markdown, images later via OCR | All local |
| Content packs | Versioned, signed `.kpack` bundles (JSON + assets) downloaded from a static host (e.g. GitHub Releases or S3) | Curated content updates ship without an app release |
| Secrets | OS keychain (Tauri plugin) | For a user's own API keys |
| Updates / distribution | Tauri updater; macOS **code-signed + notarized** (Apple Developer account, $99/yr); Windows signing later | Unsigned Mac apps get blocked by Gatekeeper, a bad first impression for friends |

**Where AI runs.** A desktop app can't safely ship an API key inside it. That shapes the design:

| Content | When AI runs | Who pays |
|---|---|---|
| Kenning Curated packs | **At build time**, in a generator CLI in this repo. Items are generated, validated, reviewed and packed into `.kpack`. The app needs no AI to use them | Me, once per pack |
| Personal Uploads → items | On the user's machine, on demand | The user's own provider (§10a), or none: No-AI mode (§10b) |
| Explain-it-back grading, tutor chat | Runtime | Same as uploads |

So the core experience (curated packs, all practice modes, exam simulation) is **free, offline and AI-free at runtime**. AI-powered features unlock with whatever provider the user connects.

### 10a. Bring your own AI

Every AI call goes through one interface, so features never know or care which provider is behind it:

```ts
interface AIProvider {
  id: string;                       // "anthropic-api", "openai-api", "ollama", ...
  kind: "api_key" | "local" | "cli_bridge";
  detect(): Promise<ProviderStatus>; // installed? signed in? reachable?
  capabilities: { structuredOutput: boolean; vision: boolean; maxContext: number };
  generate<T>(req: { system: string; prompt: string; schema: ZodSchema<T> }): Promise<T>;
}
```

Every response is validated against the item schema with Zod and retried on failure, whatever the provider. The independent-solve check (§9) runs on the same provider.

**Provider adapters, by type:**

| Type | Providers | How it connects | Phase |
|---|---|---|---|
| **API key** | Anthropic, OpenAI, Google (Gemini), Meta (Muse, via the OpenAI-compatible Meta Model API), OpenRouter | User pastes a key; stored in the OS keychain | **2.** Allowed by every provider; the most reliable route |
| **Local model** | Ollama, LM Studio, any OpenAI-compatible `localhost` server (e.g. Muse Glimmer, Llama, Qwen) | Auto-detected on its default port | **2.** Free and private. Weaker models are limited to cards/MCQs, with PBQ generation off by default |
| **Subscription bridge** | Claude (user's `claude` CLI), Codex (user's `codex app-server`) | Kenning launches the user's own installed, signed-in, unmodified CLI. **Kenning never sees, stores or refreshes a token** | **2, opt-in**, behind a terms notice (see policy table) |
| **ACP client** | Any agent in the ACP Registry (Copilot CLI, OpenCode, Goose, Cursor, Gemini CLI, …) | Spawn the agent over stdio using the Agent Client Protocol | **3.** Generic "other agent" path |

#### Provider policy review (researched 2026-11-26; recheck before every public release)

| Provider | Reuse login tokens directly | Launch user's own signed-in CLI | Official subscription route for 3rd-party apps | API key | Kenning plan |
|---|---|---|---|---|---|
| **Anthropic (Claude Pro/Max)** | ❌ Forbidden: *"developers may not collect, store, or intermediate Claude.ai credentials or session tokens"* | 🟡 **Leans allowed:** the legal page says the restriction doesn't *"prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription"*; usage counts against the user's plan limits | ❌ Agent SDK with claude.ai login: *"Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login"* | ✅ | Bridge **only** by launching the user's own `claude -p`; never bundle or embed the login. Anthropic confirmation is being handled separately (decision #11) |
| **OpenAI (ChatGPT plans via Codex)** | ❌ for closed-source/commercial apps | 🟡 Leans allowed; no explicit statement | ✅ **"Sign in with ChatGPT"** program: plan usage is *"available to open-source projects, personal projects that run locally"*; closed-source/paid apps join a waitlist. App-server auth *"has never been permitted for commercial or hosted services"* | ✅ (OpenAI's recommended default for automation) | `codex app-server` bridge. **Kenning is open-source (MIT), so it qualifies today** |
| **Google (Gemini CLI, Antigravity, AI Pro/Ultra)** | ❌ Forbidden; *"may be grounds for suspension or termination of your account"* | 🔴 **Ban risk.** Antigravity terms forbid *"using the Service in connection with products not provided by us"*; mass 403 bans of paid accounts hit third-party tools in Feb 2026 | ❌ None. Google's FAQ: *"the supported and secure method is to use a Vertex AI or Google AI Studio API key"* | ✅ | **API key only.** No Gemini subscription bridge, and Gemini CLI over ACP is excluded unless it's signed in with an API key. Warn on the **free tier**: Google may use content to improve products, and human reviewers may read it. Recommend the paid tier for uploaded notes |
| **Meta (Muse)** | ❌ | ❌ The subscription credential *"is for use with Muse Code only"* and *"may not be used to access the Services outside the coding harness"* | ❌ None | ✅ Meta Model API (OpenAI-compatible) | **API key** (Standard mode, which doesn't train on data; avoid Contributor mode, which does) **+ local Muse Glimmer** via Ollama |

The legend: ❌ not allowed · 🟡 gray, leaning allowed · 🔴 gray with real ban risk · ✅ allowed.

**Subscription-bridge rules** (apply to every bridge):
1. Use only the user's own installed, unmodified official CLI. Kenning never installs it, logs in for the user, or reads its credential files.
2. Detect only "installed / signed in?" via the CLI's own status command. Sign-in happens in the provider's own flow (Kenning just opens a terminal running the CLI's login).
3. Opt in per provider, with a notice: *"This uses your \<plan\> limits. Usage terms are between you and \<provider\>."* An API-key route is always offered beside it.
4. Each provider gets a **kill switch** in a remote config file, so a bridge can be turned off without an app release if terms change.

**How each route produces schema-valid JSON:**

| Route | Native structured output | Kenning does |
|---|---|---|
| Claude bridge | `claude -p --output-format json --json-schema '<schema>'` → `structured_output` field | Check the field exists; re-validate with Zod |
| Codex bridge | `codex app-server`: `turn/start` accepts an `outputSchema` | Re-validate with Zod |
| API keys | Each provider's structured-output mode | Re-validate with Zod |
| ACP / local models | **None.** ACP has no output-schema field | Schema in the prompt → extract the single fenced JSON block → Zod → retry up to 2× with the validation errors fed back |

The single Zod schema is the source of truth; JSON Schema (draft-07 for Claude, strict `additionalProperties:false` for Codex) is generated from it.

**Lock agents down.** CLI agents are coding agents with tool access, and Kenning only wants text out. Run each one in an empty temp directory, deny or auto-reject every tool and permission request, and (over ACP) don't advertise the filesystem/terminal client capabilities. Source text goes in the prompt, never as file access.

**Prior art:**

| App | Integration | Subscriptions |
|---|---|---|
| **T3 Code** (pingdotgg/t3code) | Hybrid: Codex app-server client, Claude Agent SDK, Cursor/OpenCode SDKs, plus ACP for registry agents | Users' existing CLI logins |
| **Orca** (stablyai/orca) | Real CLIs in terminals plus a chat UI; Codex app-server client | "Your own subscription", with usage/account switching |
| **GlassUsage** (mine) | Usage tracker, not an agent client; reads limits through existing logins | Never stores or refreshes tokens; depends on undocumented endpoints |
| **Zed** | The reference ACP client | *"Billing, legal terms… are between you and the agent provider"* |

Kenning follows the T3 Code shape (provider-specific bridges plus ACP for the long tail), but stricter: an empty working directory, no tools, text-only output. Like GlassUsage, it never touches tokens. For Codex, `account/rateLimits/read` gives official plan usage, so Kenning can show "this generation uses your plan, X% left this week".

**Settings UI:** a "Connect AI" panel lists detected local models and installed CLIs (with signed-in status), plus key fields. It shows which features each connected provider unlocks and each bridge's terms notice, and it has an always-visible **No AI** option.

**My own tooling is different:** running `claude -p` in my own dev workflow (e.g. inside `packgen`) is normal personal use of Claude Code.

### 10b. No-AI mode

A first-class mode, not a degraded fallback. It can be turned on globally ("never call any AI") or per pack. A pack built in No-AI mode is badged so friends know nothing in it was AI-generated.

| Feature | With AI | In No-AI mode |
|---|---|---|
| Curated packs, all practice modes, exam simulation, mastery, FSRS | ✓ | ✓ (identical; these never need AI) |
| Turning uploads into items | AI generates items from chunks | **Rule-based generators:** cloze cards from highlighted text; matching items from tables and "Term – definition" lists; ordering items from numbered lists; T/F from user-marked facts. Plus a **manual item editor** for every item type, PBQs included |
| Topic outline for schoolwork | AI proposes one from uploads | Built from document headings, then edited by hand |
| Import | — | Anki (`.apkg`) and Quizlet/CSV import |
| Distractors for MCQs | AI-written | Pulled from sibling concepts in the same outline (other terms in the same table/list), or written by hand |
| Explain-it-back | AI grades against concept facts | **Self-graded:** shows the concept's fact checklist, and the user ticks off what they covered |
| Variants of missed items | AI-generated variants | Answer choices and order shuffled; numeric/IP values re-rolled for templated PBQs (firewall/subnet items use parameterized templates) |

Provenance `method` gains two values: `rule_generated` (made by a deterministic generator) and `human` (typed in the editor). Both are shown on the badge.

**Accounts / sync:** none in the MVP; everything is local. Add an optional account later for multi-device sync and pack sharing between friends (a small backend, e.g. Supabase).

**Core tables:** `course_pack`, `blueprint`, `domain`, `objective`, `concept`, `source_doc`, `source_chunk`, `item`, `item_version`, `provenance`, `attempt`, `response`, `mastery`, `review_schedule`, `exam_session`, `item_report`.

**Repo layout (proposed):**
```
apps/desktop        Tauri shell + React UI
packages/core       schemas, graders, mastery/scheduling logic (pure TS, no UI)
packages/ui         item renderers + PBQ components
packages/storage    Repository interface + SQLite adapter
tools/packgen       CLI: objectives → generate → validate → review → .kpack
packs/secplus-701   curated source content for the Security+ pack
```

## 11. Roadmap

**Phase 0: Foundation (1–2 wks)**
- Monorepo, Tauri + React + Vite shell running on macOS (and building on Windows in CI)
- SQLite schema + Repository layer
- Item-type schema system + renderer/grader interface, with provenance on every item
- Generic `.kpack` format + loader; Security+ objectives as the first pack

**Phase 1: MVP, "Practice Security+ like the real thing" (4–6 wks)**
- Item types: MCQ, multi-select, T/F, matching PBQ, ordering PBQ, **firewall PBQ**
- Practice mode with immediate explanations and provenance badges
- Exam Simulation mode (timer, flagging, PBQs first, score report by domain)
- `packgen` CLI; seed bank of ~300 MCQs and ~20 PBQs across all 5 domains (Kenning Curated)
- Mastery-per-objective dashboard
- Signed + notarized macOS build that friends can install; auto-updates

**Phase 2: Friends' courses**
- **CompTIA A+ pack.** This is the test that the engine is generic. A+ needs two engine features Security+ didn't:
  - **One certification, two exams:** A+ is Core 1 + Core 2 (currently 220-1201 / 220-1202; verify before building). A pack holds multiple blueprints, mastery is tracked per exam, and the cert counts as "ready" when both are
  - **Hardware-flavored PBQs:** an image **hotspot** archetype (identify ports, connectors, motherboard parts), plus reuse of ordering (troubleshooting methodology), config panels (Windows settings, RAID, printer setup) and the Windows command line (terminal sim, pulled forward from Phase 3)
- **AI provider layer** (§10a): API-key adapters (Anthropic, OpenAI, Google, Meta, OpenRouter), local models (Ollama/LM Studio), and opt-in subscription bridges for Claude (user's `claude -p`) and Codex (`codex app-server`)
- **No-AI mode** (§10b): manual item editor, rule-based generators, Anki/CSV import
- **Personal Uploads:** import notes/slides → topic outline → generated items, badged with their source
- Adaptive item selection + FSRS review queue
- Variant generation (missed items come back as new variants)
- More PBQs: topology placement, log analysis, config panels
- Item reporting
- Windows build: **only once a friend asks for it.** Until then, CI just keeps it compiling

**Phase 3: Depth**
- Readiness score (once there's enough data to calibrate it)
- Explain-it-back mode, tutor chat
- ACP client for registry agents (§10a)
- More CompTIA packs (Network+, CySA+, etc.)

**Phase 4: Sharing and monetization**
- Optional account + sync across devices
- Share packs with friends ("Shared by \<friend\>" provenance)
- Exam passes: e.g. free practice, with a per-exam pass unlocking full simulations and AI features through a Kenning proxy (no BYO key needed)
- Web version (same UI, Postgres-backed Repository)

## 12. MVP success metrics

- **Item quality:** <2% of items reported as wrong; validator rejection rate tracked
- **Engagement:** ≥3 sessions/week among active users; ≥1 full exam sim per user before their test
- **Learning signal:** mastery gains on retested objectives; sim score trend over time
- **Outcome (lagging):** self-reported pass rate, and readiness-score calibration against real results

## 13. Risks

| Risk | Mitigation |
|---|---|
| AI-generated questions with wrong keys | Independent-solve validation, PBQ grader tests, user reports, human review of seed bank |
| Exam version changes (SY0-701 retirement) | Versioned blueprints, objective crosswalks |
| IP / legal: CompTIA trademarks, copyrighted books | No brain dumps; "not affiliated with CompTIA" disclaimer; uploads private to the user; nominative use of exam names only |
| PBQ realism vs. effort (each archetype costs real build time) | Build 3 archetypes well before adding more; firewall first, since it's the highest-value, most-feared type |
| Readiness score over-promises | Confidence band, clear "estimate" labeling, calibrate before marketing it |
| LLM cost | Curated packs generated once at build time; runtime AI is BYO key until passes exist; cheap models for validation/grading |
| Mislabeled provenance | Provenance set by the pipeline, never by hand; the "CompTIA" badge is restricted to objectives/blueprint data |
| Free desktop app is hard to install (Gatekeeper, SmartScreen) | Apple notarization from Phase 1; Windows code signing before the public Windows release |
| API keys are a hurdle for non-technical friends | Curated packs and No-AI mode need no key; local models auto-detected; key-setup walkthrough; Kenning proxy in Phase 4 |
| Subscription use breaks a provider's terms, and users' accounts get banned | Bridges only for Claude (user's own CLI) and Codex; none for Google or Meta; opt-in with a notice; remote kill switch per provider; Anthropic confirmation handled separately; policy table rechecked each release |
| Open repo leaks secrets, or contributors submit real exam questions | No keys in the repo (CI secret scanning); signing keys for `.kpack` and app updates kept out of git; a CONTRIBUTING rule and review checklist banning brain-dump content |
| Agents with tool access run on users' machines | Empty temp dir, all tool/permission requests rejected, no fs/terminal capabilities over ACP |
| Free-tier APIs may use uploaded notes for training or human review (Gemini free tier, Muse Contributor mode) | Warning in the Connect AI panel; recommend paid/Standard tiers for uploads |
| Output quality varies across providers and local models | Same Zod validation + independent-solve gate for every provider; capability flags limit weak models to simpler item types |
| WebKit (macOS) vs. WebView2 (Windows) rendering differences | Test PBQ drag-and-drop on both in CI; avoid bleeding-edge CSS |

## 14. Decisions log

| # | Decision | Date |
|---|---|---|
| 1 | First user is me, studying Security+. Friends on other CompTIA exams and on schoolwork come early, so the engine is generic from day one | 2026-11-26 |
| 2 | Curated content first; every item shows its provenance (CompTIA Exam Objectives / Kenning Curated / Personal Upload) | 2026-11-26 |
| 3 | Free for now; possibly a per-exam pass later. No subscription, no billing in the MVP | 2026-11-26 |
| 4 | Desktop app. macOS required, Windows likely, web maybe. Tauri 2, local-first SQLite | 2026-11-26 |
| 5 | Windows ships only when someone asks; kept compiling in CI until then | 2026-11-26 |
| 6 | Bring your own AI: API keys + local models; opt-in subscription bridges for Claude and Codex only (never touching tokens); ACP for other agents; no Google/Meta subscription use; first-class No-AI mode. See the policy table in §10a | 2026-11-26 |
| 7 | Second pack is CompTIA A+ | 2026-11-26 |
| 8 | "Kenning" is clear to use as the product name | 2026-11-26 |
| 9 | Open source under MIT. This qualifies Kenning for OpenAI's "Sign in with ChatGPT" and makes the no-token-handling claim verifiable | 2026-11-26 |
| 10 | Kenning Curated pack content (`packs/`) is licensed **CC BY-SA 4.0**, and app code is MIT. This excludes CompTIA's objective text (packs store objective IDs and short titles only) and users' personal uploads | 2026-11-26 |
| 11 | Anthropic confirmation for the Claude bridge: handled by me, outside this plan | 2026-11-26 |

## 15. Open questions

None blocking. Recheck the provider policy table (§10a) before each public release.
