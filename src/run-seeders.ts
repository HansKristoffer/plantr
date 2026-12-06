import { resolveDependencyOrder, UnknownSeederError } from './dependency-resolver.js'
import {
	printBanner,
	printCleanupErrors,
	printErrors,
	printFreshReset,
	printResultsTable,
	printSeederDone,
	printSeederHeader,
	printSeederSkipped,
	printSummary,
} from './formatting.js'
import { isLimit } from './map-with-limit.js'
import { enterSeeding, exitSeeding } from './seeding-state.js'
import { onTerminationSignal } from './signals.js'
import type { StepRecord } from './step.js'
import { describeTarget, SeedTargetError } from './target.js'
import type {
	MaybePromise,
	RunSeedersOptions,
	RunSeedersResult,
	SeederAny,
	SeederResult,
	SeederResultFor,
} from './types.js'

/** Per-seeder scope handle returned by `InternalSeederConfig.createSeederScope` */
export type SeederScopeHandle = {
	record?: StepRecord | undefined
	run: <T>(fn: () => Promise<T>) => Promise<T>
}

/** Passed to `setup`, for resources it acquires one at a time */
export type SetupHelpers = {
	/**
	 * Register the cleanup for a resource right after acquiring it. Deferred cleanups run
	 * after `teardown`, last registered first, and also when `setup` throws after
	 * registering them (when `teardown` does not run, because there are no resources).
	 */
	defer: (cleanup: () => MaybePromise<void>) => void
}

/** Passed to `onFresh`: which seeders of this run ignore their cached steps */
export type FreshRun<TResources = undefined> = {
	/** What `setup` returned */
	resources: TResources
	/** Names of the seeders in this run that run fresh, in run order (never empty) */
	seeders: readonly string[]
	/**
	 * Whether every registered seeder runs, and runs fresh (`fresh: true` without `only`,
	 * or CLI `--fresh` without seeder names). Only then is wiping the whole target safe:
	 * otherwise seeders outside `seeders` keep replaying cached ids of what they created.
	 */
	all: boolean
}

/**
 * Internal configuration used by the runner.
 * This is created by `createSeederInstance` and includes the wrapped context factory.
 */
export type InternalSeederConfig<TContext, TResources = undefined> = {
	/** Factory function that creates the full context; called once, after setup */
	context: (resources: TResources) => MaybePromise<TContext>
	/** Acquires the run's resources, after onBeforeAll; its return value reaches context and teardown */
	setup?: ((helpers: SetupHelpers) => MaybePromise<TResources>) | undefined
	/** Releases what setup returned; runs whenever setup returned, also on failure and SIGINT/SIGTERM */
	teardown?: ((resources: TResources) => MaybePromise<void>) | undefined
	/** Called once after setup, before the cache preload (createSeederInstance builds its cache here) */
	prepare?: ((resources: TResources) => MaybePromise<void>) | undefined
	/** Called after prepare and before the cache preload when at least one seeder of the run is fresh */
	onFresh?: ((run: FreshRun<TResources>) => MaybePromise<void>) | undefined
	/** Called once after setup and onFresh to preload step cache entries */
	preloadCache?: (() => MaybePromise<void>) | undefined
	/** Called once before onAfterAll to flush buffered step cache writes */
	flushCache?: (() => MaybePromise<void>) | undefined
	/** Called before each seeder runs (legacy sequential hook); may return the record its steps fill */
	beforeSeeder?: ((name: string, options: { fresh: boolean }) => StepRecord | undefined) | undefined
	/** Concurrency-safe scope wrapper for running a seeder (used by createSeederInstance) */
	createSeederScope?:
		| ((options: { name: string; fresh: boolean; concurrent: boolean }) => SeederScopeHandle)
		| undefined
	/** Banner title (default: `'Seeders'`) */
	bannerName?: string | undefined
	/** Database URL the run writes to; non-local hosts are refused unless allowRemote */
	target?: (() => string | undefined) | undefined
	/** Called before setup and the context */
	onBeforeAll?: (() => MaybePromise<void>) | undefined
	/** Called after all seeders complete, also when a seeder or the context factory throws */
	onAfterAll?: ((ctx: TContext | undefined) => MaybePromise<void>) | undefined
}

/**
 * Core seeder runner - executes seeders in dependency order (sequentially or in parallel)
 *
 * @param seeders - Array of seeders to run
 * @param config - Instance configuration (context factory, lifecycle hooks)
 * @param options - Runner options (verbose output, concurrency, etc.)
 * @returns Object containing `success`, `results`, and `outputs`
 * @throws Dependency errors, `UnknownSeederError`, `SeedTargetError`, or `RangeError` (invalid concurrency), before any hook runs
 */
export async function runSeedersCore<
	TContext,
	TResources = undefined,
	const TSeeders extends readonly SeederAny[] = readonly SeederAny[],
	const TOptions extends RunSeedersOptions = RunSeedersOptions,
>(
	seeders: TSeeders,
	config: InternalSeederConfig<TContext, TResources>,
	options: TOptions = {} as TOptions,
): Promise<RunSeedersResult<TSeeders, TOptions>> {
	const {
		printResults = true,
		verbose = true,
		continueOnFailure = false,
		only,
		fresh = false,
		allowRemote = false,
		concurrency = 1,
		handleSignals = true,
	} = options

	if (!isLimit(concurrency)) {
		throw new RangeError(
			`Invalid concurrency (${String(concurrency)}): expected a positive integer or Infinity`,
		)
	}

	// Validate everything before setting the seeding flag or touching the database
	const orderedNames = resolveDependencyOrder(seeders, only)

	const seederMap = new Map<string, SeederAny>()
	for (const seeder of seeders) {
		seederMap.set(seeder.name, seeder)
	}

	const freshSet = Array.isArray(fresh) ? new Set<string>(fresh) : undefined
	if (freshSet) {
		for (const name of freshSet) {
			if (!seederMap.has(name)) throw new UnknownSeederError(name, [...seederMap.keys()])
		}
	}

	const targetUrl = config.target?.()
	const target = targetUrl ? describeTarget(targetUrl) : undefined
	if (target && !target.local && !allowRemote) {
		throw new SeedTargetError(target.label)
	}

	const isFresh = (name: string): boolean => fresh === true || (freshSet?.has(name) ?? false)

	// Results stay in dependency order, whatever order seeders finish in
	const results: SeederResult[] = orderedNames.map((name) => ({ name, status: 'pending' }))

	// Store outputs for dependency injection and return value
	const outputs: Record<string, unknown> = {}

	// Track failed (and skipped) seeders to skip their dependents
	const failedSeeders = new Set<string>()
	const concurrent = concurrency > 1

	// Lifecycle state, read by the cleanup that runs on success, failure and SIGINT/SIGTERM
	let beforeAllDone = false
	let acquired: { resources: TResources } | undefined
	let prepared = false
	let ctx: TContext | undefined
	let interrupted = false
	const deferred: (() => MaybePromise<void>)[] = []

	let cleanup: Promise<unknown[]> | undefined
	const runCleanup = (): Promise<unknown[]> => {
		cleanup ??= (async () => {
			const errors: unknown[] = []
			const attempt = async (fn: () => MaybePromise<void>) => {
				try {
					await fn()
				} catch (error) {
					errors.push(error)
				}
			}
			if (prepared && config.flushCache) await attempt(config.flushCache)
			if (beforeAllDone && config.onAfterAll) {
				const onAfterAll = config.onAfterAll
				await attempt(() => onAfterAll(ctx))
			}
			if (acquired && config.teardown) {
				const { teardown } = config
				const { resources } = acquired
				await attempt(() => teardown(resources))
			}
			for (const release of deferred.splice(0).reverse()) await attempt(release)
			return errors
		})()
		return cleanup
	}

	enterSeeding()
	const unregisterSignals = handleSignals
		? onTerminationSignal(async () => {
				interrupted = true
				printCleanupErrors(await runCleanup())
			})
		: () => {}

	let bodyError: { error: unknown } | undefined
	try {
		if (verbose) {
			printBanner(
				`Running ${config.bannerName ?? 'Seeders'}`,
				orderedNames.length,
				concurrency,
				target,
				'(remote, allowed)',
			)
		}

		const runStartTime = performance.now()

		if (config.onBeforeAll) {
			await config.onBeforeAll()
		}
		beforeAllDone = true

		const resources = config.setup
			? await config.setup({ defer: (release) => deferred.push(release) })
			: (undefined as TResources)
		acquired = { resources }

		if (config.prepare) {
			await config.prepare(resources)
		}
		prepared = true

		const freshSeeders = orderedNames.filter(isFresh)
		if (config.onFresh && freshSeeders.length > 0) {
			const all = freshSeeders.length === seederMap.size
			if (verbose) printFreshReset(freshSeeders, all)
			await config.onFresh({ resources, seeders: freshSeeders, all })
		}

		if (config.preloadCache) {
			await config.preloadCache()
		}

		// Create context once for all seeders
		ctx = await config.context(resources)
		const activeCtx = ctx

		const executeSeeder = async (seeder: SeederAny, idx: number): Promise<boolean> => {
			const { name } = seeder
			const scopeHandle: SeederScopeHandle = config.createSeederScope
				? config.createSeederScope({ name, fresh: isFresh(name), concurrent })
				: {
						record: config.beforeSeeder?.(name, { fresh: isFresh(name) }),
						run: (fn) => fn(),
					}

			const deps: Record<string, unknown> = {}
			for (const depName of seeder.dependsOn) {
				deps[depName] = outputs[depName]
			}

			const startTime = performance.now()

			try {
				const output = await scopeHandle.run(async () => seeder.run(activeCtx, deps))
				const durationMs = Math.round(performance.now() - startTime)

				outputs[name] = output
				results[idx] = {
					name,
					status: 'completed',
					durationMs,
					output,
					cachedSteps: scopeHandle.record?.cachedSteps ?? [],
				}

				if (verbose) printSeederDone(name, durationMs, true, concurrent)
				return true
			} catch (error) {
				const durationMs = Math.round(performance.now() - startTime)
				const err = error instanceof Error ? error : new Error(String(error))
				const failedStep =
					scopeHandle.record?.failed && scopeHandle.record.failed.error === error
						? scopeHandle.record.failed.step
						: undefined

				results[idx] = {
					name,
					status: 'failed',
					durationMs,
					error: err,
					...(failedStep !== undefined ? { failedStep } : {}),
					cachedSteps: scopeHandle.record?.cachedSteps ?? [],
				}
				failedSeeders.add(name)

				if (verbose) printSeederDone(name, durationMs, false, concurrent)
				return false
			}
		}

		// One scheduler for both modes. Each pass starts the ready seeder (all dependencies
		// settled) with the longest chain of dependents after it, earliest in dependency order
		// on a tie. With concurrency 1 every height is 0, so seeders run in dependency order.
		const height = new Map(orderedNames.map((name) => [name, 0]))
		if (concurrent) {
			for (const name of [...orderedNames].reverse()) {
				const above = (height.get(name) ?? 0) + 1
				for (const dep of seederMap.get(name)?.dependsOn ?? []) {
					if (above > (height.get(dep) ?? 0)) height.set(dep, above)
				}
			}
		}
		const waiting = orderedNames.map((_, index) => index)
		const settled = new Set<string>()
		// Concurrent runs report a skip as soon as its failed dependency settles, ahead of any
		// seeder waiting for a slot; sequential ones report it in its place in dependency order
		const priority = (name: string) =>
			concurrent && seederMap.get(name)!.dependsOn.some((dep) => failedSeeders.has(dep))
				? Number.POSITIVE_INFINITY
				: height.get(name)!
		await new Promise<void>((resolve, reject) => {
			let inFlight = 0
			let stopped = false
			let failure: { error: unknown } | undefined
			const schedule = () => {
				while (!stopped && !interrupted) {
					let pick = -1
					let best = -1
					for (let i = 0; i < waiting.length; i++) {
						const name = orderedNames[waiting[i]!]!
						if (!seederMap.get(name)!.dependsOn.every((dep) => settled.has(dep))) continue
						if (priority(name) > best) [pick, best] = [i, priority(name)]
					}
					if (pick === -1 || (best !== Number.POSITIVE_INFINITY && inFlight >= concurrency)) break
					const index = waiting.splice(pick, 1)[0]!
					const name = orderedNames[index]!
					const seeder = seederMap.get(name)!

					if (verbose && !concurrent) {
						printSeederHeader(name, index, orderedNames.length, seeder.description)
					}
					const failedDeps = seeder.dependsOn.filter((dep) => failedSeeders.has(dep))
					if (failedDeps.length > 0) {
						results[index] = { name, status: 'skipped', failedDeps }
						failedSeeders.add(name)
						settled.add(name)
						if (verbose) printSeederSkipped(name, failedDeps, concurrent)
						continue
					}
					inFlight++
					executeSeeder(seeder, index).then(
						(ok) => {
							inFlight--
							settled.add(name)
							if (!ok && !continueOnFailure) stopped = true
							schedule()
						},
						(error: unknown) => {
							// A hook of runSeedersCore threw: start nothing more, and reject once
							// the seeders already running have settled
							inFlight--
							stopped = true
							failure ??= { error }
							schedule()
						},
					)
				}
				if (inFlight === 0) failure ? reject(failure.error) : resolve()
			}
			schedule()
		})

		if (printResults) {
			printResultsTable(results)
			printErrors(results)
			printSummary(results, performance.now() - runStartTime, concurrency)
		}
	} catch (error) {
		bodyError = { error }
	} finally {
		const cleanupErrors = await runCleanup()
		unregisterSignals()
		exitSeeding()
		if (bodyError) {
			printCleanupErrors(cleanupErrors)
		} else if (cleanupErrors.length > 0) {
			printCleanupErrors(cleanupErrors.slice(1))
			bodyError = { error: cleanupErrors[0] }
		}
	}
	if (bodyError) throw bodyError.error

	return {
		success: !results.some((r) => r.status === 'failed'),
		results: results as SeederResultFor<TSeeders>[],
		outputs,
	} as RunSeedersResult<TSeeders, TOptions>
}
