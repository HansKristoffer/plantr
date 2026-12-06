import { beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { join } from 'node:path'
import { faker as fakerDE } from '@faker-js/faker/locale/de'
import { createSeederInstance, runSeedersCore } from '../index.js'

// What runs, in which order, and what a run prints. Every test uses the public API only.

let logged: string[] = []
beforeEach(() => {
	logged = []
	spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
		logged.push(args.join(' '))
	})
	spyOn(console, 'error').mockImplementation(() => {})
})

/** a fails; b is independent; c depends on a; d depends on c */
function failingGraph() {
	const ran: string[] = []
	const { defineSeeder, runSeeders } = createSeederInstance()
	const a = defineSeeder({
		name: 'a',
		run: () => {
			ran.push('a')
			throw new Error('a broke')
		},
	})
	const b = defineSeeder({ name: 'b', run: () => void ran.push('b') })
	const c = defineSeeder({ name: 'c', dependsOn: [a], run: () => void ran.push('c') })
	const d = defineSeeder({ name: 'd', dependsOn: [c], run: () => void ran.push('d') })
	return {
		ran,
		run: (options: object) =>
			runSeeders([a, b, c, d], { verbose: false, printResults: false, ...options }),
	}
}

describe.each([1, 4])('failures at concurrency %d', (concurrency) => {
	it('stops at the first failure and leaves unstarted seeders pending', async () => {
		const { ran, run } = failingGraph()
		const { success, results } = await run({ concurrency })
		expect(success).toBe(false)
		expect(results.find((r) => r.name === 'a')?.status).toBe('failed')
		expect(results.find((r) => r.name === 'c')?.status).toBe('pending')
		expect(results.find((r) => r.name === 'd')?.status).toBe('pending')
		expect(ran).not.toContain('c')
	})

	it('with continueOnFailure, runs independent seeders and skips every dependent of a failure', async () => {
		const { ran, run } = failingGraph()
		const { success, results } = await run({ concurrency, continueOnFailure: true })
		expect(success).toBe(false)
		expect(results.map((r) => r.name)).toEqual(['a', 'b', 'c', 'd'])
		expect(results.map((r) => r.status)).toEqual(['failed', 'completed', 'skipped', 'skipped'])
		expect(results[2]).toMatchObject({ failedDeps: ['a'] })
		expect(results[3]).toMatchObject({ failedDeps: ['c'] })
		expect(ran.sort()).toEqual(['a', 'b'])
	})
})

it('prints each sequential seeder under a numbered header, in dependency order', async () => {
	const previous = process.env.NO_COLOR
	process.env.NO_COLOR = '1'
	try {
		const { run } = failingGraph()
		await run({ verbose: true, continueOnFailure: true })
	} finally {
		if (previous === undefined) delete process.env.NO_COLOR
		else process.env.NO_COLOR = previous
	}
	const output = logged
		.join('\n')
		.replace(/(in|after) \d+ms/g, '$1 Tms')
		.replace(/━+$/gm, '━')
	expect(output.split('\n')).toEqual([
		'',
		'🌱 Running Seeders (4 seeders)',
		'',
		'━━━ [1/4] a ━',
		'',
		'',
		'    ✗ Failed after Tms',
		'',
		'━━━ [2/4] b ━',
		'',
		'',
		'    ✓ Completed in Tms',
		'',
		'━━━ [3/4] c ━',
		'',
		'',
		'    ⊘ Skipped (depends on failed: a)',
		'',
		'━━━ [4/4] d ━',
		'',
		'',
		'    ⊘ Skipped (depends on failed: c)',
		'',
	])
})

it('shares the configured faker across sequential seeders when there is no fakerSeed', async () => {
	fakerDE.seed(5)
	const expected = [fakerDE.number.int(), fakerDE.number.int()]
	fakerDE.seed(5)
	const { defineSeeder, runSeeders } = createSeederInstance({ faker: fakerDE })
	const first = defineSeeder({ name: 'first', run: ({ faker }) => faker.number.int() })
	const second = defineSeeder({
		name: 'second',
		dependsOn: [first],
		run: ({ faker }) => faker.number.int(),
	})
	const run = await runSeeders([first, second], { verbose: false, printResults: false })
	expect(run.success && [run.outputs.first, run.outputs.second]).toEqual(expected)
})

describe('after SIGINT', () => {
	it('starts no further seeder, even when the running one finishes', async () => {
		const fixture = join(import.meta.dir, 'fixtures', 'signal-run.mjs')
		const child = Bun.spawn(
			[process.execPath, fixture, join(import.meta.dir, '..', 'index.ts'), 'finish-on-signal'],
			{ stdout: 'pipe', stderr: 'pipe' },
		)
		const reader = child.stdout.getReader()
		let stdout = ''
		while (!stdout.includes('ready')) {
			const { value, done } = await reader.read()
			if (done) break
			stdout += new TextDecoder().decode(value)
		}
		child.kill('SIGINT')
		expect(await child.exited).toBe(130)
		for (;;) {
			const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }))
			if (done) break
			stdout += new TextDecoder().decode(value)
		}
		expect(stdout.trim().split('\n')).toEqual(['ready', 'teardown connected', 'deferred'])
	})
})

it('rejects with a throwing runSeedersCore hook only after running seeders settle, and starts no more', async () => {
	const events: string[] = []
	const seeder = (name: string, dependsOn: string[] = []) => ({
		name,
		dependsOn,
		run: async () => {
			events.push(`start ${name}`)
			await Bun.sleep(20)
			events.push(`end ${name}`)
		},
	})
	const run = runSeedersCore(
		[seeder('slow'), seeder('broken'), seeder('after', ['slow'])],
		{
			context: () => ({}),
			teardown: () => void events.push('teardown'),
			createSeederScope: ({ name }) => {
				if (name === 'broken') throw new Error('scope boom')
				return { run: (fn) => fn() }
			},
		},
		{ concurrency: 2, verbose: false, printResults: false },
	)
	await expect(run).rejects.toThrow('scope boom')
	expect(events).toEqual(['start slow', 'end slow', 'teardown'])
})
