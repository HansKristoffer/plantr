import { expect as bunExpect, describe, it } from 'bun:test'
import { AssertionError } from 'node:assert/strict'
import {
	createNodeExpect,
	expect as defaultExpect,
	type ExpectFn,
	getDefaultExpect,
} from './expect.js'
import { inspectValue } from './formatting.js'

describe('expect (Node fallback & runtime resolution)', () => {
	const nodeExpect = createNodeExpect()

	describe('runtime resolution on Bun', () => {
		it('should resolve bun:test expect as default on Bun', () => {
			bunExpect(getDefaultExpect()).toBe(bunExpect)
			defaultExpect(1 + 1).toBe(2)
			defaultExpect({ a: 1 }).toEqual({ a: 1 })
			// Proxy forwards bun:test static properties like expect.any
			const anyString = (defaultExpect as unknown as typeof bunExpect).any(String)
			bunExpect({ name: 'Ada' }).toEqual({ name: anyString })
		})
	})

	describe('inspectValue', () => {
		it('should inspect values on Bun and fall back to node:util inspect when Bun is absent', () => {
			const err = new Error('boom', { cause: new Error('inner cause') })
			const bunOut = inspectValue(err, { colors: false })
			bunExpect(bunOut).toContain('boom')
			bunExpect(bunOut).toContain('inner cause')

			const g = globalThis as { Bun?: unknown }
			const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'Bun')
			if (descriptor?.configurable) {
				const originalBun = g.Bun
				try {
					Object.defineProperty(globalThis, 'Bun', {
						value: undefined,
						configurable: true,
						writable: true,
					})
					const nodeOut = inspectValue(err, { colors: false })
					bunExpect(nodeOut).toContain('boom')
					bunExpect(nodeOut).toContain('inner cause')
				} finally {
					Object.defineProperty(globalThis, 'Bun', {
						...descriptor,
						value: originalBun,
					})
				}
			}
		})
	})

	describe('createNodeExpect matchers', () => {
		it('toBe / .not.toBe', () => {
			nodeExpect(42).toBe(42)
			nodeExpect(Number.NaN).toBe(Number.NaN)
			nodeExpect(42).not.toBe(43)
			nodeExpect(-0).not.toBe(+0)
			nodeExpect(42).not.not.toBe(42)

			bunExpect(() => nodeExpect(1).toBe(2)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(1).not.toBe(1)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(1, 'custom toBe message').toBe(2)).toThrow('custom toBe message')
		})

		it('toEqual / .not.toEqual', () => {
			nodeExpect({ a: 1, b: [2, 3] }).toEqual({ a: 1, b: [2, 3] })
			// Plain object undefined properties are ignored by toEqual
			nodeExpect({ a: 1, b: undefined }).toEqual({ a: 1 })
			nodeExpect({ a: 1 }).toEqual({ a: 1, b: undefined })
			// Sparse array holes equal undefined in toEqual
			const sparse = new Array<number | undefined>(3)
			sparse[0] = 1
			sparse[2] = 3
			nodeExpect(sparse).toEqual([1, undefined, 3])
			// Built-ins
			nodeExpect(new Date('2025-01-01T00:00:00Z')).toEqual(new Date('2025-01-01T00:00:00Z'))
			nodeExpect(new Set([1, 2])).toEqual(new Set([1, 2]))
			nodeExpect(new Map([['a', 1]])).toEqual(new Map([['a', 1]]))
			// Circular objects do not overflow
			const a: Record<string, unknown> = { x: 1 }
			a.self = a
			const b: Record<string, unknown> = { x: 1 }
			b.self = b
			nodeExpect(a).toEqual(b)

			nodeExpect({ a: 1 }).not.toEqual({ a: 2 })
			bunExpect(() => nodeExpect({ a: 1 }).toEqual({ a: 2 })).toThrow(AssertionError)
			bunExpect(() => nodeExpect({ a: 1, b: undefined }).not.toEqual({ a: 1 })).toThrow(
				AssertionError,
			)
		})

		it('toStrictEqual / .not.toStrictEqual', () => {
			nodeExpect({ a: 1, b: [2] }).toStrictEqual({ a: 1, b: [2] })
			nodeExpect({ a: 1, b: undefined }).not.toStrictEqual({ a: 1 })
			const sparse = new Array<number | undefined>(3)
			sparse[0] = 1
			sparse[2] = 3
			nodeExpect(sparse).not.toStrictEqual([1, undefined, 3])

			bunExpect(() => nodeExpect({ a: 1, b: undefined }).toStrictEqual({ a: 1 })).toThrow(
				AssertionError,
			)
			bunExpect(() => nodeExpect({ a: 1 }).not.toStrictEqual({ a: 1 })).toThrow(AssertionError)
		})

		it('toBeDefined / toBeUndefined / toBeNull', () => {
			nodeExpect(0).toBeDefined()
			nodeExpect(null).toBeDefined()
			nodeExpect(undefined).not.toBeDefined()
			bunExpect(() => nodeExpect(undefined).toBeDefined()).toThrow(AssertionError)
			bunExpect(() => nodeExpect('x').not.toBeDefined()).toThrow(AssertionError)

			nodeExpect(undefined).toBeUndefined()
			nodeExpect(null).not.toBeUndefined()
			bunExpect(() => nodeExpect(null).toBeUndefined()).toThrow(AssertionError)
			bunExpect(() => nodeExpect(undefined).not.toBeUndefined()).toThrow(AssertionError)

			nodeExpect(null).toBeNull()
			nodeExpect(undefined).not.toBeNull()
			bunExpect(() => nodeExpect(undefined).toBeNull()).toThrow(AssertionError)
			bunExpect(() => nodeExpect(null).not.toBeNull()).toThrow(AssertionError)
		})

		it('toBeTruthy / toBeFalsy', () => {
			nodeExpect(1).toBeTruthy()
			nodeExpect('ok').toBeTruthy()
			nodeExpect(0).not.toBeTruthy()
			nodeExpect('').not.toBeTruthy()
			bunExpect(() => nodeExpect(0).toBeTruthy()).toThrow(AssertionError)
			bunExpect(() => nodeExpect(1).not.toBeTruthy()).toThrow(AssertionError)

			nodeExpect(0).toBeFalsy()
			nodeExpect('').toBeFalsy()
			nodeExpect(null).toBeFalsy()
			nodeExpect(undefined).toBeFalsy()
			nodeExpect(false).toBeFalsy()
			nodeExpect(1).not.toBeFalsy()
			bunExpect(() => nodeExpect('non-empty').toBeFalsy()).toThrow(AssertionError)
			bunExpect(() => nodeExpect(false).not.toBeFalsy()).toThrow(AssertionError)
		})

		it('toContain / .not.toContain', () => {
			nodeExpect('hello world').toContain('world')
			nodeExpect('hello world').not.toContain('mars')
			nodeExpect([1, 2, 3]).toContain(2)
			nodeExpect([Number.NaN]).toContain(Number.NaN)
			nodeExpect([1, 2, 3]).not.toContain(4)
			nodeExpect(new Set(['a', 'b'])).toContain('b')
			nodeExpect(new Set(['a', 'b'])).not.toContain('c')
			nodeExpect(new Uint8Array([10, 20])).toContain(20)
			nodeExpect(null).not.toContain('a')

			bunExpect(() => nodeExpect('hello').toContain('xyz')).toThrow(AssertionError)
			bunExpect(() => nodeExpect([1, 2]).toContain(3)).toThrow(AssertionError)
			bunExpect(() => nodeExpect([1, 2]).not.toContain(2)).toThrow(AssertionError)
		})

		it('toHaveLength / .not.toHaveLength', () => {
			nodeExpect([1, 2, 3]).toHaveLength(3)
			nodeExpect('abc').toHaveLength(3)
			nodeExpect({ length: 5 }).toHaveLength(5)
			nodeExpect([1, 2]).not.toHaveLength(3)

			bunExpect(() => nodeExpect([1, 2]).toHaveLength(3)).toThrow(AssertionError)
			bunExpect(() => nodeExpect([1, 2]).not.toHaveLength(2)).toThrow(AssertionError)
			bunExpect(() => nodeExpect({}).toHaveLength(0)).toThrow(AssertionError)
		})

		it('toMatch / .not.toMatch', () => {
			nodeExpect('hello world').toMatch('world')
			nodeExpect('hello world').toMatch(/^hello/)
			nodeExpect('hello world').not.toMatch(/^world/)
			nodeExpect('hello world').not.toMatch('mars')

			// Stateful /g regex does not corrupt consecutive assertions
			const globalRe = /foo/g
			nodeExpect('foo').toMatch(globalRe)
			nodeExpect('foo').toMatch(globalRe)

			bunExpect(() => nodeExpect('hello').toMatch(/xyz/)).toThrow(AssertionError)
			bunExpect(() => nodeExpect('hello').not.toMatch(/ell/)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(123 as unknown as string).toMatch('123')).toThrow(AssertionError)
		})

		it('numeric and bigint comparisons', () => {
			nodeExpect(5).toBeGreaterThan(3)
			nodeExpect(5).not.toBeGreaterThan(5)
			nodeExpect(5n).toBeGreaterThan(3n)
			nodeExpect(5n).toBeGreaterThan(3)

			nodeExpect(5).toBeGreaterThanOrEqual(5)
			nodeExpect(5).toBeGreaterThanOrEqual(4)
			nodeExpect(5).not.toBeGreaterThanOrEqual(6)

			nodeExpect(3).toBeLessThan(5)
			nodeExpect(3).not.toBeLessThan(3)
			nodeExpect(3n).toBeLessThan(5n)

			nodeExpect(3).toBeLessThanOrEqual(3)
			nodeExpect(3).toBeLessThanOrEqual(4)
			nodeExpect(3).not.toBeLessThanOrEqual(2)

			bunExpect(() => nodeExpect(3).toBeGreaterThan(5)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(3).toBeGreaterThanOrEqual(5)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(5).toBeLessThan(3)).toThrow(AssertionError)
			bunExpect(() => nodeExpect(5).toBeLessThanOrEqual(3)).toThrow(AssertionError)
			bunExpect(() => nodeExpect('5' as unknown as number).toBeGreaterThan(3)).toThrow(
				AssertionError,
			)
		})

		it('toThrow / .not.toThrow', () => {
			class CustomError extends Error {}

			nodeExpect(() => {
				throw new CustomError('something broke')
			}).toThrow()
			nodeExpect(() => {
				throw new CustomError('something broke')
			}).toThrow('something')
			nodeExpect(() => {
				throw new CustomError('something broke')
			}).toThrow(/broke$/)
			nodeExpect(() => {
				throw new CustomError('something broke')
			}).toThrow(CustomError)
			nodeExpect(() => {
				throw new CustomError('something broke')
			}).toThrow(new CustomError('something broke'))
			nodeExpect(() => {
				throw 'plain string error'
			}).toThrow('plain string')
			nodeExpect(() => {
				throw null
			}).toThrow()

			nodeExpect(() => 'ok').not.toThrow()
			nodeExpect(() => 'ok').not.toThrow('anything')
			nodeExpect(() => {
				throw new TypeError('wrong type')
			}).not.toThrow(RangeError)
			nodeExpect(() => {
				throw new Error('alpha')
			}).not.toThrow('beta')

			bunExpect(() => nodeExpect(() => 'ok').toThrow()).toThrow(AssertionError)
			bunExpect(() =>
				nodeExpect(() => {
					throw new Error('alpha')
				}).toThrow('beta'),
			).toThrow(AssertionError)
			bunExpect(() =>
				nodeExpect(() => {
					throw new TypeError('alpha')
				}).toThrow(RangeError),
			).toThrow(AssertionError)
			bunExpect(() =>
				nodeExpect(() => {
					throw new Error('alpha')
				}).not.toThrow(),
			).toThrow(AssertionError)
			bunExpect(() =>
				nodeExpect(() => {
					throw new Error('alpha')
				}).not.toThrow('alpha'),
			).toThrow(AssertionError)
			bunExpect(() => nodeExpect('not-a-fn' as unknown as () => void).toThrow()).toThrow(
				AssertionError,
			)
		})
	})

	describe('matchers bun:test and Vitest share: the fallback agrees with bun:test', () => {
		class Money {
			constructor(
				readonly amount: number,
				readonly currency: string,
			) {}
		}
		class NotFound extends Error {
			readonly code = 'NOT_FOUND'
		}
		// A fresh object per call: bun:test's toMatchObject writes matched asymmetric matchers into it
		const order = () => ({
			id: 'o1',
			total: new Money(1450, 'DKK'),
			lines: [
				{ sku: 'a', qty: 2 },
				{ sku: 'b', qty: 1 },
			],
			createdAt: new Date('2026-01-01T00:00:00Z'),
			note: undefined,
		})

		// Each case runs on bun:test's expect and on the fallback; both must pass, or both fail.
		const cases: [name: string, pass: boolean, run: (e: ExpectFn) => void | Promise<void>][] = [
			[
				'toMatchObject subset',
				true,
				(e) => e(order()).toMatchObject({ id: 'o1', total: { amount: 1450 } }),
			],
			[
				'toMatchObject class instance',
				true,
				(e) => e(order()).toMatchObject({ total: new Money(1450, 'DKK') }),
			],
			[
				'toMatchObject array subsets',
				true,
				(e) => e(order()).toMatchObject({ lines: [{ sku: 'a' }, { sku: 'b' }] }),
			],
			[
				'toMatchObject array length',
				false,
				(e) => e(order()).toMatchObject({ lines: [{ sku: 'a' }] }),
			],
			[
				'toMatchObject wrong value',
				false,
				(e) => e(order()).toMatchObject({ total: { amount: 1 } }),
			],
			['toMatchObject missing key', false, (e) => e(order()).toMatchObject({ missing: 1 })],
			[
				'toMatchObject undefined key present',
				true,
				(e) => e(order()).toMatchObject({ note: undefined }),
			],
			[
				'toMatchObject undefined key absent',
				false,
				(e) => e({ a: 1 }).toMatchObject({ b: undefined }),
			],
			[
				'toMatchObject date',
				true,
				(e) => e(order()).toMatchObject({ createdAt: new Date('2026-01-01T00:00:00Z') }),
			],
			[
				'toMatchObject error fields',
				true,
				(e) => e(new NotFound('gone')).toMatchObject({ code: 'NOT_FOUND', message: 'gone' }),
			],
			[
				'toMatchObject top-level array',
				true,
				(e) => e([{ id: 1, x: 2 }]).toMatchObject([{ id: 1 }]),
			],
			['not.toMatchObject', true, (e) => e(order()).not.toMatchObject({ id: 'o2' })],
			[
				'expect.any in toEqual',
				true,
				(e) =>
					e({ id: 'u1', n: 1, ok: false }).toEqual({
						id: e.any(String),
						n: e.any(Number),
						ok: e.any(Boolean),
					}),
			],
			['expect.any wrong type', false, (e) => e({ id: 1 }).toEqual({ id: e.any(String) })],
			[
				'expect.any class',
				true,
				(e) => e(order()).toMatchObject({ total: e.any(Money), createdAt: e.any(Date) }),
			],
			['expect.anything', true, (e) => e({ a: 0 }).toEqual({ a: e.anything() })],
			['expect.anything null', false, (e) => e({ a: null }).toEqual({ a: e.anything() })],
			[
				'expect.arrayContaining',
				true,
				(e) => e(['x', 'y', 'z']).toEqual(e.arrayContaining(['z', 'x'])),
			],
			[
				'expect.arrayContaining objects',
				true,
				(e) => e(order().lines).toEqual(e.arrayContaining([{ sku: 'b', qty: 1 }])),
			],
			[
				'expect.arrayContaining missing',
				false,
				(e) => e(['x']).toEqual(e.arrayContaining(['x', 'q'])),
			],
			[
				'expect.objectContaining',
				true,
				(e) => e(order()).toEqual(e.objectContaining({ id: 'o1', lines: e.any(Array) })),
			],
			[
				'expect.objectContaining wrong',
				false,
				(e) => e(order()).toEqual(e.objectContaining({ id: 'o2' })),
			],
			[
				'expect.stringContaining',
				true,
				(e) => e({ s: 'hello world' }).toEqual({ s: e.stringContaining('lo w') }),
			],
			[
				'expect.stringMatching',
				true,
				(e) => e(['abc-123']).toEqual([e.stringMatching(/^abc-\d+$/)]),
			],
			['expect.stringMatching string', false, (e) => e('abc').toEqual(e.stringMatching('^b'))],
			['expect.closeTo', true, (e) => e({ v: 0.1 + 0.2 }).toEqual({ v: e.closeTo(0.3, 5) })],
			['not.toEqual with matcher', true, (e) => e({ id: 1 }).not.toEqual({ id: e.any(String) })],
			[
				'toStrictEqual with matcher',
				true,
				(e) => e({ id: 'x' }).toStrictEqual({ id: e.any(String) }),
			],
			['toContainEqual', true, (e) => e(order().lines).toContainEqual({ sku: 'a', qty: 2 })],
			['toContainEqual missing', false, (e) => e(order().lines).toContainEqual({ sku: 'a' })],
			['toHaveProperty', true, (e) => e(order()).toHaveProperty('total.amount')],
			['toHaveProperty value', true, (e) => e(order()).toHaveProperty('lines[1].sku', 'b')],
			['toHaveProperty array path', true, (e) => e(order()).toHaveProperty(['lines', 0, 'qty'], 2)],
			['toHaveProperty wrong value', false, (e) => e(order()).toHaveProperty('total.amount', 1)],
			['toHaveProperty missing', false, (e) => e(order()).toHaveProperty('total.vat')],
			['toHaveProperty undefined value', true, (e) => e(order()).toHaveProperty('note', undefined)],
			['toBeInstanceOf', true, (e) => e(order().total).toBeInstanceOf(Money)],
			['toBeInstanceOf wrong', false, (e) => e(order()).toBeInstanceOf(Money)],
			['toBeTypeOf', true, (e) => e('x').toBeTypeOf('string')],
			['toBeTypeOf wrong', false, (e) => e(1).toBeTypeOf('string')],
			['toBeCloseTo', true, (e) => e(12440.231).toBeCloseTo(12440.23, 2)],
			['toBeCloseTo default digits', false, (e) => e(0.31).toBeCloseTo(0.3)],
			['not.toBeCloseTo', true, (e) => e(1).not.toBeCloseTo(2)],
			['toBeNaN', true, (e) => e(Number.NaN).toBeNaN()],
			['toBeNaN number', false, (e) => e(1).toBeNaN()],
			['toSatisfy', true, (e) => e(4).toSatisfy((n) => n % 2 === 0)],
			['toSatisfy false', false, (e) => e(3).toSatisfy((n) => n % 2 === 0)],
			[
				'toThrowError',
				true,
				(e) =>
					e(() => {
						throw new NotFound('gone')
					}).toThrowError(NotFound),
			],
			['resolves.toEqual', true, (e) => e(Promise.resolve({ a: 1 })).resolves.toEqual({ a: 1 })],
			['resolves.not.toBeNull', true, (e) => e(Promise.resolve(1)).resolves.not.toBeNull()],
			[
				'resolves on a rejection',
				false,
				(e) => e(Promise.reject(new Error('no'))).resolves.toBeDefined(),
			],
			[
				'rejects.toThrow',
				true,
				(e) => e(Promise.reject(new Error('already exists'))).rejects.toThrow(),
			],
			[
				'rejects.toThrow regex',
				true,
				(e) => e(Promise.reject(new Error('already exists'))).rejects.toThrow(/already/),
			],
			[
				'rejects.toThrow string',
				true,
				(e) => e(Promise.reject(new Error('already exists'))).rejects.toThrow('exists'),
			],
			[
				'rejects.toThrow class',
				true,
				(e) => e(Promise.reject(new NotFound('gone'))).rejects.toThrow(NotFound),
			],
			[
				'rejects.toThrow wrong message',
				false,
				(e) => e(Promise.reject(new Error('nope'))).rejects.toThrow(/already/),
			],
			[
				'rejects.toMatchObject',
				true,
				(e) => e(Promise.reject(new NotFound('gone'))).rejects.toMatchObject({ code: 'NOT_FOUND' }),
			],
			[
				'rejects.not.toThrow regex',
				true,
				(e) => e(Promise.reject(new Error('nope'))).rejects.not.toThrow(/already/),
			],
			['rejects on a resolution', false, (e) => e(Promise.resolve(1)).rejects.toThrow()],
			[
				'rejects from an async function',
				true,
				(e) =>
					e(
						(async () => {
							throw new Error('locked')
						})(),
					).rejects.toThrow('locked'),
			],
		]

		for (const [name, pass, run] of cases) {
			it(`${name}: ${pass ? 'passes' : 'fails'}`, async () => {
				const outcome = async (e: ExpectFn) => {
					try {
						await run(e)
						return 'passed'
					} catch (error) {
						return error
					}
				}
				const onBun = await outcome(bunExpect as unknown as ExpectFn)
				const onNode = await outcome(nodeExpect)
				bunExpect(onBun === 'passed').toBe(pass)
				if (pass) {
					bunExpect(onNode).toBe('passed')
				} else {
					bunExpect(onNode).toBeInstanceOf(AssertionError)
				}
			})
		}

		it('prints asymmetric matchers by name in a failure', () => {
			bunExpect(() => nodeExpect({ id: 1 }).toEqual({ id: nodeExpect.any(String) })).toThrow(
				/Any<String>/,
			)
		})

		it('refuses .resolves / .rejects on a value that is not a promise', async () => {
			await bunExpect(nodeExpect(1 as unknown).resolves.toBe(1)).rejects.toThrow(
				/Expected a promise for \.resolves/,
			)
		})
	})
})
