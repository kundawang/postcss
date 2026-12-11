'use strict'

// Bounded nesting budget used by long-running services that parse
// untrusted stylesheets. A document with at most MAX_NESTING_DEPTH nested
// block levels is parsed exactly like the unbounded parser; the opening
// brace of the next level is rejected with a positioned CssSyntaxError.
const MAX_NESTING_DEPTH = 256

// The parser itself is iterative (it never recurses with the nesting
// depth), so the library default keeps accepting arbitrary nesting for
// backward compatibility. Server entry points opt in to the bound by
// passing `maxDepth: MAX_NESTING_DEPTH` to `parse` or `process`.
const UNLIMITED_NESTING_DEPTH = Number.POSITIVE_INFINITY

function normalizeMaxDepth(maxDepth) {
  if (maxDepth === undefined || maxDepth === null) {
    return UNLIMITED_NESTING_DEPTH
  }

  let depth = Number(maxDepth)
  if (depth === Number.POSITIVE_INFINITY) {
    return UNLIMITED_NESTING_DEPTH
  }
  if (!Number.isFinite(depth) || depth < 0) {
    throw new TypeError('maxDepth must be a non-negative finite number')
  }

  return Math.floor(depth)
}

module.exports = {
  MAX_NESTING_DEPTH,
  normalizeMaxDepth,
  UNLIMITED_NESTING_DEPTH
}
