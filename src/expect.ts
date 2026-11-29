import assert, { AssertionError } from 'node:assert/strict'
import { createRequire } from 'node:module'
import { isDeepStrictEqual } from 'node:util'
import { inspectValue } from './formatting.js'

/** Constructor type accepted by `toThrow(...)` */
// biome-ignore lint/suspicious/noExplicitAny: matches Error constructors with arbitrary parameters
export type ErrorConstructor = abstract new (...args: any[]) => unknown

/** Any callable assertion function accepted by `createSeederInstance({ expect })` */
// biome-ignore lint/complexity/noBannedTypes: using Function preserves generic inference for callable expect implementations (bun:test, vitest, jest, custom)
export type AnyExpectFn = Function

/**
 * What an asymmetric matcher such as `expect.any(String)` returns. It is `any`, as in
 * `bun:test` and Vitest, so a matcher fits wherever an expected value does.
 */
// biome-ignore lint/suspicious/noExplicitAny: matches bun:test and Vitest, which type asymmetric matchers as any
export type AsymmetricMatcher = any

/** A `typeof` result, for `toBeTypeOf(...)` */
export type TypeOfName =
	| 'bigint'
	| 'boolean'
	| 'function'
	| 'number'
	| 'object'
	| 'string'
	| 'symbol'
	| 'undefined'

/**
 * Portable assertion matchers: the ones `bun:test` and Vitest share, which the
 * Node.js fallback implements too.
 */
export interface ExpectMatchers<T = unknown> {
	readonly not: ExpectMatchers<unknown>
	/** Matchers for the value the promise resolves to. Await the matcher call. */
	readonly resolves: ExpectMatchers<Awaited<T>>
	/** Matchers for the reason the promise rejects with. Await the matcher call. */
	readonly rejects: ExpectMatchers<unknown>
	toBe<E = T>(expected: E): void
	toEqual<E = T>(expected: E): void
	toStrictEqual<E = T>(expected: E): void
	toMatchObject(subset: object): void
	toBeDefined(): void
	toBeUndefined(): void
	toBeNull(): void
	toBeNaN(): void
	toBeTruthy(): void
	toBeFalsy(): void
	toBeInstanceOf(expected: ErrorConstructor): void
	toBeTypeOf(expected: TypeOfName): void
	toContain(expected: unknown): void
	toContainEqual(expected: unknown): void
	toHaveLength(length: number): void
	toHaveProperty(keyPath: string | number | readonly (string | number)[], value?: unknown): void
	toMatch(expected: string | RegExp): void
	toBeCloseTo(expected: number, numDigits?: number): void
	toBeGreaterThan(expected: number | bigint): void
	toBeGreaterThanOrEqual(expected: number | bigint): void
	toBeLessThan(expected: number | bigint): void
	toBeLessThanOrEqual(expected: number | bigint): void
	toSatisfy(predicate: (value: T) => boolean): void
	toThrow(expected?: string | RegExp | Error | ErrorConstructor): void
	toThrowError(expected?: string | RegExp | Error | ErrorConstructor): void
}

/** Asymmetric matchers on `expect`, for use inside `toEqual`, `toMatchObject` and friends */
export interface AsymmetricMatchers {
	/** Any value made by this constructor; `String`, `Number`, `Boolean`, `BigInt` and `Symbol` match primitives too */
	// biome-ignore lint/suspicious/noExplicitAny: accepts constructors and plain functions with any parameters
	any(type: ErrorConstructor | ((...args: any[]) => unknown)): AsymmetricMatcher
	/** Anything but `null` or `undefined` */
	anything(): AsymmetricMatcher
	/** An array holding each of these items (compared like `toEqual`), in any order */
	arrayContaining(expected: unknown[]): AsymmetricMatcher
	/** An object with these properties (compared like `toEqual`) */
	objectContaining(expected: object): AsymmetricMatcher
	/** A string containing this text */
	stringContaining(expected: string): AsymmetricMatcher
	/** A string matching this pattern; a string pattern is read as a regular expression */
	stringMatching(expected: string | RegExp): AsymmetricMatcher
	/** A number within `10 ** -numDigits / 2` of this one (`numDigits` defaults to 2) */
	closeTo(expected: number, numDigits?: number): AsymmetricMatcher
}

/** Portable `expect` function available in `BaseSeederContext` */
export interface ExpectFn extends AsymmetricMatchers {
	<T = unknown>(actual: T, message?: string): ExpectMatchers<T>
}

function isPlainObject(value: object): value is Record<string | symbol, unknown> {
	const proto = Object.getPrototypeOf(value)
	return proto === Object.prototype || proto === null
}

/**
 * Normalize values for `toEqual` semantics:
 * - Strip `undefined`-valued properties on plain objects (`{ a: 1, b: undefined }` equals `{ a: 1 }`)
 * - Treat sparse array holes as `undefined` (`[, 1]` equals `[undefined, 1]`)
 * - Preserve cycles, `Date`, `RegExp`, `Map`, `Set`, typed arrays, and class instances
 */
function normalizeForEqual(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
	if (value === null || typeof value !== 'object') return value
	if (seen.has(value)) return seen.get(value)

	if (Array.isArray(value)) {
		const normalized: unknown[] = new Array(value.length)
		seen.set(value, normalized)
		for (let i = 0; i < value.length; i++) {
			normalized[i] = normalizeForEqual(value[i], seen)
		}
		return normalized
	}

	if (isPlainObject(value)) {
		const normalized: Record<string | symbol, unknown> =
			Object.getPrototypeOf(value) === null ? Object.create(null) : {}
		seen.set(value, normalized)
		for (const key of Reflect.ownKeys(value)) {
			const desc = Object.getOwnPropertyDescriptor(value, key)
			if (!desc?.enumerable) continue
			const entryValue = value[key]
			if (entryValue !== undefined) {
				normalized[key] = normalizeForEqual(entryValue, seen)
			}
		}
		return normalized
	}

	return value
}

/** Shown by `node:util` and `Bun.inspect`, so a failed match prints `Any<String>` */
const inspectCustom = Symbol.for('nodejs.util.inspect.custom')

class Asymmetric {
	constructor(
		private readonly description: string,
		private readonly test: (actual: unknown) => boolean,
	) {}

	asymmetricMatch(actual: unknown): boolean {
		return this.test(actual)
	}

	toString(): string {
		return this.description
	}

	[inspectCustom](): string {
		return this.description
	}
}

/** Ours, or any jest-style matcher (Vitest, bun:test) that slipped into an expected value */
function isAsymmetric(value: unknown): value is { asymmetricMatch(actual: unknown): boolean } {
	return (
		value !== null &&
		typeof value === 'object' &&
		typeof (value as { asymmetricMatch?: unknown }).asymmetricMatch === 'function'
	)
}

function ownEnumerableKeys(value: object): (string | symbol)[] {
	return Reflect.ownKeys(value).filter(
		(key) => Object.getOwnPropertyDescriptor(value, key)?.enumerable,
	)
}

function emptyLike(value: object): Record<string | symbol, unknown> {
	return Object.getPrototypeOf(value) === null ? Object.create(null) : {}
}

/**
 * Copy `expected` with every asymmetric matcher that accepts its counterpart in `actual`
 * swapped for that counterpart, so `assert.deepStrictEqual` can compare the rest.
 * A matcher that does not accept stays in place and shows up in the diff.
 */
function withMatchedValues(
	actual: unknown,
	expected: unknown,
	seen = new WeakMap<object, unknown>(),
): unknown {
	if (isAsymmetric(expected)) return expected.asymmetricMatch(actual) ? actual : expected
	if (expected === null || typeof expected !== 'object') return expected
	if (seen.has(expected)) return seen.get(expected)

	if (Array.isArray(expected)) {
		if (!Array.isArray(actual)) return expected
		const copy: unknown[] = new Array(expected.length)
		seen.set(expected, copy)
		for (let i = 0; i < expected.length; i++) {
			if (i in expected) copy[i] = withMatchedValues(actual[i], expected[i], seen)
		}
		return copy
	}

	if (isPlainObject(expected)) {
		if (actual === null || typeof actual !== 'object') return expected
		const copy = emptyLike(expected)
		seen.set(expected, copy)
		const source = actual as Record<string | symbol, unknown>
		for (const key of ownEnumerableKeys(expected)) {
			copy[key] = withMatchedValues(source[key], expected[key], seen)
		}
		return copy
	}

	return expected
}

/** `toEqual` semantics, asymmetric matchers included, as a boolean */
function equals(actual: unknown, expected: unknown): boolean {
	const normalized = normalizeForEqual(actual)
	return isDeepStrictEqual(normalized, withMatchedValues(normalized, normalizeForEqual(expected)))
}

/**
 * The part of `actual` that `toMatchObject(subset)` compares: for each plain object in
 * `subset`, only the keys it names (own or inherited on `actual`); arrays element by
 * element when the lengths agree; anything else whole.
 */
function projectSubset(actual: unknown, subset: unknown, seen = new WeakSet<object>()): unknown {
	if (subset === null || typeof subset !== 'object' || isAsymmetric(subset)) return actual
	if (actual === null || typeof actual !== 'object' || seen.has(subset)) return actual
	seen.add(subset)

	if (Array.isArray(subset)) {
		if (!Array.isArray(actual) || actual.length !== subset.length) return actual
		return actual.map((item, i) => projectSubset(item, subset[i], seen))
	}
	if (!isPlainObject(subset) || Array.isArray(actual)) return actual

	const source = actual as Record<string | symbol, unknown>
	const projected = emptyLike(subset)
	for (const key of ownEnumerableKeys(subset)) {
		if (key in source) projected[key] = projectSubset(source[key], subset[key], seen)
	}
	return projected
}

/** `'a.b[0]'`, `['a', 'b', 0]` or `0` as path segments for `toHaveProperty` */
function propertyPath(
	keyPath: string | number | readonly (string | number)[],
): (string | number)[] {
	if (typeof keyPath === 'number') return [keyPath]
	if (typeof keyPath !== 'string') return [...keyPath]
	return keyPath
		.replace(/\[(\d+)\]/g, '.$1')
		.split('.')
		.filter((segment) => segment !== '')
}

function isCloseTo(actual: number, expected: number, numDigits: number): boolean {
	if (actual === expected) return true
	return Math.abs(expected - actual) < 10 ** -numDigits / 2
}

function isInstanceOf(value: unknown, type: unknown): boolean {
	switch (type) {
		case String:
			return typeof value === 'string' || value instanceof String
		case Number:
			return typeof value === 'number' || value instanceof Number
		case Boolean:
			return typeof value === 'boolean' || value instanceof Boolean
		case BigInt:
			return typeof value === 'bigint'
		case Symbol:
			return typeof value === 'symbol'
		case Function:
			return typeof value === 'function'
		case Object:
			return value !== null && typeof value === 'object'
		default:
			return typeof type === 'function' && value instanceof type
	}
}

function freshRegExp(pattern: RegExp): RegExp {
	return pattern.global || pattern.sticky ? new RegExp(pattern.source, pattern.flags) : pattern
}

const asymmetricMatchers: AsymmetricMatchers = {
	any: (type) => new Asymmetric(`Any<${type.name}>`, (actual) => isInstanceOf(actual, type)),
	anything: () => new Asymmetric('Anything', (actual) => actual !== null && actual !== undefined),
	arrayContaining: (expected) =>
		new Asymmetric(
			`ArrayContaining ${inspectValue(expected)}`,
			(actual) =>
				Array.isArray(actual) && expected.every((item) => actual.some((a) => equals(a, item))),
		),
	objectContaining: (expected) =>
		new Asymmetric(`ObjectContaining ${inspectValue(expected)}`, (actual) => {
			if (actual === null || typeof actual !== 'object') return false
			const source = actual as Record<string | symbol, unknown>
			const wanted = expected as Record<string | symbol, unknown>
			return ownEnumerableKeys(expected).every(
				(key) => key in source && equals(source[key], wanted[key]),
			)
		}),
	stringContaining: (expected) =>
		new Asymmetric(
			`StringContaining ${inspectValue(expected)}`,
			(actual) => typeof actual === 'string' && actual.includes(expected),
		),
	stringMatching: (expected) => {
		const pattern = typeof expected === 'string' ? new RegExp(expected) : expected
		return new Asymmetric(
			`StringMatching ${pattern}`,
			(actual) => typeof actual === 'string' && freshRegExp(pattern).test(actual),
		)
	},
	closeTo: (expected, numDigits = 2) =>
		new Asymmetric(
			`NumberCloseTo ${expected} (${numDigits} digits)`,
			(actual) => typeof actual === 'number' && isCloseTo(actual, expected, numDigits),
		),
}

function sameValueZero(a: unknown, b: unknown): boolean {
	return a === b || (Number.isNaN(a) && Number.isNaN(b))
}

function containsValue(actual: unknown, expected: unknown): boolean {
	if (typeof actual === 'string') {
		return typeof expected === 'string' && actual.includes(expected)
	}
	if (Array.isArray(actual)) {
		return actual.includes(expected)
	}
	if (actual instanceof Set) {
		return actual.has(expected)
	}
	if (
		actual !== null &&
		actual !== undefined &&
		typeof (actual as Iterable<unknown>)[Symbol.iterator] === 'function'
	) {
		for (const item of actual as Iterable<unknown>) {
			if (sameValueZero(item, expected)) return true
		}
	}
	return false
}

function matchesThrown(
	thrown: unknown,
	expected: string | RegExp | Error | ErrorConstructor,
): boolean {
	if (typeof expected === 'string') {
		const errorMessage = thrown instanceof Error ? thrown.message : String(thrown)
		return errorMessage.includes(expected)
	}
	if (expected instanceof RegExp) {
		const errorMessage = thrown instanceof Error ? thrown.message : String(thrown)
		return freshRegExp(expected).test(errorMessage)
	}
	if (expected instanceof Error) {
		if (!(thrown instanceof Error)) return false
		if (expected.constructor !== Error && !(thrown instanceof expected.constructor)) return false
		return thrown.message === expected.message
	}
	if (typeof expected === 'function') {
		return thrown instanceof expected
	}
	return false
}

function failAssertion(
	defaultMessage: string,
	actual: unknown,
	expected: unknown,
	operator: string,
	customMessage?: string,
): never {
	throw new AssertionError({
		message: customMessage ?? defaultMessage,
		actual,
		expected,
		operator,
	})
}

/**
 * @param rejected `actual` is a rejection reason (`.rejects`), so `toThrow` matches it
 * directly instead of calling it
 */
function createMatchers<T>(
	actual: T,
	message: string | undefined,
	negated: boolean,
	rejected = false,
): ExpectMatchers<T> {
	const check = (passed: boolean, description: string, expected: unknown, operator: string) => {
		if (negated ? passed : !passed) {
			failAssertion(
				`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}${description}`,
				actual,
				expected,
				negated ? `not ${operator}` : operator,
				message,
			)
		}
	}

	const compareDeep = (actualValue: unknown, expectedValue: unknown, operator: string) => {
		try {
			if (negated) {
				assert.notDeepStrictEqual(actualValue, expectedValue, message)
			} else {
				assert.deepStrictEqual(actualValue, expectedValue, message)
			}
		} catch (err) {
			if (err instanceof AssertionError) {
				failAssertion(
					err.message,
					actual,
					expectedValue,
					negated ? `not ${operator}` : operator,
					message,
				)
			}
			throw err
		}
	}

	const throwsLike = (expected?: string | RegExp | Error | ErrorConstructor): void => {
		if (!rejected && typeof actual !== 'function') {
			failAssertion(
				`Expected a function for toThrow, received ${typeof actual} (${inspectValue(actual)})`,
				actual,
				expected,
				'toThrow',
				message,
			)
		}
		let threw = rejected
		let thrown: unknown = rejected ? actual : undefined
		if (!rejected) {
			try {
				;(actual as () => unknown)()
			} catch (err) {
				threw = true
				thrown = err
			}
		}

		if (!threw) {
			if (!negated) {
				failAssertion(
					expected === undefined
						? 'Expected function to throw'
						: `Expected function to throw ${inspectValue(expected)}, but it did not throw`,
					undefined,
					expected,
					'toThrow',
					message,
				)
			}
			return
		}

		if (expected === undefined) {
			if (negated) {
				failAssertion(
					`Expected function not to throw, but it threw ${inspectValue(thrown)}`,
					thrown,
					undefined,
					'not toThrow',
					message,
				)
			}
			return
		}

		const matched = matchesThrown(thrown, expected)
		if (negated ? matched : !matched) {
			failAssertion(
				negated
					? `Expected function not to throw matching ${inspectValue(expected)}, but it threw ${inspectValue(thrown)}`
					: `Expected function to throw matching ${inspectValue(expected)}, but it threw ${inspectValue(thrown)}`,
				thrown,
				expected,
				negated ? 'not toThrow' : 'toThrow',
				message,
			)
		}
	}

	const checkComparison = (
		expected: number | bigint,
		operator: '>' | '>=' | '<' | '<=',
		label: string,
		compare: (a: number | bigint, b: number | bigint) => boolean,
	) => {
		if (typeof actual !== 'number' && typeof actual !== 'bigint') {
			failAssertion(
				`Expected a number or bigint, received ${typeof actual} (${inspectValue(actual)})`,
				actual,
				expected,
				operator,
				message,
			)
		}
		const passed = compare(actual, expected)
		if (negated ? passed : !passed) {
			failAssertion(
				`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}${label} ${inspectValue(expected)}`,
				actual,
				expected,
				negated ? `not ${operator}` : operator,
				message,
			)
		}
	}

	return {
		get not(): ExpectMatchers<unknown> {
			return createMatchers(actual as unknown, message, !negated, rejected)
		},

		get resolves(): ExpectMatchers<Awaited<T>> {
			return createPromiseMatchers(actual, message, negated, 'resolves') as ExpectMatchers<
				Awaited<T>
			>
		},

		get rejects(): ExpectMatchers<unknown> {
			return createPromiseMatchers(actual, message, negated, 'rejects')
		},

		toBe<E = T>(expected: E): void {
			if (negated) {
				assert.notStrictEqual(actual, expected, message)
			} else {
				assert.strictEqual(actual, expected, message)
			}
		},

		toEqual<E = T>(expected: E): void {
			const normalized = normalizeForEqual(actual)
			compareDeep(normalized, withMatchedValues(normalized, normalizeForEqual(expected)), 'toEqual')
		},

		toStrictEqual<E = T>(expected: E): void {
			compareDeep(actual, withMatchedValues(actual, expected), 'toStrictEqual')
		},

		toMatchObject(subset: object): void {
			if (actual === null || typeof actual !== 'object') {
				failAssertion(
					`Expected an object for toMatchObject, received ${inspectValue(actual)}`,
					actual,
					subset,
					'toMatchObject',
					message,
				)
			}
			const projected = projectSubset(actual, subset)
			compareDeep(projected, withMatchedValues(projected, subset), 'toMatchObject')
		},

		toBeDefined(): void {
			const isDefined = actual !== undefined
			if (negated ? isDefined : !isDefined) {
				failAssertion(
					negated
						? `Expected ${inspectValue(actual)} to be undefined`
						: 'Expected value to be defined, received undefined',
					actual,
					undefined,
					negated ? 'not toBeDefined' : 'toBeDefined',
					message,
				)
			}
		},

		toBeUndefined(): void {
			if (negated) {
				assert.notStrictEqual(actual, undefined, message)
			} else {
				assert.strictEqual(actual, undefined, message)
			}
		},

		toBeNull(): void {
			if (negated) {
				assert.notStrictEqual(actual, null, message)
			} else {
				assert.strictEqual(actual, null, message)
			}
		},

		toBeTruthy(): void {
			const isTruthy = Boolean(actual)
			if (negated ? isTruthy : !isTruthy) {
				failAssertion(
					`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}to be truthy`,
					actual,
					!negated,
					negated ? 'not toBeTruthy' : 'toBeTruthy',
					message,
				)
			}
		},

		toBeFalsy(): void {
			const isFalsy = !actual
			if (negated ? isFalsy : !isFalsy) {
				failAssertion(
					`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}to be falsy`,
					actual,
					negated,
					negated ? 'not toBeFalsy' : 'toBeFalsy',
					message,
				)
			}
		},

		toBeNaN(): void {
			check(Number.isNaN(actual), 'to be NaN', Number.NaN, 'toBeNaN')
		},

		toBeInstanceOf(expected: ErrorConstructor): void {
			check(
				actual instanceof expected,
				`to be an instance of ${expected.name || inspectValue(expected)}`,
				expected,
				'toBeInstanceOf',
			)
		},

		toBeTypeOf(expected: TypeOfName): void {
			check(typeof actual === expected, `to be of type ${expected}`, expected, 'toBeTypeOf')
		},

		toContainEqual(expected: unknown): void {
			if (
				actual === null ||
				actual === undefined ||
				typeof (actual as unknown as Iterable<unknown>)[Symbol.iterator] !== 'function'
			) {
				failAssertion(
					`Expected an iterable for toContainEqual, received ${inspectValue(actual)}`,
					actual,
					expected,
					'toContainEqual',
					message,
				)
			}
			const passed = [...(actual as unknown as Iterable<unknown>)].some((item) =>
				equals(item, expected),
			)
			check(
				passed,
				`to contain an item equal to ${inspectValue(expected)}`,
				expected,
				'toContainEqual',
			)
		},

		toHaveProperty(
			keyPath: string | number | readonly (string | number)[],
			...value: [unknown?]
		): void {
			let current: unknown = actual
			let found = true
			for (const segment of propertyPath(keyPath)) {
				if (current === null || current === undefined || !(segment in Object(current))) {
					found = false
					break
				}
				current = (current as Record<string | number, unknown>)[segment]
			}
			const withValue = value.length > 0
			const passed = found && (!withValue || equals(current, value[0]))
			check(
				passed,
				`to have property ${inspectValue(keyPath)}${withValue ? ` equal to ${inspectValue(value[0])}` : ''}${found && withValue ? `, received ${inspectValue(current)}` : ''}`,
				withValue ? value[0] : keyPath,
				'toHaveProperty',
			)
		},

		toBeCloseTo(expected: number, numDigits = 2): void {
			if (typeof actual !== 'number') {
				failAssertion(
					`Expected a number for toBeCloseTo, received ${typeof actual} (${inspectValue(actual)})`,
					actual,
					expected,
					'toBeCloseTo',
					message,
				)
			}
			check(
				isCloseTo(actual, expected, numDigits),
				`to be close to ${expected} (${numDigits} digits)`,
				expected,
				'toBeCloseTo',
			)
		},

		toSatisfy(predicate: (value: T) => boolean): void {
			check(Boolean(predicate(actual)), 'to satisfy the predicate', predicate, 'toSatisfy')
		},

		toContain(expected: unknown): void {
			const passed = containsValue(actual, expected)
			if (negated ? passed : !passed) {
				failAssertion(
					`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}to contain ${inspectValue(expected)}`,
					actual,
					expected,
					negated ? 'not toContain' : 'toContain',
					message,
				)
			}
		},

		toHaveLength(length: number): void {
			const actualLength =
				actual !== null && actual !== undefined
					? (actual as Record<string, unknown>).length
					: undefined
			if (typeof actualLength !== 'number') {
				failAssertion(
					`Expected ${inspectValue(actual)} to have a numeric length property`,
					actual,
					length,
					'toHaveLength',
					message,
				)
			}
			if (negated) {
				if (actualLength === length) {
					failAssertion(
						`Expected ${inspectValue(actual)} not to have length ${length}`,
						actualLength,
						length,
						'not toHaveLength',
						message,
					)
				}
			} else {
				assert.strictEqual(
					actualLength,
					length,
					message ??
						`Expected ${inspectValue(actual)} to have length ${length}, received ${actualLength}`,
				)
			}
		},

		toMatch(expected: string | RegExp): void {
			if (typeof actual !== 'string') {
				failAssertion(
					`Expected a string for toMatch, received ${typeof actual} (${inspectValue(actual)})`,
					actual,
					expected,
					'toMatch',
					message,
				)
			}
			const passed =
				expected instanceof RegExp ? freshRegExp(expected).test(actual) : actual.includes(expected)
			if (negated ? passed : !passed) {
				failAssertion(
					`Expected ${inspectValue(actual)} ${negated ? 'not ' : ''}to match ${inspectValue(expected)}`,
					actual,
					expected,
					negated ? 'not toMatch' : 'toMatch',
					message,
				)
			}
		},

		toBeGreaterThan(expected: number | bigint): void {
			checkComparison(expected, '>', 'to be greater than', (a, b) => a > b)
		},

		toBeGreaterThanOrEqual(expected: number | bigint): void {
			checkComparison(expected, '>=', 'to be greater than or equal to', (a, b) => a >= b)
		},

		toBeLessThan(expected: number | bigint): void {
			checkComparison(expected, '<', 'to be less than', (a, b) => a < b)
		},

		toBeLessThanOrEqual(expected: number | bigint): void {
			checkComparison(expected, '<=', 'to be less than or equal to', (a, b) => a <= b)
		},

		toThrow(expected?: string | RegExp | Error | ErrorConstructor): void {
			throwsLike(expected)
		},

		toThrowError(expected?: string | RegExp | Error | ErrorConstructor): void {
			throwsLike(expected)
		},
	}
}

let matcherNames: string[] | undefined

/** Every matcher name, `not`, `resolves` and `rejects` aside */
function getMatcherNames(): string[] {
	matcherNames ??= Object.keys(createMatchers(undefined, undefined, false)).filter(
		(name) => name !== 'not' && name !== 'resolves' && name !== 'rejects',
	)
	return matcherNames
}

/**
 * `.resolves` / `.rejects`: each matcher waits for the promise, then runs on the value
 * it resolved to (or the reason it rejected with) and returns a promise.
 */
function createPromiseMatchers(
	promise: unknown,
	message: string | undefined,
	negated: boolean,
	mode: 'resolves' | 'rejects',
): ExpectMatchers<unknown> {
	const settle = async (): Promise<unknown> => {
		if (typeof (promise as PromiseLike<unknown> | null)?.then !== 'function') {
			failAssertion(
				`Expected a promise for .${mode}, received ${inspectValue(promise)}`,
				promise,
				undefined,
				mode,
				message,
			)
		}
		let outcome: { resolved: true; value: unknown } | { resolved: false; reason: unknown }
		try {
			outcome = { resolved: true, value: await promise }
		} catch (reason) {
			outcome = { resolved: false, reason }
		}
		if (mode === 'resolves' && !outcome.resolved) {
			failAssertion(
				`Expected promise to resolve, but it rejected with ${inspectValue(outcome.reason)}`,
				outcome.reason,
				undefined,
				mode,
				message,
			)
		}
		if (mode === 'rejects' && outcome.resolved) {
			failAssertion(
				`Expected promise to reject, but it resolved with ${inspectValue(outcome.value)}`,
				outcome.value,
				undefined,
				mode,
				message,
			)
		}
		return outcome.resolved ? outcome.value : outcome.reason
	}

	const matchers: Record<string, unknown> = {}
	for (const name of getMatcherNames()) {
		matchers[name] = async (...args: unknown[]): Promise<void> => {
			const settled = await settle()
			const target = createMatchers(settled, message, negated, mode === 'rejects')
			;(target[name as keyof typeof target] as (...matcherArgs: unknown[]) => void)(...args)
		}
	}
	Object.defineProperty(matchers, 'not', {
		enumerable: true,
		get: () => createPromiseMatchers(promise, message, !negated, mode),
	})
	return matchers as unknown as ExpectMatchers<unknown>
}

/**
 * Create a zero-dependency `expect` implementation backed by `node:assert/strict`.
 * Used automatically on Node.js when no custom `expect` is passed to `createSeederInstance`.
 */
export function createNodeExpect(): ExpectFn {
	const nodeExpect = <T = unknown>(actual: T, message?: string): ExpectMatchers<T> =>
		createMatchers(actual, message, false)
	return Object.assign(nodeExpect, asymmetricMatchers)
}

let cachedDefaultExpect: ExpectFn | undefined

function loadBunExpect(): ExpectFn | undefined {
	if (typeof (globalThis as { Bun?: unknown }).Bun === 'undefined') return undefined
	try {
		const req = createRequire(import.meta.url)
		// Dynamic specifier prevents bundlers and Node static analysis from resolving 'bun:test'
		const specifier = ['bun', 'test'].join(':')
		const mod = req(specifier) as { expect?: ExpectFn }
		if (typeof mod.expect === 'function') return mod.expect
	} catch {
		// Fall back to the Node implementation if bun:test cannot be loaded
	}
	return undefined
}

/**
 * Synchronously resolve the default `expect` function for the active runtime:
 * `bun:test`'s `expect` on Bun, or the built-in `node:assert/strict` implementation on Node.js.
 */
export function getDefaultExpect(): ExpectFn {
	if (!cachedDefaultExpect) {
		cachedDefaultExpect = loadBunExpect() ?? createNodeExpect()
	}
	return cachedDefaultExpect
}

/**
 * Runtime-safe `expect` export: lazily delegates to `bun:test`'s `expect` on Bun
 * and the built-in `node:assert/strict` fallback on Node.js.
 */
const expectTarget = (() => {
	throw new Error('unreachable')
}) as unknown as ExpectFn

export const expect: ExpectFn = new Proxy(expectTarget, {
	apply(_target, thisArg, args) {
		return Reflect.apply(getDefaultExpect(), thisArg, args)
	},
	get(_target, prop) {
		const impl = getDefaultExpect()
		const value = Reflect.get(impl, prop, impl)
		return typeof value === 'function' ? value.bind(impl) : value
	},
	has(_target, prop) {
		return Reflect.has(getDefaultExpect(), prop)
	},
	ownKeys() {
		return Reflect.ownKeys(getDefaultExpect())
	},
	getOwnPropertyDescriptor(_target, prop) {
		const desc = Reflect.getOwnPropertyDescriptor(getDefaultExpect(), prop)
		return desc ? { ...desc, configurable: true } : undefined
	},
	getPrototypeOf() {
		return Reflect.getPrototypeOf(getDefaultExpect())
	},
})
