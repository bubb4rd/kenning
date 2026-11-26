# Kenning

A local-first study engine that goes past flashcards: practice exams the way they're actually set up, PBQs included. First pack: CompTIA Security+ (SY0-701).

See [docs/product-plan.md](docs/product-plan.md) for the plan.

## Layout

```
apps/desktop        Tauri 2 shell + React UI (macOS first)
packages/core       item schemas, provenance, graders, firewall simulator, pack validation
packages/ui         item renderers (MCQ, multi-select, T/F, matching, ordering, firewall PBQ)
packs/secplus-701   Security+ content pack
```

## Develop

Requires Node 20.19+, pnpm 9, and Rust (stable).

```sh
pnpm install
pnpm test            # core graders and pack checks
pnpm typecheck
pnpm dev             # UI in a browser at http://localhost:1420
pnpm tauri dev       # desktop app
```

## Content rules

- Every item carries provenance (`origin` + `method`), and the UI shows it. Items can never claim CompTIA origin.
- No real exam questions ("brain dumps"), ever. Items are original and written against the public objectives.
- AI-generated items stay `ai_generated` until a human reviews them, then become `ai_generated_reviewed`.

## License

App code: [MIT](LICENSE). Pack content in `packs/`: [CC BY-SA 4.0](packs/LICENSE). Not affiliated with CompTIA.
