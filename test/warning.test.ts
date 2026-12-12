import { resolve } from 'path'
import { test } from 'uvu'
import { is, type } from 'uvu/assert'

import { decl, Declaration, parse, Rule, Warning } from '../lib/postcss.js'

test('outputs simple warning', () => {
  let warning = new Warning('text')
  is(warning.toString(), 'text')
})

test('outputs warning with plugin', () => {
  let warning = new Warning('text', { plugin: 'plugin' })
  is(warning.toString(), 'plugin: text')
})

test('outputs warning with position', () => {
  let root = parse('a{}')
  let warning = new Warning('text', { node: root.first })
  is(warning.toString(), '<css input>:1:1: text')
})

test('outputs warning with plugin and node', () => {
  let file = resolve('a.css')
  let root = parse('a{}', { from: file })
  let warning = new Warning('text', {
    node: root.first,
    plugin: 'plugin'
  })
  is(warning.toString(), `plugin: ${file}:1:1: text`)
})

test('outputs warning with index', () => {
  let file = resolve('a.css')
  let root = parse('@rule param {}', { from: file })
  let warning = new Warning('text', {
    index: 7,
    node: root.first,
    plugin: 'plugin'
  })
  is(warning.toString(), `plugin: ${file}:1:8: text`)
})

for (let { css, start } of [
  { css: 'a b{}', start: { column: 3, line: 1 } },
  { css: 'a {\n b: c\n}', start: { column: 2, line: 2 } }
]) {
  test(`outputs warning with explicit start ${start.line}:${start.column}`, () => {
    let file = resolve('a.css')
    let root = parse(css, { from: file })
    let warning = new Warning('text', {
      node: root.first,
      plugin: 'plugin',
      start
    })

    is(warning.line, start.line)
    is(warning.column, start.column)
    is(warning.toString(), `plugin: ${file}:${start.line}:${start.column}: text`)
  })
}

test('outputs warning with word', () => {
  let file = resolve('a.css')
  let root = parse('@rule param {}', { from: file })
  let warning = new Warning('text', {
    node: root.first,
    plugin: 'plugin',
    word: 'am'
  })
  is(warning.toString(), `plugin: ${file}:1:10: text`)
})

test('generates warning without source', () => {
  let node = decl({ prop: 'color', value: 'black' })
  let warning = new Warning('text', { node })
  is(warning.toString(), '<css input>: text')
})

test('has line and column is undefined by default', () => {
  let warning = new Warning('text')
  type(warning.line, 'undefined')
  type(warning.column, 'undefined')
  type(warning.endLine, 'undefined')
  type(warning.endColumn, 'undefined')
})

test('gets range from node', () => {
  let root = parse('a{}')
  let warning = new Warning('text', { node: root.first })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('gets range from node without end', () => {
  let root = parse('a{}')
  root.first!.source!.end = undefined
  let warning = new Warning('text', { node: root.first })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 2)
})

test('gets range from node with endIndex 3', () => {
  let root = parse('a{}')
  let warning = new Warning('text', { endIndex: 3, index: 0, node: root.first })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('gets range from node with endIndex 0', () => {
  let root = parse('a{}')
  let warning = new Warning('text', { endIndex: 0, index: 0, node: root.first })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 2)
})

test('gets range from word', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { node: root.first, word: 'b' })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('gets range from index', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { index: 2, node: root.first })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('gets range from index 0', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { index: 0, node: root.first })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 2)
})

test('gets range from index and endIndex', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { endIndex: 3, index: 2, node: root.first })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('gets range from start', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', {
    node: root.first,
    start: { column: 3, line: 1 }
  })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 6)
})

test('gets range from end', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', {
    end: { column: 3, line: 1 },
    node: root.first
  })
  is(warning.line, 1)
  is(warning.column, 1)
  is(warning.endLine, 1)
  is(warning.endColumn, 3)
})

test('gets range from start and end', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', {
    end: { column: 4, line: 1 },
    node: root.first,
    start: { column: 3, line: 1 }
  })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('always returns exclusive ends', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { endIndex: 1, index: 1, node: root.first })
  is(warning.line, 1)
  is(warning.column, 2)
  is(warning.endLine, 1)
  is(warning.endColumn, 3)
})

test('always returns valid ranges', () => {
  let root = parse('a b{}')
  let warning = new Warning('text', { endIndex: 1, index: 2, node: root.first })
  is(warning.line, 1)
  is(warning.column, 3)
  is(warning.endLine, 1)
  is(warning.endColumn, 4)
})

test('takes position from node of another PostCSS copy', () => {
  let root = parse('a { color: black }')
  let rule = root.first as Rule
  let parsed = rule.first as Declaration
  // A node from another PostCSS version in node_modules has no methods
  // of this copy, so it is a plain object here.
  let foreign = {
    prop: parsed.prop,
    raws: { ...parsed.raws },
    source: parsed.source,
    type: 'decl',
    value: parsed.value
  } as unknown as Declaration

  let warning = new Warning('text', { node: foreign })
  is(warning.line, 1)
  is(warning.column, 5)
  is(warning.endLine, 1)
  is(warning.endColumn, 17)
})

test('keeps its range when the node is modified after creation', () => {
  let root = parse('a {\n  color: black;\n}\n', { from: 'a.css' })
  let declaration = (root.first as Rule).first as Declaration
  let warning = new Warning('text', { node: declaration, word: 'black' })

  is(warning.line, 2)
  is(warning.column, 10)
  is(warning.endLine, 2)
  is(warning.endColumn, 15)

  // The node changes after the warning was created. The stored range and
  // the formatted message must keep describing the original position
  // instead of recomputing from the mutated node.
  declaration.value = 'white'
  is(warning.line, 2)
  is(warning.column, 10)
  is(warning.endLine, 2)
  is(warning.endColumn, 15)
  is(warning.toString(), `${resolve('a.css')}:2:10: text`)
})

test('keeps file origin when the node loses its source', () => {
  let root = parse('a {\n  color: black;\n}\n', { from: 'a.css' })
  let declaration = (root.first as Rule).first as Declaration
  let warning = new Warning('text', { node: declaration, word: 'black' })

  delete declaration.source
  is(warning.toString(), `${resolve('a.css')}:2:10: text`)
})

test('isolates ranges of repeated warnings on the same node', () => {
  let root = parse('a {\r\n  color: black;\r\n}\r\n', { from: 'a.css' })
  let declaration = (root.first as Rule).first as Declaration

  let first = new Warning('first', { node: declaration, word: 'black' })
  let second = new Warning('second', {
    endIndex: 5,
    index: 0,
    node: declaration
  })

  is(first.line, 2)
  is(first.column, 10)
  is(first.endLine, 2)
  is(first.endColumn, 15)

  is(second.line, 2)
  is(second.column, 3)
  is(second.endLine, 2)
  is(second.endColumn, 8)

  is(first.toString(), `${resolve('a.css')}:2:10: first`)
  is(second.toString(), `${resolve('a.css')}:2:3: second`)
})

test('supports unicode words in CRLF source', () => {
  let root = parse('a {\r\n  content: "café";\r\n}\r\n', { from: 'a.css' })
  let declaration = (root.first as Rule).first as Declaration
  let warning = new Warning('text', { node: declaration, word: 'café' })

  is(warning.line, 2)
  is(warning.column, 13)
  is(warning.endLine, 2)
  is(warning.endColumn, 17)
  is(warning.toString(), `${resolve('a.css')}:2:13: text`)
})

test.run()
