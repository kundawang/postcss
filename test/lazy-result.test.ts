import { delay } from 'nanodelay'
import { SourceMapGenerator } from 'source-map-js'
import { test } from 'uvu'
import { equal, is, throws, type } from 'uvu/assert'

import LazyResult from '../lib/lazy-result.js'
import postcss from '../lib/postcss.js'
import Processor from '../lib/processor.js'

let processor = new Processor()

test('contains AST', () => {
  let result = new LazyResult(processor, 'a {}', {})
  is(result.root.type, 'root')
})

test('will stringify css', () => {
  let result = new LazyResult(processor, 'a {}', {})
  is(result.css, 'a {}')
})

test('stringifies css', () => {
  let result = new LazyResult(processor, 'a {}', {})
  is(`${result}`, result.css)
})

test('has content alias for css', () => {
  let result = new LazyResult(processor, 'a {}', {})
  is(result.content, 'a {}')
})

test('has map only if necessary', () => {
  let result1 = new LazyResult(processor, '', {})
  type(result1.map, 'undefined')

  let result2 = new LazyResult(processor, '', {})
  type(result2.map, 'undefined')

  let result3 = new LazyResult(processor, '', { map: { inline: false } })
  is(result3.map instanceof SourceMapGenerator, true)
})

test('contains options', () => {
  let result = new LazyResult(processor, 'a {}', { to: 'a.css' })
  equal(result.opts, { to: 'a.css' })
})

test('contains warnings', () => {
  let result = new LazyResult(processor, 'a {}', {})
  equal(result.warnings(), [])
})

test('contains messages', () => {
  let result = new LazyResult(processor, 'a {}', {})
  equal(result.messages, [])
})

test('executes on finally callback', () => {
  let callbackHaveBeenCalled = 0
  let mockCallback = (): void => {
    callbackHaveBeenCalled++
  }
  return new LazyResult(processor, 'a {}', {})
    .finally(mockCallback)
    .then(() => {
      is(callbackHaveBeenCalled, 1)
    })
})

test('prints its object type', () => {
  let result = new LazyResult(processor, 'a {}', {})
  is(Object.prototype.toString.call(result), '[object LazyResult]')
})

test('discards warnings collected before a sync plugin throws', () => {
  let warner = {
    postcssPlugin: 'warner',
    Rule(rule: any, helpers: any) {
      rule.warn(helpers.result, 'before crash')
    }
  }
  let broken = {
    postcssPlugin: 'broken',
    Rule() {
      throw new Error('boom')
    }
  }

  let failed = postcss([warner, broken]).process('a {}', { from: 'a.css' })
  throws(() => failed.sync(), 'boom')
  // The failed request must not publish its half-finished group.
  is((failed as any).result.messages.length, 0)
})

test('discards warnings collected before an async plugin throws', async () => {
  let warner = {
    postcssPlugin: 'warner',
    async Rule(rule: any, helpers: any) {
      await delay(1)
      rule.warn(helpers.result, 'before crash')
      rule.warn(helpers.result, 'second')
    }
  }
  let broken = {
    postcssPlugin: 'broken',
    async Rule() {
      await delay(1)
      throw new Error('boom')
    }
  }

  let failed = postcss([warner, broken]).process('a {}', { from: 'a.css' })
  let error: any
  try {
    await failed
  } catch (e) {
    error = e
  }
  is(error.message, 'boom')
  is((failed as any).result.messages.length, 0)
})

test('starts the next request from an empty message set', () => {
  let warner = {
    postcssPlugin: 'warner',
    Rule(rule: any, helpers: any) {
      rule.warn(helpers.result, 'before crash')
    }
  }
  let broken = {
    postcssPlugin: 'broken',
    Rule() {
      throw new Error('boom')
    }
  }

  let failed = postcss([warner, broken]).process('a {}', { from: 'a.css' })
  throws(() => failed.sync(), 'boom')

  // A fresh request with the same processor does not inherit old ranges.
  let retry = postcss([warner]).process('a {}', { from: 'a.css' }).sync()
  is(retry.messages.length, 1)
  is(retry.warnings()[0].text, 'before crash')
  is(retry.warnings()[0].line, 1)
})

test('keeps ordinary parse errors sourceless of plugin messages', () => {
  let warner = {
    Once() {},
    postcssPlugin: 'warner'
  }
  let failed = postcss([warner]).process('a {', { from: 'broken.css' })
  throws(() => failed.sync(), /Unclosed block/)
  is((failed as any).result.messages.length, 0)
})

test('discards messages when stringification fails', () => {
  let warner = {
    postcssPlugin: 'warner',
    Rule(rule: any, helpers: any) {
      rule.warn(helpers.result, 'before crash')
    }
  }
  let failed = postcss([warner]).process('a {}', {
    from: 'a.css',
    stringifier() {
      throw new Error('stringify boom')
    }
  })
  throws(() => {
    return failed.css
  }, 'stringify boom')
  is((failed as any).result.messages.length, 0)
})

test.run()
