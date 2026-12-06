# plantr - AI Agent Guide

A TypeScript seeder library for Bun and Node.js (>= 22) with built-in faker, step, and expect support. On Bun, `expect` defaults to `bun:test`; on Node.js, it uses a zero-dependency `node:assert/strict` fallback (or a caller-supplied `expect`).

The user guide and API reference is [readme.md](readme.md); it ships on npm. Keep it the one place that documents behaviour, and update it in the same change as the code.

## Working here

- `bun install`, then `bun run lint` (tsgo typecheck + biome), `bun test`, `bun run build`, `bun run verify:package`. CI runs the same four.
- Tests sit next to the code as `src/*.test.ts` and go through the public API (`createSeederInstance`, `runSeeders`) where they can, with two exceptions: CLI tests call `runCli` (which `runSeedersCli` wraps with `process.exit`), and `src/expect.test.ts` calls the Node fallback directly, because on Bun the public `expect` is `bun:test`'s.
  - `integration.test.ts`: instance config, context, concurrency, validation, target guard, `only`/`fresh`, the CLI.
  - `scheduling.test.ts`: run order, failure modes at concurrency 1 and 4, sequential output, nothing new after a signal.
  - `lifecycle.test.ts`: setup/teardown/deferred cleanups, the cache factory, `onFresh`, signals.
  - `faker-scope.test.ts`: `fakerSeed` and `fakerSeedScope` determinism. `step.test.ts`: the step cache rules.
  - `types.test.ts`: compile-time behaviour (checked by `lint`, not by running).
- `verify:package` packs the tarball, then on Node.js runs a smoke test of what only Node or the built files can show (createRequire, the assert fallback, AsyncLocalStorage, signals) and type-checks a consumer with and without `@types/bun`. Plain-JS behaviour belongs in `bun test`, not there.
- Use explicit `.js` extensions on relative imports/exports so emitted `dist/*.d.ts` declarations resolve under both `bundler` and `NodeNext` `moduleResolution`.
- A new entry point is a root `*.ts` file plus an `exports` entry, a `files` entry and a `build:js` entry; `verify:package` fails until the packed tarball has it.
- Conventional commit and PR titles (`fix:`, `feat:`, `feat!:` plus a `BREAKING CHANGE:` footer). Release Please cuts the version from them; see [docs/releasing.md](docs/releasing.md).
- Everything `index.ts` exports is public API, including the undocumented helpers (`runSeedersCore`, `createStepRunner`, `colorize`, ...). Changing their signatures is a breaking change.

## Architecture

```
plantr/
├── index.ts                       # Public exports
├── state.ts                       # `plantr/state`: isSeedingActive without faker or bun:test
└── src/
    ├── types.ts                   # Type definitions (BaseSeederContext, RunSeedersOptions, ...)
    ├── create-seeder-instance.ts  # Factory: per run builds the step runner, context and faker (seeding, per-seeder/per-step isolation)
    ├── run-seeders.ts             # runSeedersCore: validation, lifecycle, the scheduler, cleanup
    ├── cli.ts                     # runSeedersCli argument parsing (node:util parseArgs, strict), list, dry run
    ├── target.ts                  # Target guard: describeTarget, SeedTargetError
    ├── define-seeder.ts           # Seeder definition
    ├── dependency-resolver.ts     # Topological sort, `only` selection, registry errors
    ├── errors.ts                  # SeedUsageError and usageErrorSymbol: the CLI prints the message only
    ├── step.ts                    # Step runner with versioned cache envelope, getAll/setMany batching
    ├── expect.ts                  # Portable ExpectFn types, dynamic bun:test loader, node:assert/strict fallback
    ├── lazy-faker.ts              # English faker, loaded on first use
    ├── lazy-proxy.ts              # The stand-in behind lazy faker, scoped faker and the expect export
    ├── map-with-limit.ts          # mapWithLimit and isLimit (positive integer or Infinity)
    ├── seeding-state.ts           # Seeding flag on globalThis (shared by both entry points and plantr copies)
    ├── signals.ts                 # One SIGINT/SIGTERM listener shared by active runs: tear down, then exit
    └── formatting.ts              # Output formatting and runtime-safe inspectValue helper
```

Run order inside `runSeeders`: validate the registry and options (throws) → target guard (throws) → seeding flag on (ref-counted), signal listener on → `onBeforeAll` → `setup` → cache factory → `onFresh` → `cache.getAll()` preload → context factory(resources) → seeders → results → cleanup: `cache.setMany()` flush, `onAfterAll(ctx)`, `teardown(resources)`, deferred cleanups (each runs if the step it undoes completed; SIGINT/SIGTERM runs the same cleanup, then exits) → signal listener off, flag off.

Faker seeding and isolation live entirely in `create-seeder-instance.ts`; `runSeedersCore` only tells it whether a seeder runs concurrently. One scheduler runs every seeder: it starts the ready seeder (all dependencies settled) with the longest chain of dependents, earliest in dependency order on a tie. At `concurrency: 1` every chain counts as 0, so seeders run in dependency order and print under numbered headers.

Step caches hold rows written by plantr 1.x as bare values in consumer databases (see `step.ts`); reading them as hits is what keeps those steps from running twice.

`src/fixtures/` holds scripts the tests run in a child process (the signal tests); `verify:package` runs them on Node.js too.
