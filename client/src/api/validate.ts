/**
 * Small runtime readers for API response validation. Each reader checks one
 * value and throws a ResponseValidationError naming its path (for example
 * `matches[0].teams[1].shortName`). Nothing is coerced or defaulted.
 */
import { isRecord } from './http'

/** Largest value of a PostgreSQL integer column (the backend's INT4_MAX). */
export const INT4_MAX = 2_147_483_647

export class ResponseValidationError extends Error {
  readonly path: string

  constructor(path: string, problem: string) {
    super(`${path} ${problem}`)
    this.name = 'ResponseValidationError'
    this.path = path
  }
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'an array'
  if (typeof value === 'string') return `the string ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return typeof value
}

export function invalid(path: string, problem: string): never {
  throw new ResponseValidationError(path, problem)
}

function expected(path: string, what: string, value: unknown): never {
  return invalid(path, `must be ${what}, got ${describe(value)}`)
}

export function readRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) expected(path, 'an object', value)
  return value
}

/** The property `key` of `record`; a missing property is an error (null is returned as is). */
export function field(record: Record<string, unknown>, key: string, path: string): unknown {
  if (!Object.hasOwn(record, key)) invalid(`${path}.${key}`, 'is missing')
  return record[key]
}

export function readArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) expected(path, 'an array', value)
  return value
}

export function readString(value: unknown, path: string, options: { nonEmpty?: boolean } = {}): string {
  if (typeof value !== 'string') expected(path, 'a string', value)
  if (options.nonEmpty && value.length === 0) invalid(path, 'must not be empty')
  return value
}

export function readBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') expected(path, 'a boolean', value)
  return value
}

export function readInt(value: unknown, path: string, min: number, max: number = INT4_MAX): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) expected(path, 'an integer', value)
  if (value < min || value > max) invalid(path, `must be from ${min} to ${max}, got ${value}`)
  return value
}

export function readFiniteNumber(value: unknown, path: string, min: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) expected(path, 'a finite number', value)
  if (value < min) invalid(path, `must be at least ${min}, got ${value}`)
  return value
}

export function readOneOf<const T extends string | number>(value: unknown, path: string, options: readonly T[]): T {
  if (!(options as readonly unknown[]).includes(value)) {
    expected(path, `one of ${options.map((option) => JSON.stringify(option)).join(', ')}`, value)
  }
  return value as T
}

/** `read(value)` unless the value is null. A missing property is still an error (see `field`). */
export function readNullable<T>(value: unknown, path: string, read: (value: unknown, path: string) => T): T | null {
  return value === null ? null : read(value, path)
}
