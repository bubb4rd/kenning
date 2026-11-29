# Kenning

A local-first study engine that goes past flashcards: practice exams the way they're actually set up, PBQs included. First pack: CompTIA Security+ (SY0-701).

See [docs/product-plan.md](docs/product-plan.md) for the plan.

## Layout

```
apps/desktop        Tauri 2 shell + React UI (Practice, FSRS Review, Exam Sim, Mastery, Pack Library, Author, AI Settings)
packages/core       item schemas, provenance, graders, firewall/config/log/topology PBQs, mastery, FSRS, exam sim, No-AI rulegen
packages/storage    Repository interface, SQLite migrations & adapter, localStorage fallback
packages/ai         BYO AI provider layer (API keys, local Ollama/LM Studio, opt-in Claude/Codex CLI bridges, No-AI policy guard)
packages/ui         item renderers (practice/exam/review), firewall/config/log/topology PBQs, exam score report
tools/packgen       CLI: validate, stats, review, AI generation + cold-solve check, .kpack bundler
packs/secplus-701   Security+ SY0-701 content pack (all 5 domains, 28 objectives)
packs/aplus         CompTIA A+ two-exam content pack (220-1201 Core 1 + 220-1202 Core 2)
packs/netplus-009   CompTIA Network+ N10-009 content pack (all 5 domains, 17 objectives)
```

## Develop

Requires Node 20.19+, pnpm 9, and Rust (stable).

```sh
pnpm install
pnpm test            # core, storage (SQLite + Memory), and packgen tests
pnpm typecheck
pnpm dev             # UI in a browser at http://localhost:1420 (localStorage persistence)
pnpm tauri dev       # desktop app (local SQLite via tauri-plugin-sql)
```

## Pack CLI (`packgen`)

```sh
pnpm packgen validate packs/secplus-701/pack.json
pnpm packgen review packs/secplus-701/pack.json
pnpm packgen generate packs/secplus-701/pack.json --objective 4.5 --type mcq.single --verify
pnpm packgen bundle packs/secplus-701/pack.json --out dist/secplus-sy0-701.kpack
```

## Content rules

- Every item carries provenance (`origin` + `method`), and the UI shows it. Items can never claim CompTIA origin.
- No real exam questions ("brain dumps"), ever. Items are original and written against the public objectives.
- AI-generated items stay `ai_generated` until a human reviews them, then become `ai_generated_reviewed`.

## License

App code: [MIT](LICENSE). Pack content in `packs/`: [CC BY-SA 4.0](packs/LICENSE). Not affiliated with CompTIA.
