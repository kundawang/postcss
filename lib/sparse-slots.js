'use strict'

// Indices of absent children in a rehydrated container. JSON snapshots can
// only carry sparse slots as `null` entries; after hydration the live `nodes`
// array stays compact and traversable, while the original slot indices are
// kept here so `toJSON()` can reproduce the sparse layout exactly.
//
// A non-enumerable string key (rather than a Symbol) keeps the marker stable
// across duplicate module copies loaded by different resolvers, while
// `for...in`, `Object.keys` and JSON serialization ignore it.
const SPARSE_SLOTS = '__postcssSparseSlots'

module.exports = SPARSE_SLOTS
