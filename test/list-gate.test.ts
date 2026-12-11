import { test } from 'uvu'
import { equal } from 'uvu/assert'

import { list } from '../lib/postcss.js'

// ---------------------------------------------------------------------------
// Independent lexical checklist for space-separated value lists.
//
// This scanner is written from the lexical rules of the task (CSS whitespace
// runs are separators; escapes, quoted strings, comments and parenthesized
// groups protect their interior). It returns exact source slices between
// separator runs and is intentionally implemented differently from
// lib/list.js (range slicing instead of a buffered trim state machine).
// ---------------------------------------------------------------------------
const CSS_WS = new Set([' ', '\t', '\n', '\r', '\f'])

function lexicalSpaceList(input: string): string[] {
  let n = input.length
  let items: string[] = []
  let i = 0
  let segmentStart = 0
  let depth = 0
  let quote: null | string = null
  let inComment = false

  let closeSegment = (end: number): void => {
    if (end > segmentStart) items.push(input.slice(segmentStart, end))
  }

  while (i < n) {
    let letter = input[i]

    if (inComment) {
      if (letter === '*' && input[i + 1] === '/') {
        inComment = false
        i += 2
      } else {
        i += 1
      }
      continue
    }

    if (quote !== null) {
      if (letter === '\\') {
        i += 2
        continue
      }
      if (letter === quote) quote = null
      i += 1
      continue
    }

    if (letter === '\\') {
      i += 2
      continue
    }
    if (letter === '"' || letter === "'") {
      quote = letter
      i += 1
      continue
    }
    if (letter === '/' && input[i + 1] === '*') {
      inComment = true
      i += 2
      continue
    }
    if (letter === '(') {
      depth += 1
      i += 1
      continue
    }
    if (letter === ')') {
      if (depth > 0) depth -= 1
      i += 1
      continue
    }
    if (depth === 0 && CSS_WS.has(letter)) {
      closeSegment(i)
      while (i < n && CSS_WS.has(input[i])) i += 1
      segmentStart = i
      continue
    }

    i += 1
  }

  closeSegment(n)
  return items
}

// Fixed inputs from the acceptance specification with hand-computed lists.
// The tricky literals are written as TS escapes: `'a\\\nb'` is the six
// source-level characters representing `a`, backslash, line feed, `b`.
let fixedCases: [string, string[]][] = [
  // Ordinary and traditional single-space samples.
  ['a b', ['a', 'b']],
  ['1px calc(10% + 1px)', ['1px', 'calc(10% + 1px)']],

  // Consecutive and edge whitespace (plain spaces).
  ['a  b', ['a', 'b']],
  ['  a  b  ', ['a', 'b']],

  // Tabs, line feeds, carriage returns and form feeds, alone and in runs.
  ['a\tb', ['a', 'b']],
  ['a\t\tb', ['a', 'b']],
  ['a\nb', ['a', 'b']],
  ['a\rb', ['a', 'b']],
  ['a\fb', ['a', 'b']],
  ['a \t \n b', ['a', 'b']],
  ['a\t\n\f\r b', ['a', 'b']],
  [' \t\n\r\fa\t b\nc\rd\fe', ['a', 'b', 'c', 'd', 'e']],
  ['a\r\n\r\n b\t \nc', ['a', 'b', 'c']],
  ['a\r\n\r\nb', list.space('a\n\nb')],

  // Escaped quotes inside quoted values.
  ['"a \\" b" c', ['"a \\" b"', 'c']],
  ['"a\\"b" "c d"', ['"a\\"b"', '"c d"']],
  ["'a \\' b' c", ["'a \\' b'", 'c']],
  ['"a b\\"" \'\'', ['"a b\\""', "''"]],
  ['a\\" b', ['a\\"', 'b']],

  // Functions and parenthesized groups: interior whitespace is content.
  ['rgb(1, 2, 3) red', ['rgb(1, 2, 3)', 'red']],
  ['f(1  2\t3\n4) g', ['f(1  2\t3\n4)', 'g']],
  ['calc(1px + calc(2px + 3px)) end', [
    'calc(1px + calc(2px + 3px))',
    'end'
  ]],
  ['f( )) a( () )', ['f( ))', 'a( () )']],
  ['f(/* ) */ a)', ['f(/* ) */ a)']],

  // Escaped line breaks and escaped whitespace must stay inside the item,
  // including when the escaped whitespace sits at an item boundary.
  ['a\\\nb', ['a\\\nb']],
  ['"a\\\nb" c', ['"a\\\nb"', 'c']],
  ['a\\\n b', ['a\\\n', 'b']],
  ['a\\\t b', ['a\\\t', 'b']],
  ['a\\ ', ['a\\ ']],
  ['a\\\n', ['a\\\n']],
  ['\\ ', ['\\ ']],
  ['\\\n', ['\\\n']],
  ['a\\ b', ['a\\ b']],

  // Comments keep their interior whitespace and parentheses protected.
  ['a /* x y */ b', ['a', '/* x y */', 'b']],
  ['"/* x */" b', ['"/* x */"', 'b']],

  // Empty / whitespace-only lists stay empty (space mode drops layout).
  ['', []],
  ['   \t\n\r\f', []]
]

test('gate: fixed mixed-whitespace corpus matches the lexical checklist', () => {
  for (let [input, expected] of fixedCases) {
    equal(list.space(input), expected, `space(${JSON.stringify(input)})`)
    equal(
      list.space(input),
      lexicalSpaceList(input),
      `oracle mismatch for ${JSON.stringify(input)}`
    )
  }
})

test('gate: parse -> canonical serialize -> parse keeps the same list', () => {
  for (let [input] of fixedCases) {
    let items = list.space(input)
    let rebuilt = items.join(' ')
    equal(list.space(rebuilt), items, `roundtrip ${JSON.stringify(input)}`)
  }
})

test('gate: every fixed list survives a second canonical roundtrip', () => {
  for (let [input] of fixedCases) {
    let items = list.space(input)
    for (let pass = 0; pass < 3; pass++) {
      items = list.space(items.join(' '))
      equal(items, list.space(input), `stable pass ${pass} for ${JSON.stringify(input)}`)
    }
  }
})

test('gate: traditional comma samples remain compatible', () => {
  equal(list.comma('a, b'), ['a', 'b'])
  equal(list.comma('a, b,'), ['a', 'b', ''])
  equal(list.comma(''), [''])
  equal(list.comma(', b'), ['', 'b'])
  equal(list.comma('a,, b'), ['a', '', 'b'])
  equal(list.comma('a,,b'), list.comma('a, ,b'))
  equal(list.comma(',,'), ['', '', ''])
  equal(list.comma('"a,b\\"", \'\''), ['"a,b\\""', "''"])
  equal(list.comma('f(,)), a(,(),)'), ['f(,))', 'a(,(),)'])
  equal(list.comma('a\\, b'), ['a\\, b'])
  equal(list.comma('a, /* , */ b'), ['a', '/* , */ b'])
  equal(list.comma('/* , */'), ['/* , */'])
  equal(list.comma('a, /* , b'), ['a', '/* , b'])
  equal(list.comma('"/* , */", b'), ['"/* , */"', 'b'])
  // @ts-expect-error Testing invalid API
  equal(list.comma(undefined), [])
})

test('gate: non-string and missing input never publishes a partial list', () => {
  // @ts-expect-error Testing invalid API
  equal(list.space(undefined), [])
  // @ts-expect-error Testing invalid API
  equal(list.space(null), [])
  // @ts-expect-error Testing invalid API
  equal(list.space(42), [])
  equal(list.space(''), [])
})

test('gate: calls are independent and never inherit separator state', () => {
  let space = list.space
  equal(space('a b'), ['a', 'b'])

  let adversarial = [
    'a\\\n b',
    '"unclosed',
    'f(unclosed',
    '\\',
    '   \t\n',
    'a\t\n\f\r b',
    '"a \\" b" c',
    'f(1 2\t3\n4) g'
  ]

  for (let round = 0; round < 20; round++) {
    for (let input of adversarial) {
      let first = list.space(input)
      let second = list.space(input)
      equal(second, first, `repeat ${round} for ${JSON.stringify(input)}`)
      // A normal call interleaved after adversarial input must be unaffected.
      equal(list.space('a b c'), ['a', 'b', 'c'])
    }
    equal(space('x  y\tz'), ['x', 'y', 'z'])
  }

  // Interleaved distinct streams must not leak separator/quote/paren state.
  let streamA = list.space('a\\\n b')
  let streamB = list.space('plain one two')
  equal(streamA, ['a\\\n', 'b'])
  equal(streamB, ['plain', 'one', 'two'])
  equal(list.space('after'), ['after'])
  equal(list.space('a\\\n b'), streamA)
})

test('gate: deterministic differential corpus agrees with the lexical oracle', () => {
  let seed = 48048
  let random = (): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  let alphabet = [
    'a', 'b', 'c', '1', '(', ')', ',', ';',
    ' ', '\t', '\n', '\r', '\f',
    '"', "'", '\\', '/', '*'
  ]

  for (let trial = 0; trial < 30000; trial++) {
    let length = 1 + Math.floor(random() * 22)
    let input = ''
    for (let i = 0; i < length; i++) {
      input += alphabet[Math.floor(random() * alphabet.length)]
    }
    let actual = list.space(input)
    let expected = lexicalSpaceList(input)
    equal(actual, expected, `corpus #${trial} ${JSON.stringify(input)}`)

    let roundtrip = list.space(actual.join(' '))
    equal(roundtrip, actual, `roundtrip corpus #${trial} ${JSON.stringify(input)}`)

    for (let item of actual) {
      equal(typeof item === 'string', true)
      equal(item.length > 0, true)
    }
  }
})

test.run()
