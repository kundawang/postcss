import { resolve } from 'path'
import { test } from 'uvu'
import { equal, is } from 'uvu/assert'

import postcss, { Plugin, Result, Root, Warning } from '../lib/postcss.js'
import Processor from '../lib/processor.js'

let processor = new Processor()
let root = new Root()

test('stringifies', () => {
  let result = new Result(processor, root, {})
  result.css = 'a{}'
  is(`${result}`, result.css)
})

test('adds warning', () => {
  let warning
  let plugin: Plugin = {
    Once(css, { result }) {
      warning = result.warn('test', { node: css.first })
    },
    postcssPlugin: 'test-plugin'
  }
  let result = postcss([plugin]).process('a{}').sync()

  equal(
    warning,
    new Warning('test', {
      node: result.root.first,
      plugin: 'test-plugin'
    })
  )

  equal(result.messages, [warning])
})

test('allows to override plugin', () => {
  let plugin: Plugin = {
    Once(css, { result }) {
      result.warn('test', { plugin: 'test-plugin#one' })
    },
    postcssPlugin: 'test-plugin'
  }
  let result = postcss([plugin]).process('a{}').sync()

  is(result.messages[0].plugin, 'test-plugin#one')
})

test('allows Root', () => {
  let css = postcss.parse('a{}')
  let result = new Result(processor, css, {})
  result.warn('TT', { node: css.first })

  is(result.messages[0].toString(), '<css input>:1:1: TT')
})

test('returns only warnings', () => {
  let result = new Result(processor, root, {})
  result.messages = [
    { text: 'a', type: 'warning' },
    { type: 'custom' },
    { text: 'b', type: 'warning' }
  ]
  equal(result.warnings(), [
    { text: 'a', type: 'warning' },
    { text: 'b', type: 'warning' }
  ])
})

test('isolates warning ranges from multiple plugins on the same node', () => {
  let css = '@media screen {\r\n  .foo {\r\n    color: black;\r\n  }\r\n}\r\n'
  let pluginA = {
    Declaration(decl: any, helpers: any) {
      decl.warn(helpers.result, 'A', { word: 'black' })
    },
    postcssPlugin: 'plugin-a'
  }
  let pluginB = {
    Declaration(decl: any, helpers: any) {
      decl.warn(helpers.result, 'B', { endIndex: 5, index: 0 })
    },
    postcssPlugin: 'plugin-b'
  }

  let result = postcss([pluginA, pluginB]).process(css, {
    from: 'a.css'
  }).sync()
  let warnings = result.warnings()
  is(warnings.length, 2)

  let [a, b] = warnings
  is(a.plugin, 'plugin-a')
  is(a.line, 3)
  is(a.column, 12)
  is(a.endLine, 3)
  is(a.endColumn, 17)

  is(b.plugin, 'plugin-b')
  is(b.line, 3)
  is(b.column, 5)
  is(b.endLine, 3)
  is(b.endColumn, 10)

  // Formatted output must not mask the location difference.
  is(a.toString(), `plugin-a: ${resolve('a.css')}:3:12: A`)
  is(b.toString(), `plugin-b: ${resolve('a.css')}:3:5: B`)
})

test.run()
