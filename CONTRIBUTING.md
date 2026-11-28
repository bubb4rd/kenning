# Contributing to Kenning

Thanks for helping build Kenning! Please keep these core rules in mind before opening a pull request.

## Hard rule: No brain dumps

**Never submit real exam questions, leaked question banks, or memorized wording from live certification exams.**

- Every curated item in `packs/` must be original and written against public exam objectives.
- Do not copy CompTIA's official objective PDF text verbatim into packs; store only objective IDs and short titles.
- Pull requests suspected of containing brain-dump or copyrighted book content will be rejected immediately.

## Provenance & review checklist

Every item carries provenance (`origin` + `method`):

1. Curated pack items use `origin: "kenning_curated"`. Items may **never** claim `comptia_objectives`.
2. Human-authored items use `method: "human"`.
3. AI-generated items start as `method: "ai_generated"` and stay that way until a human reviews the stem, distractors, `why` explanations, and PBQ tests, then promotes them with `pnpm packgen review <pack.json> --approve <id>`.
4. Every MCQ choice (right and wrong) must include a non-empty `why` explanation.
5. Every firewall PBQ's `referenceSolution` must pass all tests, and empty, allow-all, and deny-all rulesets must each fail at least one test.

## Secrets & AI provider policy

- Never commit API keys, signing keys, or `.kpack` private keys.
- Subscription CLI bridges are opt-in for Claude (`claude -p`) and Codex (`codex`) only, run in an empty temp directory with tools disabled, and never touch or store credentials/tokens.

## Verification before PR

```sh
pnpm test
pnpm typecheck
pnpm packgen validate packs/secplus-701/pack.json
pnpm packgen validate packs/aplus/pack.json
pnpm --filter @kenning/desktop build
```

## Licensing

- App code (`apps/`, `packages/`, `tools/`): [MIT](LICENSE).
- Curated pack content (`packs/`): [CC BY-SA 4.0](packs/LICENSE).
