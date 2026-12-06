import { inspect as nodeInspect } from 'node:util'
import { isSeedUsageError } from './errors.js'
import type { TargetDescription } from './target.js'
import type {
	CompletedSeederResult,
	FailedSeederResult,
	SeederResult,
	SeederStatus,
} from './types.js'

type BunInspectGlobal = {
	Bun?: {
		inspect?: (value: unknown, options?: { colors?: boolean }) => string
	}
}

/**
 * Runtime-safe value inspection: uses `Bun.inspect` on Bun and falls back to
 * `node:util`'s `inspect` on Node.js.
 */
export function inspectValue(value: unknown, options?: { colors?: boolean }): string {
	const bunInspect = (globalThis as BunInspectGlobal).Bun?.inspect
	if (typeof bunInspect === 'function') {
		return options ? bunInspect(value, options) : bunInspect(value)
	}
	return nodeInspect(value, { colors: options?.colors ?? false })
}

/**
 * An error as the person running the seed should see it: a usage error by its message
 * alone, anything else in full (message, stack, `cause` and extra fields).
 */
export function formatError(error: unknown, options?: { colors?: boolean }): string {
	return isSeedUsageError(error) ? error.message : inspectValue(error, options)
}

/**
 * ANSI color codes for terminal output
 */
const colors = {
	reset: '\x1b[0m',
	bold: '\x1b[1m',
	dim: '\x1b[2m',
	red: '\x1b[31m',
	green: '\x1b[32m',
	yellow: '\x1b[33m',
	cyan: '\x1b[36m',
	white: '\x1b[37m',
	gray: '\x1b[90m',
} as const

export type ColorName = 'red' | 'green' | 'yellow' | 'cyan' | 'white' | 'gray' | 'dim'
export type StyleName = 'bold' | 'dim'

function supportsColor(): boolean {
	if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') return false
	if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0') return true
	return Boolean(process.stdout.isTTY)
}

/**
 * Simple colorize function for terminal output.
 * Respects `NO_COLOR`, `FORCE_COLOR`, and stdout TTY state.
 */
export function colorize(text: string, color: ColorName, style?: StyleName): string {
	if (!supportsColor()) return text
	let result = ''
	if (style === 'bold') result += colors.bold
	if (style === 'dim') result += colors.dim
	result += colors[color] + text + colors.reset
	return result
}

/**
 * Format duration in a human-readable way
 */
export function formatDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)}ms`
	if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
	return `${(ms / 60000).toFixed(1)}m`
}

const statusLabels: Record<SeederStatus, [label: string, color: ColorName]> = {
	completed: ['✓ Done', 'green'],
	failed: ['✗ Failed', 'red'],
	skipped: ['⊘ Skipped', 'yellow'],
	pending: ['○ Pending', 'gray'],
}

/**
 * Print a formatted table of seeder results
 */
export function printResultsTable(results: readonly SeederResult[]): void {
	if (results.length === 0) {
		console.log('No seeders registered')
		return
	}

	const durations = results.map((r) => ('durationMs' in r ? formatDuration(r.durationMs) : '-'))
	const widths = [
		Math.max('Seeder'.length, ...results.map((r) => r.name.length)),
		10, // fits "⊘ Skipped" and "○ Pending" with padding
		Math.max('Duration'.length, ...durations.map((d) => d.length)),
	]
	const border = (left: string, middle: string, right: string) =>
		`${left}${widths.map((w) => '─'.repeat(w + 2)).join(middle)}${right}`
	const header = ['Seeder', 'Status', 'Duration'].map((text, i) =>
		colorize(text.padEnd(widths[i]!), 'white', 'bold'),
	)

	console.log('')
	console.log(border('┌', '┬', '┐'))
	console.log(`│ ${header.join(' │ ')} │`)
	console.log(border('├', '┼', '┤'))
	results.forEach((result, i) => {
		const [label, color] = statusLabels[result.status]
		console.log(
			`│ ${result.name.padEnd(widths[0]!)} │ ${colorize(label.padEnd(widths[1]!), color)} │ ${colorize(durations[i]!.padEnd(widths[2]!), 'dim')} │`,
		)
	})
	console.log(border('└', '┴', '┘'))
	console.log('')
}

const escapeAnnotation = (text: string) =>
	text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')

/**
 * Print error details for failed seeders: the failing step, the full error (message,
 * stack, cause and own fields via Bun.inspect on Bun or util.inspect on Node.js) and
 * a hint when cached steps ran first.
 * Under GitHub Actions, also prints one `::error` annotation per failed seeder.
 */
export function printErrors(results: readonly SeederResult[]): void {
	const failed = results.filter((r) => r.status === 'failed')

	for (const result of failed) {
		const where = result.failedStep ? ` in step "${result.failedStep}"` : ''
		console.log(colorize(`❌ Seeder "${result.name}" failed${where}:`, 'red'))
		const details = formatError(result.error, { colors: supportsColor() })
		for (const line of details.split('\n')) console.log(`   ${line}`)
		if (result.cachedSteps.length > 0) {
			console.log(
				colorize(
					`   ${result.cachedSteps.length} earlier step(s) came from the cache: ${result.cachedSteps.join(', ')}. If they are stale, run this seeder fresh (CLI: --only ${result.name} --fresh).`,
					'yellow',
				),
			)
		}
		if (process.env.GITHUB_ACTIONS === 'true') {
			const title = `Seeder ${result.name} failed${where}`.replace(/[:,]/g, ' ')
			console.log(
				`::error title=${escapeAnnotation(title)}::${escapeAnnotation(result.error.message || 'failed')}`,
			)
		}
		console.log('')
	}
}

/**
 * Print errors thrown while cleaning up (cache flush, onAfterAll, teardown, deferred
 * cleanups) that are not rethrown, so a second failure is never silently lost.
 */
export function printCleanupErrors(errors: readonly unknown[]): void {
	for (const error of errors) {
		console.error(colorize('Cleanup after the run also failed:', 'red'))
		for (const line of formatError(error, { colors: supportsColor() }).split('\n')) {
			console.error(`   ${line}`)
		}
	}
}

/**
 * Print that `onFresh` is about to run, before the seeders
 */
export function printFreshReset(seeders: readonly string[], all: boolean): void {
	const which = all ? 'every seeder runs fresh' : `fresh: ${seeders.join(', ')}`
	console.log(colorize(`↺ onFresh (${which})`, 'yellow'))
	console.log('')
}

/**
 * Print seeder header before execution
 */
export function printSeederHeader(
	name: string,
	index: number,
	total: number,
	description?: string,
): void {
	const seederIndex = `[${index + 1}/${total}]`
	const headerLine = `━━━ ${seederIndex} ${name} ${'━'.repeat(Math.max(0, 50 - name.length - seederIndex.length))}`
	console.log(colorize(headerLine, 'cyan', 'bold'))
	if (description) {
		console.log(colorize(`    ${description}`, 'dim'))
	}
	console.log('')
}

/**
 * Print how a seeder ended. Concurrent seeders print one line tagged with the seeder's
 * name, since their output interleaves; a sequential one prints under its header.
 */
export function printSeederDone(
	name: string,
	durationMs: number,
	success: boolean,
	concurrent: boolean,
): void {
	const duration = formatDuration(durationMs)
	if (success) printSeederStatus(name, `✓ Completed in ${duration}`, 'green', concurrent)
	else printSeederStatus(name, `✗ Failed after ${duration}`, 'red', concurrent)
}

/** Print that a seeder is skipped because dependencies failed */
export function printSeederSkipped(
	name: string,
	failedDeps: readonly string[],
	concurrent: boolean,
): void {
	const status = `⊘ Skipped (depends on failed: ${failedDeps.join(', ')})`
	printSeederStatus(name, status, 'yellow', concurrent)
}

function printSeederStatus(
	name: string,
	status: string,
	color: ColorName,
	concurrent: boolean,
): void {
	if (concurrent) {
		console.log(`  ${colorize(`[${name}]`, 'cyan', 'bold')} ${colorize(status, color)}`)
	} else {
		console.log(`\n${colorize(`    ${status}`, color)}\n`)
	}
}

/** Print the banner a run or a dry run starts with: what runs, how many, and on which target */
export function printBanner(
	title: string,
	count: number,
	concurrency: number,
	target: TargetDescription | undefined,
	remoteNote: string,
): void {
	const parallel =
		concurrency > 1
			? `, concurrency: ${concurrency === Number.POSITIVE_INFINITY ? '∞' : concurrency}`
			: ''
	const where = target
		? ` ${colorize(`→ ${target.label}`, 'dim')}${target.local ? '' : ` ${colorize(remoteNote, 'yellow')}`}`
		: ''
	console.log(
		`\n${colorize(`🌱 ${title}`, 'cyan', 'bold')} ${colorize(`(${count} ${count === 1 ? 'seeder' : 'seeders'}${parallel})`, 'dim')}${where}\n`,
	)
}

/**
 * Print the final summary after all seeders complete
 */
export function printSummary(
	results: readonly SeederResult[],
	totalDurationMs: number,
	concurrency: number,
): void {
	const count = (status: SeederStatus) => results.filter((r) => r.status === status).length
	const [completed, failed, skipped, pending] = [
		count('completed'),
		count('failed'),
		count('skipped'),
		count('pending'),
	]
	const ran = results.filter(
		(r): r is CompletedSeederResult | FailedSeederResult => 'durationMs' in r,
	)
	const cachedCount = ran.reduce((sum, r) => sum + r.cachedSteps.length, 0)
	const totalWorkMs = ran.reduce((sum, r) => sum + r.durationMs, 0)

	const durationSuffix = ` in ${formatDuration(totalDurationMs)}`
	const speedupSuffix =
		concurrency > 1 && totalDurationMs > 0 && totalWorkMs > totalDurationMs * 1.1
			? ` ${colorize(`(${formatDuration(totalWorkMs)} work, ${(totalWorkMs / totalDurationMs).toFixed(1)}× faster)`, 'dim')}`
			: ''
	const cacheSuffix =
		cachedCount > 0
			? ` ${colorize(`(${cachedCount} cached ${cachedCount === 1 ? 'step' : 'steps'})`, 'cyan')}`
			: ''

	if (failed > 0 || skipped > 0) {
		const parts = [`${completed} completed`]
		if (failed > 0) parts.push(`${failed} failed`)
		if (skipped > 0) parts.push(`${skipped} skipped`)
		if (pending > 0) parts.push(`${pending} pending`)
		console.log(colorize(`Seeding failed: ${parts.join(', ')}${durationSuffix}`, 'red'))
	} else {
		console.log(
			`${colorize('✓ Seeding complete:', 'green')} ${completed} ${completed === 1 ? 'seeder' : 'seeders'} executed successfully${durationSuffix}${speedupSuffix}${cacheSuffix}\n`,
		)
	}
}
