#!/usr/bin/env node
/* eslint-disable no-console */
'use strict'

// Acceptance gate for bounded, recoverable nesting depth (UID 50).
//
// Run: node test/depth-limit.gate.cjs
//      pnpm test:depth
//
// It drives the exact fixed sample described by the task:
//   1. normal shallow document
//   2. critical document at exactly 256 nested block levels
//   3. super-deep path (257+ levels, plus a 200k-level attack)
//   4. an independent style document processed afterwards
// in ONE process through a server-style request handler that applies the
// 256-level budget per document. Every check is deterministic and the
// process exits non-zero on the first broken gate.

let Input = require('../lib/input.js')
let Parser = require('../lib/parser.js')
let postcss = require('../lib/postcss.js')

const LIMIT = postcss.MAX_NESTING_DEPTH

let passed = 0
let failed = 0
let failures = []

function check(name, condition, detail) {
  if (condition) {
    passed += 1
    console.log('  PASS  ' + name)
  } else {
    failed += 1
    failures.push(name)
    console.log('  FAIL  ' + name + (detail ? '\n        ' + detail : ''))
  }
}

function nestedRules(depth, leaf) {
  return 'a{'.repeat(depth) + (leaf || 'color:red') + '}'.repeat(depth)
}

function countRules(root) {
  let count = 0
  let stack = [root]
  while (stack.length) {
    let node = stack.pop()
    if (node.type === 'rule') count += 1
    if (node.nodes) {
      for (let child of node.nodes) stack.push(child)
    }
  }
  return count
}

function maxBlockDepth(root) {
  let max = 0
  let stack = [{ depth: 0, node: root }]
  while (stack.length) {
    let entry = stack.pop()
    if (entry.node.type === 'rule' || entry.node.type === 'atrule') {
      if (entry.depth > max) max = entry.depth
    }
    if (entry.node.nodes) {
      for (let child of entry.node.nodes) {
        stack.push({ depth: entry.depth + 1, node: child })
      }
    }
  }
  return max
}

// Server-style per-request compilation. The budget is supplied by the
// service policy; PostCSS keeps all depth state inside the Parser instance
// created for this one document.
function createDocumentService() {
  let lastPublished = null

  function handle(documentName, css) {
    let from = '/srv/css-requests/' + documentName
    try {
      let root = postcss.parse(css, { from, maxDepth: LIMIT })
      lastPublished = root
      return {
        css: root.toString(),
        depth: maxBlockDepth(root),
        document: documentName,
        from,
        ok: true
      }
    } catch (error) {
      return {
        column: error.column,
        document: documentName,
        endColumn: error.endColumn,
        file: error.file,
        from,
        line: error.line,
        message: error.message,
        name: error.name,
        offset: error.input && error.input.offset,
        ok: false,
        reason: error.reason,
        source: error.source
      }
    }
  }

  return {
    handle,
    get lastPublished() {
      return lastPublished
    }
  }
}

console.log('Depth-limit acceptance gate')
console.log('  postcss version: ' + postcss().version + '  budget: ' + LIMIT)
check('fixed budget is exactly 256 levels', LIMIT === 256, 'got ' + LIMIT)

let service = createDocumentService()

console.log('\n[1] normal shallow document')
let shallowCss = 'body {\n  color: red;\n}\n'
let shallow = service.handle('01-shallow.css', shallowCss)
check('shallow request succeeds', shallow.ok === true, JSON.stringify(shallow))
check('shallow output is exact', shallow.ok && shallow.css === shallowCss)
check('shallow block depth is 1', shallow.ok && shallow.depth === 1, String(shallow.depth))

console.log('\n[2] critical depth: exactly 256 levels')
let criticalCss = nestedRules(256)
let critical = service.handle('02-critical-256.css', criticalCss)
check('256-level document is accepted', critical.ok === true, JSON.stringify(critical).slice(0, 300))
check('256-level output matches the source', critical.ok && critical.css === criticalCss)
check('256 block levels are reported', critical.ok && critical.depth === 256, String(critical.depth))
let criticalFrom = '/srv/css-requests/02-critical-256.css'
let unboundedCritical = postcss.parse(criticalCss, {
  from: criticalFrom,
  maxDepth: Number.POSITIVE_INFINITY
})
check(
  'boundary output equals the unbounded (full) parse',
  critical.ok && critical.css === unboundedCritical.toString()
)
let boundedCriticalJson = JSON.stringify(
  postcss.parse(criticalCss, { from: criticalFrom, maxDepth: LIMIT }).toJSON()
)
check(
  'critical tree JSON matches the unbounded tree',
  critical.ok && boundedCriticalJson === JSON.stringify(unboundedCritical.toJSON())
)
check(
  'last published tree is the critical document',
  service.lastPublished &&
    service.lastPublished.source.input.from === '/srv/css-requests/02-critical-256.css'
)

console.log('\n[3] super-deep path is rejected for that document only')
let deepCss = nestedRules(257)
let deep = service.handle('03-overdeep-257.css', deepCss)
check('257-level document is rejected', deep.ok === false)
check('failure is a CssSyntaxError', deep.name === 'CssSyntaxError', deep.name)
check(
  'reason names the 257/256 boundary',
  typeof deep.reason === 'string' && /Nesting depth 257 exceeds the maxDepth limit of 256/.test(deep.reason),
  deep.reason
)
check('response identifies the over-limit document label', deep.document === '03-overdeep-257.css')
check('error file points at that document', deep.file === '/srv/css-requests/03-overdeep-257.css', deep.file)
check(
  'error message carries file:line:column and the reason',
  /03-overdeep-257\.css:1:514: Nesting depth 257/.test(deep.message || ''),
  deep.message
)
check('error position is the 257th opening brace (1-based col 514)', deep.line === 1 && deep.column === 514,
  JSON.stringify({ column: deep.column, line: deep.line }))
check('error end column is 515 and offset is 513', deep.endColumn === 515 && deep.offset === 513,
  JSON.stringify({ endColumn: deep.endColumn, offset: deep.offset }))
check('error retains the full source for readable highlighting', deep.source === deepCss)
check(
  'failed request does not publish a half-tree (last good tree stays critical)',
  service.lastPublished &&
    service.lastPublished.source.input.from === '/srv/css-requests/02-critical-256.css' &&
    service.lastPublished.toString() === criticalCss
)

console.log('\n[4] the following independent style is served normally')
let followingCss = '.after { margin: 0; }\n'
let following = service.handle('04-following.css', followingCss)
check('independent following document succeeds', following.ok === true, JSON.stringify(following).slice(0, 200))
check('following output is exact', following.ok && following.css === followingCss)
check(
  'published tree switches to the following document',
  service.lastPublished.source.input.from === '/srv/css-requests/04-following.css'
)

console.log('\n[5] same process: repeated failures never inherit depth or a half-tree')
let recoveryRounds = 3
for (let round = 0; round < recoveryRounds; round += 1) {
  let a = service.handle('deep-a-' + round + '.css', nestedRules(257))
  check('round ' + round + ': 257 doc A rejected and named',
    a.ok === false && a.document === 'deep-a-' + round + '.css' && a.column === 514)

  let b = service.handle('deep-b-' + round + '.css', nestedRules(300))
  check('round ' + round + ': 300 doc B rejected at the same boundary and named',
    b.ok === false && b.document === 'deep-b-' + round + '.css' &&
      b.column === 514 && /depth 257/.test(b.reason || ''))

  let criticalAgain = service.handle('critical-again-' + round + '.css', criticalCss)
  check('round ' + round + ': 256 document after failures still accepted from depth zero',
    criticalAgain.ok === true && criticalAgain.depth === 256)

  let shallowAgain = service.handle('shallow-again-' + round + '.css', 'a{color:red}')
  check('round ' + round + ': shallow document after failures still exact',
    shallowAgain.ok === true && shallowAgain.css === 'a{color:red}')
}

console.log('\n[6] per-instance depth lifecycle (white box)')
let freshParser = new Parser(new Input('a{}'), { maxDepth: LIMIT })
check('fresh parser starts at depth 0', freshParser.nestingDepth === 0, String(freshParser.nestingDepth))

let okParser = new Parser(new Input(criticalCss, { from: '/srv/whitebox-critical.css' }), { maxDepth: LIMIT })
okParser.parse()
check('successful 256-level parse balances the counter back to 0', okParser.nestingDepth === 0,
  String(okParser.nestingDepth))
check('white-box critical tree has 256 rule nodes', countRules(okParser.root) === 256,
  String(countRules(okParser.root)))

let attackCss = nestedRules(200000)
let attackParser = new Parser(new Input(attackCss, { from: '/srv/whitebox-massive.css' }), { maxDepth: LIMIT })
let attackError = null
let attackStarted = Date.now()
try {
  attackParser.parse()
} catch (error) {
  attackError = error
}
let attackMs = Date.now() - attackStarted
check('200k-level attack is rejected at the boundary',
  attackError && attackError.name === 'CssSyntaxError' && /depth 257/.test(attackError.reason),
  attackError && attackError.message)
check('construction stopped after exactly 256 rule nodes', countRules(attackParser.root) === 256,
  String(countRules(attackParser.root)))
check('200k-level attack rejected in under 2000ms (bounded work)', attackMs < 2000, attackMs + 'ms')

let nextParser = new Parser(new Input(followingCss, { from: '/srv/whitebox-next.css' }), { maxDepth: LIMIT })
nextParser.parse()
check('a brand-new parser after the failed attack parses the next document from depth 0',
  nextParser.nestingDepth === 0 && nextParser.root.toString() === followingCss)

console.log('\n[7] bounded resource use across repeated rejected requests')
let heapBefore = process.memoryUsage().heapUsed
for (let i = 0; i < 100; i += 1) {
  let response = service.handle('repeat-deep-' + i + '.css', deepCss)
  if (response.ok) {
    check('repeat request ' + i + ' must be rejected', false)
    break
  }
}
let heapAfter = process.memoryUsage().heapUsed
let heapDeltaMb = (heapAfter - heapBefore) / (1024 * 1024)
check('100 rejected requests keep heap growth below 32 MiB', heapDeltaMb < 32,
  heapDeltaMb.toFixed(2) + ' MiB')

console.log('\n[8] compatibility: default behavior and ordinary error positions')
let legacyCss = nestedRules(6000)
let legacyRoot = postcss.parse(legacyCss)
check('default parse still accepts the historical 6000-level tree',
  legacyRoot.toString() === legacyCss && maxBlockDepth(legacyRoot) === 6000)

let ordinaryBad = 'a { b;}'
let ordinaryWithout = null
try {
  postcss.parse(ordinaryBad)
} catch (error) {
  ordinaryWithout = error
}
let ordinaryWithLimit = null
try {
  postcss.parse(ordinaryBad, { maxDepth: LIMIT })
} catch (error) {
  ordinaryWithLimit = error
}
check('ordinary syntax error still throws', ordinaryWithLimit && ordinaryWithLimit.name === 'CssSyntaxError')
check('ordinary error position is unchanged with the budget',
  ordinaryWithLimit && ordinaryWithout &&
    ordinaryWithLimit.line === ordinaryWithout.line &&
    ordinaryWithLimit.column === ordinaryWithout.column &&
    ordinaryWithLimit.input.offset === ordinaryWithout.input.offset,
  JSON.stringify({
    withLimit: ordinaryWithLimit && [ordinaryWithLimit.line, ordinaryWithLimit.column],
    without: ordinaryWithout && [ordinaryWithout.line, ordinaryWithout.column]
  }))
check('ordinary error message keeps the original wording',
  ordinaryWithLimit && /:1:5: Unknown word/.test(ordinaryWithLimit.message),
  ordinaryWithLimit && ordinaryWithLimit.message)

console.log('\n' + '='.repeat(64))
console.log('GATE RESULT: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) {
  console.log('FAILED CHECKS: ' + failures.join('; '))
  process.exitCode = 1
} else {
  console.log('DEPTH-LIMIT GATE PASSED')
}
