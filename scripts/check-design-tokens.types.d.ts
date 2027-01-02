// Types for scripts/check-design-tokens.mjs, so tests/unit/design-tokens.test.ts
// can import it under `strict` (slice 74). An ambient declaration in a .ts
// file, so ESLint reads it with the TypeScript parser.
declare module '@/scripts/check-design-tokens.mjs' {
  export type Rgba = [number, number, number, number]
  export interface Usage { fontSizes: Set<string>; radii: Set<string>; shadows: Set<string> }
  export interface PairResult { text: string; ground: string; where: string; ratio: number }

  export const MODULES: string[]
  export const PAGES: string[]
  export const LIMITS: { fontSizes: number; radii: number; shadows: number }
  export const PAIRS: ([string, string, string] | [string, string, string, string])[]
  export const PRIMARY_ACTIONS: [string, string][]
  export const SCOPED_ROLES: Record<string, string[]>
  export const RING_PAIRS: [string, string, string][]
  export const RING_FLOOR: number
  export const MOTION_INFINITE: string[]

  export function parseColour(value: string): Rgba | null
  export function composite(top: Rgba, below: Rgba): Rgba
  export function contrastRatio(a: Rgba, b: Rgba): number
  export function parseTokens(css: string): Record<string, string>
  export function resolveToken(tokens: Record<string, string>, name: string, seen?: Set<string>): string
  export function checkPairs(tokens: Record<string, string>, pairs?: typeof PAIRS): PairResult[]
  export function rules(css: string): { selector: string; body: string }[]
  export function auditModule(css: string, pairs?: typeof PAIRS): { problems: string[]; used: Usage }
  export function auditPrimaries(read: (file: string) => string, primaries?: [string, string][]): string[]
  export function auditType(source: string): string[]
  export function auditPage(tsx: string): string[]
  export function nestedRules(css: string): { selector: string; body: string; outer: string[] }[]
  export function auditMotion(css: string, opts?: { infinite?: boolean }): string[]
}
