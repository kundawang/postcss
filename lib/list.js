'use strict'

const SPACE_SEPARATORS = [' ', '\n', '\t', '\r', '\f']
const RE_WHITESPACE = /\s/

let list = {
  comma(string) {
    return list.split(string, [','], true)
  },

  space(string) {
    return list.split(string, SPACE_SEPARATORS)
  },

  split(string, separators, last) {
    if (typeof string !== 'string') return []
    let array = []
    let current = ''
    let split = false

    let func = 0
    let inQuote = false
    let prevQuote = ''
    let escape = false
    let inComment = false

    for (let i = 0; i < string.length; i++) {
      let letter = string[i]

      if (inComment) {
        current += letter
        if (letter === '*' && string[i + 1] === '/') {
          current += '/'
          i += 1
          inComment = false
        }
        continue
      }

      if (escape) {
        escape = false
      } else if (letter === '\\') {
        escape = true
      } else if (inQuote) {
        if (letter === prevQuote) {
          inQuote = false
        }
      } else if (letter === '"' || letter === "'") {
        inQuote = true
        prevQuote = letter
      } else if (letter === '/' && string[i + 1] === '*') {
        current += '/*'
        i += 1
        inComment = true
        continue
      } else if (letter === '(') {
        func += 1
      } else if (letter === ')') {
        if (func > 0) func -= 1
      } else if (func === 0) {
        if (separators.includes(letter)) split = true
      }

      if (split) {
        let value = trimItem(current)
        if (last || value !== '') array.push(value)
        current = ''
        split = false
      } else {
        current += letter
      }
    }

    let value = trimItem(current)
    if (last || value !== '') array.push(value)
    return array
  }
}

// Trim layout whitespace from the edges of one parsed item while keeping
// whitespace that is part of the value's lexical structure: an escaped code
// point (for example `\ ` or a backslash followed by a line break), whitespace
// inside quotes, comments or parenthesized groups, and whitespace protected by
// an unfinished lexical region at EOF.
//
// A plain `String#trim` cannot tell those cases apart and used to strip an
// escaped trailing newline/tab, so rebuilding the list with `join(' ')` and
// parsing it again merged items and changed the count.
//
// The scan follows the same escape/quote/comment/parenthesis rules as
// `split()`, so the boundary decision matches the classifier that produced
// the segment.
function trimItem(item) {
  let firstContent = -1
  let lastContent = -1

  let escaped = false
  let quote = ''
  let depth = 0
  let inComment = false

  let mark = index => {
    if (firstContent === -1) firstContent = index
    lastContent = index
  }

  for (let i = 0; i < item.length; i++) {
    let letter = item[i]

    if (inComment) {
      mark(i)
      if (letter === '*' && item[i + 1] === '/') {
        inComment = false
      }
      continue
    }

    if (escaped) {
      escaped = false
      mark(i)
      continue
    }

    if (letter === '\\') {
      escaped = true
      mark(i)
      continue
    }

    if (quote !== '') {
      mark(i)
      if (letter === quote) quote = ''
      continue
    }

    if (letter === '"' || letter === "'") {
      quote = letter
      mark(i)
      continue
    }

    if (letter === '/' && item[i + 1] === '*') {
      inComment = true
      mark(i)
      mark(i + 1)
      i += 1
      continue
    }

    if (letter === '(') {
      depth += 1
      mark(i)
      continue
    }

    if (letter === ')') {
      if (depth > 0) depth -= 1
      mark(i)
      continue
    }

    if (RE_WHITESPACE.test(letter)) {
      // Whitespace inside an open parenthesized group is content. Neutral
      // whitespace here is only a candidate layout edge: it is not marked,
      // while any later content extends the kept slice.
      if (depth > 0) mark(i)
      continue
    }

    mark(i)
  }

  return firstContent === -1 ? '' : item.slice(firstContent, lastContent + 1)
}

module.exports = list
list.default = list
