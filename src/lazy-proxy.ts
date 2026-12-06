/**
 * A stand-in for the object `resolve()` returns, resolved on every access, so the real
 * one loads (or is chosen) only when first used. Methods come bound to it. Pass a
 * function `target` to make the stand-in callable.
 */
export function lazyProxy<T extends object>(resolve: () => T, target = {} as T): T {
	return new Proxy(target, {
		apply: (_target, thisArg, args) => Reflect.apply(resolve() as () => unknown, thisArg, args),
		get(_target, prop) {
			const instance = resolve()
			const value = Reflect.get(instance, prop, instance)
			return typeof value === 'function' && prop !== 'constructor' ? value.bind(instance) : value
		},
		set: (_target, prop, value) => {
			const instance = resolve()
			return Reflect.set(instance, prop, value, instance)
		},
		has: (_target, prop) => Reflect.has(resolve(), prop),
		ownKeys: () => Reflect.ownKeys(resolve()),
		getOwnPropertyDescriptor(_target, prop) {
			const desc = Reflect.getOwnPropertyDescriptor(resolve(), prop)
			return desc ? { ...desc, configurable: true } : undefined
		},
		getPrototypeOf: () => Reflect.getPrototypeOf(resolve()),
	})
}
