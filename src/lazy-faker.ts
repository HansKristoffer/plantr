import { createRequire } from 'node:module'
import type { Faker } from '@faker-js/faker'
import { lazyProxy } from './lazy-proxy.js'

let loadedFaker: Faker | undefined

/**
 * Synchronously load the default English Faker instance on first access.
 * Defers the ~35ms locale initialization cost until a seeder actually uses `faker`.
 */
export function getDefaultFaker(): Faker {
	loadedFaker ??= (createRequire(import.meta.url)('@faker-js/faker/locale/en') as { faker: Faker })
		.faker
	return loadedFaker
}

/**
 * Lazy proxy for the default English Faker instance.
 * Importing `plantr` does not pay the faker load cost until a property is accessed.
 */
export const lazyFaker: Faker = lazyProxy(getDefaultFaker)
