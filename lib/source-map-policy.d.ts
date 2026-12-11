export const CATEGORY: {
  readonly DANGEROUS: 'dangerous'
  readonly DATA_MAP: 'data-map'
  readonly FILE: 'file'
  readonly INVALID: 'invalid'
  readonly PROTOCOL_RELATIVE: 'protocol-relative'
  readonly RELATIVE: 'relative'
  readonly REMOTE: 'remote'
  readonly TRUNCATED: 'truncated'
  readonly UNSUPPORTED: 'unsupported'
}

export const ACTION: {
  readonly KEEP: 'keep'
  readonly REMOVE: 'remove'
}

export const DEFAULT_ALLOWED_SCHEMES: string[]
export const DEFAULT_BLOCKED_SCHEMES: string[]

export interface SourceMapPolicyOptions {
  all?: boolean
  allowDataJson?: boolean
  allowedSchemes?: string[]
  allowProtocolRelative?: boolean
  allowRelative?: boolean
  blockedSchemes?: string[]
  defaultAction?: 'keep' | 'remove'
  strict?: boolean
}

export interface SourceMapAddressVerdict {
  action: 'keep' | 'remove'
  category:
    | 'dangerous'
    | 'data-map'
    | 'file'
    | 'invalid'
    | 'protocol-relative'
    | 'relative'
    | 'remote'
    | 'unsupported'
  keep: boolean
  normalized: string
  obfuscated: boolean
  policy: {
    defaultAction: 'keep' | 'remove'
    strict: boolean
  } & Required<
    Omit<SourceMapPolicyOptions, 'all' | 'defaultAction' | 'strict'>
  >
  raw: string
  reachable: boolean
  reason: string
  scheme: null | string
}

export interface SourceMapAnnotationRecord {
  address: string
  addressEnd: number
  addressStart: number
  closed: boolean
  closeStart?: number
  end: number
  fullText: string
  kind: 'annotation'
  marker: string
  markerStart: number
  start: number
  truncated: boolean
  verdict: SourceMapAddressVerdict
}

export interface SourceMapFilterReport {
  blocked: number
  kept: number
  removed: number
  total: number
  truncated: number
}

export interface SourceMapFilterResult {
  css: string
  records: SourceMapAnnotationRecord[]
  report: SourceMapFilterReport
}

export class SourceMapPolicyError extends Error {
  report?: { violations: SourceMapAnnotationRecord[] }
  constructor(
    message: string,
    report?: { violations: SourceMapAnnotationRecord[] }
  )
}

export class SourceMapPolicy {
  readonly options: SourceMapAddressVerdict['policy']
  readonly rawOptions: SourceMapPolicyOptions
  constructor(options?: SourceMapPolicyOptions)
  classify(
    input: string,
    options?: SourceMapPolicyOptions
  ): SourceMapAddressVerdict
  classifyValue(
    input: string,
    options?: SourceMapPolicyOptions
  ): SourceMapAddressVerdict
  filter(
    css: string,
    options?: SourceMapPolicyOptions
  ): SourceMapFilterResult
  process(
    css: string,
    options?: SourceMapPolicyOptions
  ): SourceMapFilterResult
  scan(
    css: string,
    options?: SourceMapPolicyOptions
  ): SourceMapAnnotationRecord[]
}

export function createSourceMapPolicy(
  options?: SourceMapPolicyOptions
): SourceMapPolicy

export function normalizeSourceMapUrl(input: string): string

export function classifySourceMapUrl(
  input: string,
  options?: SourceMapPolicyOptions
): SourceMapAddressVerdict

export function classifySourceMapAddress(
  input: string,
  options?: SourceMapPolicyOptions
): SourceMapAddressVerdict

export function extractMappingValue(input: string): string

export function classifyMappingValue(
  input: string,
  options?: SourceMapPolicyOptions
): SourceMapAddressVerdict

export function isAnnotationText(text: string): boolean

export function scanSourceMapAnnotations(
  css: string,
  options?: SourceMapPolicyOptions
): SourceMapAnnotationRecord[]

export function filterSourceMapAnnotations(
  css: string,
  options?: SourceMapPolicyOptions
): SourceMapFilterResult

export function processSourceMapDocument(
  css: string,
  options?: SourceMapPolicyOptions
): SourceMapFilterResult
