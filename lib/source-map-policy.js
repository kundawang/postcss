'use strict'

/**
 * Unified SourceMap address policy.
 *
 * Every place that reads or rewrites a `sourceMappingURL` address goes through
 * the normalization and classification in this module, so the same address can
 * never get opposite verdicts depending on whether it is written in a comment,
 * inside a value wrapper, with different marker/URL casing, or behind entity /
 * percent encoding.
 *
 * The policy is a pure allowlist: a SourceMap address may be a scheme-less
 * relative reference, an inline `data:application/json` map, or a map served
 * over an explicitly allowed protocol (`http:`, `https:`, `file:`). Anything
 * that normalizes to an executable protocol (or to a scheme the policy does
 * not allow) is classified as blocked. Encoding layers are removed before the
 * scheme is inspected, which closes the entity / percent / mixed-case bypasses
 * while still allowing encoded forms of legitimate protocols.
 *
 * The module is stateless: all functions are pure and a `SourceMapPolicy`
 * instance only holds frozen configuration, so interleaved documents, retries
 * and reused processors never inherit classification from a previous call.
 */

const CATEGORY = Object.freeze({
  DANGEROUS: 'dangerous',
  DATA_MAP: 'data-map',
  FILE: 'file',
  INVALID: 'invalid',
  PROTOCOL_RELATIVE: 'protocol-relative',
  RELATIVE: 'relative',
  REMOTE: 'remote',
  TRUNCATED: 'truncated',
  UNSUPPORTED: 'unsupported'
})

const ACTION = Object.freeze({
  KEEP: 'keep',
  REMOVE: 'remove'
})

const DEFAULT_ALLOWED_SCHEMES = ['http', 'https', 'file']
const DEFAULT_BLOCKED_SCHEMES = [
  'javascript',
  'vbscript',
  'livescript',
  'jscript'
]
const EXECUTABLE_DATA_MEDIA = /(?:^|\/)(?:html|xhtml\+xml|javascript|ecmascript)(?:$|;|\+)/i

// Named HTML entities that can appear inside an encoded URL. The list is kept
// to URL-relevant entities; unknown entities are preserved.
const NAMED_ENTITIES = {
  amp: '&',
  apos: "'",
  colon: ':',
  comma: ',',
  equals: '=',
  gt: '>',
  hash: '#',
  lpar: '(',
  lt: '<',
  nbsp: '\u00a0',
  newline: '\n',
  period: '.',
  quest: '?',
  quot: '"',
  rpar: ')',
  semi: ';',
  sol: '/',
  space: ' ',
  tab: '\t'
}

const ENTITY_RE = /&(?:#x([0-9a-fA-F]+)|#(\d+)|([a-zA-Z][a-zA-Z0-9]{0,15}));/g
const PERCENT_BYTE_RE = /%([0-9a-fA-F]{2})/g
const SCHEME_RE = /^([a-z][a-z0-9+.-]*):/i
const MARKER_RE_SOURCE = '/\\*\\s*#\\s*sourceMappingURL\\s*='
const ANNOTATION_TEXT_RE = /^#\s*sourceMappingURL\s*=/i
const URL_WRAPPER_RE = /^url\s*\((.*)\)\s*$/i
const QUOTED_RE = /^(?:"([^"]*)"|'([^']*)')$/

const MAX_DECODE_ROUNDS = 8

class SourceMapPolicyError extends Error {
  constructor(message, report) {
    super(message)
    this.name = 'SourceMapPolicyError'
    if (report) this.report = report
  }
}

function codePointFromEntity(hex, decimal) {
  let code = hex !== undefined ? parseInt(hex, 16) : parseInt(decimal, 10)
  if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return null
  return String.fromCodePoint(code)
}

/**
 * Decode numeric (`&#106;`, `&#x6A;`) and URL-relevant named HTML entities.
 * Malformed or unknown entities are preserved.
 */
function decodeEntities(input) {
  return input.replace(ENTITY_RE, (match, hex, decimal, name) => {
    if (hex !== undefined || decimal !== undefined) {
      let char = codePointFromEntity(hex, decimal)
      return char === null ? match : char
    }
    if (name) {
      let known = NAMED_ENTITIES[name.toLowerCase()]
      if (known !== undefined) return known
    }
    return match
  })
}

/**
 * Decode percent escapes. Valid UTF-8 sequences are decoded as text when the
 * whole string accepts `decodeURIComponent`; otherwise each ASCII byte escape
 * is decoded individually and malformed sequences are preserved.
 */
function decodePercentEscapes(input) {
  try {
    return decodeURIComponent(input)
  } catch {
    return input.replace(PERCENT_BYTE_RE, (match, hex) => {
      let byte = parseInt(hex, 16)
      return byte < 0x80 ? String.fromCharCode(byte) : match
    })
  }
}

/**
 * Remove ASCII whitespace and control characters (including U+00A0 and DEL)
 * and backslashes that an obfuscated scheme could hide behind
 * (`java script:`, `java\script:`). A character filter keeps this free of
 * control-character regex literals.
 */
function compactAddress(input) {
  return String(input)
    .split('')
    .filter(char => {
      let code = char.charCodeAt(0)
      return char !== '\\' && code > 0x20 && code !== 0x7f && code !== 0xa0
    })
    .join('')
}

function trimAddress(input) {
  return String(input == null ? '' : input).trim()
}

/**
 * Repeatedly remove entity and percent encoding until the address stabilizes.
 * Layered encodings such as `&#37;6A...` or `%256A...` need several passes;
 * the bounded loop guarantees termination on hostile input.
 */
function deepDecodeAddress(input) {
  let current = trimAddress(input)
  for (let round = 0; round < MAX_DECODE_ROUNDS; round++) {
    let decoded = decodePercentEscapes(decodeEntities(current))
    if (decoded === current) break
    current = decoded
  }
  return current
}

function lowercasedSchemePrefix(compacted) {
  return compacted.replace(SCHEME_RE, match => match.toLowerCase())
}

function hasEncodingMarkers(raw) {
  // Fresh non-global regexes: a shared /g regex would carry lastIndex between
  // classifications and make the obfuscation flag order-dependent.
  return (
    /%[0-9a-fA-F]{2}/.test(raw) ||
    /&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]{0,15});/.test(raw)
  )
}

function normalizeOptions(options) {
  options = options || {}
  return {
    allowDataJson: options.allowDataJson !== false,
    allowedSchemes: options.allowedSchemes
      ? options.allowedSchemes.map(scheme => String(scheme).toLowerCase())
      : DEFAULT_ALLOWED_SCHEMES.slice(),
    allowProtocolRelative: options.allowProtocolRelative !== false,
    allowRelative: options.allowRelative !== false,
    blockedSchemes: options.blockedSchemes
      ? options.blockedSchemes.map(scheme => String(scheme).toLowerCase())
      : DEFAULT_BLOCKED_SCHEMES.slice(),
    defaultAction: options.defaultAction === 'keep' ? ACTION.KEEP : ACTION.REMOVE,
    strict: options.strict === true
  }
}

function dataMediaType(normalized) {
  if (!/^data:/i.test(normalized)) return ''
  let rest = normalized.slice(5)
  let comma = rest.indexOf(',')
  let meta = comma === -1 ? rest : rest.slice(0, comma)
  return meta.split(';')[0].trim().toLowerCase()
}

function isJsonDataMap(normalized) {
  let mediaType = dataMediaType(normalized)
  return mediaType === 'application/json' || /\+json$/.test(mediaType)
}

function isExecutableDataMedia(normalized) {
  let mediaType = dataMediaType(normalized)
  return EXECUTABLE_DATA_MEDIA.test(mediaType) || mediaType.indexOf('script') !== -1
}

function decideCategory(scheme, normalized, opts) {
  if (!scheme) {
    if (normalized.slice(0, 2) === '//') {
      return {
        action: opts.allowProtocolRelative ? ACTION.KEEP : ACTION.REMOVE,
        category: CATEGORY.PROTOCOL_RELATIVE,
        reachable: opts.allowProtocolRelative,
        reason: 'protocol-relative map reference'
      }
    }
    return {
      action: opts.allowRelative ? ACTION.KEEP : ACTION.REMOVE,
      category: CATEGORY.RELATIVE,
      reachable: opts.allowRelative,
      reason: 'scheme-less relative map reference'
    }
  }

  if (scheme === 'data') {
    if (isJsonDataMap(normalized)) {
      return {
        action: opts.allowDataJson ? ACTION.KEEP : ACTION.REMOVE,
        category: CATEGORY.DATA_MAP,
        reachable: opts.allowDataJson,
        reason: 'inline application/json source map'
      }
    }
    if (isExecutableDataMedia(normalized)) {
      return {
        action: ACTION.REMOVE,
        category: CATEGORY.DANGEROUS,
        reachable: false,
        reason: 'data URL with an executable media type'
      }
    }
    return {
      action: ACTION.REMOVE,
      category: CATEGORY.UNSUPPORTED,
      reachable: false,
      reason: 'data URL is not an application/json source map'
    }
  }

  if (opts.allowedSchemes.indexOf(scheme) !== -1) {
    return {
      action: ACTION.KEEP,
      category: scheme === 'file' ? CATEGORY.FILE : CATEGORY.REMOTE,
      reachable: true,
      reason: 'protocol is on the SourceMap allowlist'
    }
  }

  if (opts.blockedSchemes.indexOf(scheme) !== -1) {
    return {
      action: ACTION.REMOVE,
      category: CATEGORY.DANGEROUS,
      reachable: false,
      reason: 'normalized address uses an executable protocol'
    }
  }

  return {
    action: opts.defaultAction,
    category: CATEGORY.UNSUPPORTED,
    reachable: false,
    reason: 'protocol is not on the SourceMap allowlist'
  }
}

/**
 * Normalize a raw SourceMap address into the canonical key used for policy
 * decisions: encoding layers removed, noise inside the scheme removed and the
 * scheme lower-cased. The map payload after a `data:` comma is preserved.
 */
function normalizeSourceMapUrl(input) {
  let decoded = deepDecodeAddress(input)
  return lowercasedSchemePrefix(compactAddress(decoded))
}

/**
 * Classify one address. This is context independent: the exact same raw string
 * yields the same verdict whether it came from a comment, a `url(...)` value,
 * a quoted attribute-like value, or was passed directly.
 */
function classifySourceMapUrl(input, options) {
  let opts = normalizeOptions(options)
  let raw = trimAddress(input)
  let normalized = normalizeSourceMapUrl(raw)
  let schemeMatch = normalized.match(SCHEME_RE)
  let scheme = schemeMatch ? schemeMatch[1].toLowerCase() : null

  if (!raw) {
    return {
      action: ACTION.REMOVE,
      category: CATEGORY.INVALID,
      keep: false,
      normalized: '',
      obfuscated: false,
      policy: opts,
      raw: '',
      reachable: false,
      reason: 'empty SourceMap address',
      scheme: null
    }
  }

  let decision = decideCategory(scheme, normalized, opts)
  let rawSchemeMatch = raw.match(SCHEME_RE)
  let rawScheme = rawSchemeMatch ? rawSchemeMatch[1] : ''
  // Fold only the strict leading scheme of the raw spelling. If full
  // normalization additionally removes encoding layers or scheme noise, the
  // address was obfuscated even when the final category is still allowlisted.
  let rawSchemeFolded = lowercasedSchemePrefix(raw)
  let obfuscated =
    hasEncodingMarkers(raw) ||
    /[A-Z]/.test(rawScheme) ||
    normalized !== rawSchemeFolded

  return {
    action: decision.action,
    category: decision.category,
    keep: decision.action === ACTION.KEEP,
    normalized,
    obfuscated: Boolean(obfuscated),
    policy: opts,
    raw,
    reachable: decision.reachable,
    reason: decision.reason,
    scheme
  }
}

/**
 * Extract the address from a value wrapper such as `url("...")`, `url('...')`
 * or a matching pair of quotes. The outermost `url(...)` wrapper is matched
 * greedily so payloads containing parentheses (for example
 * `url(javascript:alert(1))`) still extract correctly. Returns the inner
 * address unchanged when no wrapper is present.
 */
function extractMappingValue(input) {
  let value = trimAddress(input)
  let wrapper = value.match(URL_WRAPPER_RE)
  if (wrapper) {
    value = trimAddress(wrapper[1])
  }
  let quoted = value.match(QUOTED_RE)
  if (quoted) return trimAddress(quoted[1] || quoted[2] || '')
  return value
}

function classifyMappingValue(input, options) {
  return classifySourceMapUrl(extractMappingValue(input), options)
}

function isAnnotationText(text) {
  return ANNOTATION_TEXT_RE.test(String(text || ''))
}

/**
 * Scan CSS for every `sourceMappingURL` annotation marker using one shared
 * lexical rule. A marker whose closing comment terminator is missing is
 * reported as truncated; callers leave that tail untouched instead of deleting
 * a partial comment.
 */
function scanSourceMapAnnotations(css, options) {
  let source = String(css == null ? '' : css)
  let opts = normalizeOptions(options)
  let records = []
  let regex = new RegExp(MARKER_RE_SOURCE, 'gi')
  let match
  while ((match = regex.exec(source)) !== null) {
    let markerStart = match.index
    let addressStart = markerStart + match[0].length
    let close = source.indexOf('*/', addressStart)
    if (close === -1) {
      records.push({
        address: source.slice(addressStart),
        addressEnd: source.length,
        addressStart,
        closed: false,
        end: source.length,
        fullText: source.slice(markerStart),
        kind: 'annotation',
        marker: match[0],
        markerStart,
        start: markerStart,
        truncated: true,
        verdict: classifySourceMapUrl(source.slice(addressStart), opts)
      })
      break
    }
    let end = close + 2
    let address = source.slice(addressStart, close)
    records.push({
      address,
      addressEnd: close,
      addressStart,
      closed: true,
      closeStart: close,
      end,
      fullText: source.slice(markerStart, end),
      kind: 'annotation',
      marker: match[0],
      markerStart,
      start: markerStart,
      truncated: false,
      verdict: classifySourceMapUrl(address, opts)
    })
  }
  return records
}

function removalStart(source, record, cursor) {
  let start = record.start
  let end = record.end
  // When the removed comment is at EOF or followed by whitespace, roll the
  // line break directly before the comment into the removed span so token
  // separators and the surrounding line layout stay valid.
  if (end === source.length || /[\t\n\f\r ]/.test(source[end] || '')) {
    while (start > cursor && (source[start - 1] === '\n' || source[start - 1] === '\r')) {
      start--
    }
  }
  return start
}

/**
 * Filter SourceMap annotations out of a CSS string using the unified policy.
 *
 * With the default policy only addresses classified as blocked are removed;
 * allowed annotations (relative paths, JSON data URLs and allowlisted
 * protocols) are preserved byte-for-byte. Pass `{ all: true }` to remove every
 * complete annotation (the historical map-generation cleanup mode).
 *
 * The function never mutates its input and always returns a complete result.
 * Callers that need fail-closed behaviour use `processSourceMapDocument` with
 * `strict: true`.
 */
function filterSourceMapAnnotations(css, options) {
  let source = String(css == null ? '' : css)
  let opts = normalizeOptions(options)
  let removeAll = Boolean(options && options.all === true)
  let records = scanSourceMapAnnotations(source, opts)

  let output = ''
  let cursor = 0
  let kept = 0
  let removed = 0
  let truncated = 0

  for (let record of records) {
    if (!record.closed) {
      truncated++
      continue
    }
    let shouldRemove = removeAll || record.verdict.action === ACTION.REMOVE
    if (!shouldRemove) {
      kept++
      continue
    }
    let start = removalStart(source, record, cursor)
    output += source.slice(cursor, start)
    cursor = record.end
    removed++
  }
  output += source.slice(cursor)

  return {
    css: output,
    records,
    report: {
      blocked: records.filter(
        record => record.closed && record.verdict.category === CATEGORY.DANGEROUS
      ).length,
      kept,
      removed,
      total: records.length,
      truncated
    }
  }
}

/**
 * Transactional document entry point. In strict mode any complete annotation
 * the policy would remove raises `SourceMapPolicyError` before an output string
 * is produced, so a failed document is never published as a half-filtered
 * stylesheet. In normal mode it returns the complete safe result.
 */
function processSourceMapDocument(css, options) {
  let opts = normalizeOptions(options)
  let source = String(css == null ? '' : css)
  let records = scanSourceMapAnnotations(source, opts)
  let violations = records.filter(
    record => record.closed && record.verdict.action === ACTION.REMOVE
  )
  if (opts.strict && violations.length > 0) {
    throw new SourceMapPolicyError(
      'SourceMap policy rejected ' + violations.length + ' annotation(s)',
      { violations }
    )
  }
  let filtered = filterSourceMapAnnotations(source, opts)
  return { css: filtered.css, records: filtered.records, report: filtered.report }
}

/**
 * A reusable, per-policy processor. It holds only frozen configuration and has
 * no per-document or "last annotation" state, so interleaved documents, retries
 * and reused instances never inherit classification from a previous call.
 */
class SourceMapPolicy {
  constructor(options) {
    this.rawOptions = options || {}
    this.options = Object.freeze(normalizeOptions(options))
  }

  classify(input, options) {
    return classifySourceMapUrl(input, options || this.rawOptions)
  }

  classifyValue(input, options) {
    return classifyMappingValue(input, options || this.rawOptions)
  }

  filter(css, options) {
    return filterSourceMapAnnotations(css, options || this.rawOptions)
  }

  process(css, options) {
    return processSourceMapDocument(css, options || this.rawOptions)
  }

  scan(css, options) {
    return scanSourceMapAnnotations(css, options || this.rawOptions)
  }
}

function createSourceMapPolicy(options) {
  return new SourceMapPolicy(options)
}

module.exports = {
  ACTION,
  CATEGORY,
  classifyMappingValue,
  classifySourceMapAddress: classifySourceMapUrl,
  classifySourceMapUrl,
  createSourceMapPolicy,
  DEFAULT_ALLOWED_SCHEMES,
  DEFAULT_BLOCKED_SCHEMES,
  extractMappingValue,
  filterSourceMapAnnotations,
  isAnnotationText,
  normalizeSourceMapUrl,
  processSourceMapDocument,
  scanSourceMapAnnotations,
  SourceMapPolicy,
  SourceMapPolicyError
}
