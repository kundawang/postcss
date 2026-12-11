import { test } from 'uvu'
import { equal, is, match, ok } from 'uvu/assert'

import postcss, { MAX_NESTING_DEPTH, parse } from '../lib/postcss.js'
import type { Root, Rule } from '../lib/postcss.js'

const LIMIT = MAX_NESTING_DEPTH

interface ManifestEntry {
  braceOffset: number
  column: number
  depth: number
  line: number
  selector: string
}

interface BlockInfo {
  depth: number
  selector: string
  startOffset: number | undefined
}

interface CompileOk {
  css: string
  depth: number
  document: string
  ok: true
}

interface CompileFailure {
  column: number | undefined
  document: string
  file: string | undefined
  line: number | undefined
  message: string
  name: string
  ok: false
  reason: string
}

type CompileResult = CompileFailure | CompileOk

interface RequestService {
  compile(documentName: string, css: string): CompileResult
  published(): null | Root
}

function nestedRules(depth: number, leaf = 'color:red'): string {
  return 'a{'.repeat(depth) + leaf + '}'.repeat(depth)
}

// Independent manifest: the high-density sample is a chain of `a` rules.
function ruleChainManifest(depth: number): ManifestEntry[] {
  let manifest: ManifestEntry[] = []
  for (let level = 1; level <= depth; level += 1) {
    let braceOffset = level * 2 - 1
    manifest.push({
      braceOffset,
      column: braceOffset + 1,
      depth: level,
      line: 1,
      selector: 'a'
    })
  }
  return manifest
}

function collectBlocks(root: Root): BlockInfo[] {
  let blocks: BlockInfo[] = []
  let stack: { depth: number; node: any }[] = [{ depth: 0, node: root }]
  while (stack.length) {
    let { depth, node } = stack.pop()!
    if (node.type === 'rule' || node.type === 'atrule') {
      blocks.push({
        depth,
        selector: node.selector || node.name,
        startOffset: node.source?.start?.offset
      })
    }
    let children = node.nodes || []
    for (let i = children.length - 1; i >= 0; i -= 1) {
      stack.push({ depth: depth + 1, node: children[i] })
    }
  }
  return blocks
}

function blockChain(root: Root): { depth: number; selector: string }[] {
  return collectBlocks(root).map(block => ({
    depth: block.depth,
    selector: block.selector
  }))
}

function blockDepth(root: Root): number {
  return collectBlocks(root).reduce((max, block) => Math.max(max, block.depth), 0)
}

function catchError(fn: () => unknown): any {
  try {
    fn()
  } catch (error) {
    return error
  }
  throw new Error('Expected function to throw')
}

test('the bounded policy constant is fixed at 256 levels', () => {
  is(LIMIT, 256)
  is(postcss.MAX_NESTING_DEPTH, 256)
})

test('normal shallow document stays byte-identical and keeps positions', () => {
  let css = 'body {\n  color: red;\n}\n'
  let bounded = parse(css, { from: '/srv/docs/shallow.css', maxDepth: LIMIT })
  let unlimited = parse(css, { from: '/srv/docs/shallow.css' })

  equal(bounded.toString(), css)
  equal(bounded.toString(), unlimited.toString())

  let rule = bounded.first as Rule
  is(rule.type, 'rule')
  is(rule.selector, 'body')
  is(rule.source?.start?.line, 1)
  is(rule.source?.start?.column, 1)
  is(rule.source?.start?.offset, 0)
  is(rule.source?.end?.line, 3)
  is(rule.source?.end?.column, 1)
  is(rule.source?.input.from, '/srv/docs/shallow.css')

  let decl = rule.first
  is(decl?.type, 'decl')
  is((decl as any).prop, 'color')
  is((decl as any).value, 'red')
})

test('critical depth 256 is accepted and matches the independent tree manifest', () => {
  let css = nestedRules(256)
  let from = '/srv/docs/critical-256.css'
  let bounded = parse(css, { from, maxDepth: LIMIT })
  let reference = parse(css, { from, maxDepth: Number.POSITIVE_INFINITY })

  is(bounded.toString(), css)
  is(blockDepth(bounded), 256)
  equal(bounded.toJSON(), reference.toJSON())

  let chain = blockChain(bounded).filter(item => item.selector === 'a')
  is(chain.length, 256)
  equal(chain, ruleChainManifest(256).map(item => ({
    depth: item.depth,
    selector: 'a'
  })))

  let deepest = chain[chain.length - 1]
  is(deepest.depth, 256)

  // node.source.start points at the selector word (`a`), one offset before
  // its opening brace for the compact `a{` form.
  let offsets = collectBlocks(bounded)
    .filter(block => block.selector === 'a')
    .map(block => block.startOffset)
  equal(offsets, ruleChainManifest(256).map(item => item.braceOffset - 1))
})

test('depth 255 is accepted while depth 257 is rejected at the boundary', () => {
  is(parse(nestedRules(255), { maxDepth: LIMIT }).toString(), nestedRules(255))
  is(parse(nestedRules(256), { maxDepth: LIMIT }).toString(), nestedRules(256))

  let css = nestedRules(257)
  let error = catchError(() =>
    parse(css, { from: '/srv/docs/overdeep-257.css', maxDepth: LIMIT })
  )

  is(error.name, 'CssSyntaxError')
  match(error.message, /\/srv\/docs\/overdeep-257\.css:1:514:/)
  match(error.reason, /Nesting depth 257 exceeds the maxDepth limit of 256/)
  match(error.message, /overdeep-257\.css/)
  is(error.file, '/srv/docs/overdeep-257.css')
  is(error.line, 1)
  is(error.column, 514)
  is(error.endLine, 1)
  is(error.endColumn, 515)
  is(error.input.offset, 513)
  is(error.input.source, css)
  match(error.showSourceCode(), /\^/)
})

test('multiline over-deep path reports the exact line and column', () => {
  let css = 'a{\n'.repeat(257) + 'color:red;' + '}\n'.repeat(257)
  let error = catchError(() =>
    parse(css, { from: '/srv/docs/overdeep-lines.css', maxDepth: LIMIT })
  )

  is(error.name, 'CssSyntaxError')
  is(error.line, 257)
  is(error.column, 2)
  is(error.endColumn, 3)
  is(error.input.offset, 769)
  match(error.message, /overdeep-lines\.css:257:2: Nesting depth 257/)
})

test('rules and at-rules share one nesting budget', () => {
  let mixed = '@media{a{'.repeat(128) + 'color:red' + '}'.repeat(256)
  let root = parse(mixed, { maxDepth: LIMIT })
  is(root.toString(), mixed)
  is(blockDepth(root), 256)

  let tooDeep = '@media{a{'.repeat(129) + 'color:red' + '}'.repeat(258)
  let error = catchError(() => parse(tooDeep, { maxDepth: LIMIT }))
  is(error.name, 'CssSyntaxError')
  match(error.reason, /Nesting depth 257 exceeds the maxDepth limit of 256/)

  let smallMixed = '@media{a{@supports{b{color:red}}}}'
  is(parse(smallMixed, { maxDepth: 4 }).toString(), smallMixed)
  let smallError = catchError(() => parse(smallMixed, { maxDepth: 3 }))
  match(smallError.reason, /Nesting depth 4 exceeds the maxDepth limit of 3/)
})

test('the option can tighten, disable, and validate the budget', () => {
  let css = nestedRules(3)
  is(parse(css, { maxDepth: 3 }).toString(), css)
  match(
    catchError(() => parse(nestedRules(4), { maxDepth: 3 })).reason,
    /Nesting depth 4 exceeds the maxDepth limit of 3/
  )
  is(parse(nestedRules(10), { maxDepth: Number.POSITIVE_INFINITY }).toString(), nestedRules(10))
  is(parse(nestedRules(10), { maxDepth: null }).toString(), nestedRules(10))
  is(parse(nestedRules(256), { maxDepth: 256.9 }).toString(), nestedRules(256))

  let negative = catchError(() => parse('a{}', { maxDepth: -1 }))
  is(negative.constructor, TypeError)
  match(negative.message, /maxDepth must be a non-negative finite number/)

  let notNumber = catchError(() => parse('a{}', { maxDepth: 'deep' as any }))
  is(notNumber.constructor, TypeError)

  let zero = catchError(() => parse('a{}', { maxDepth: 0 }))
  match(zero.reason, /Nesting depth 1 exceeds the maxDepth limit of 0/)
})

test('the library default keeps accepting the historical 6000-level tree', () => {
  let depth = 6000
  let css = nestedRules(depth)
  let root = parse(css)
  is(root.toString(), css)
  is(blockDepth(root), depth)
})

test('ordinary syntax error positions are unchanged when the budget is set', () => {
  let css = 'a { b;}'
  let without = catchError(() => parse(css))
  let withLimit = catchError(() => parse(css, { maxDepth: LIMIT }))

  is(withLimit.name, 'CssSyntaxError')
  match(withLimit.message, /:1:5: Unknown word/)
  is(withLimit.line, without.line)
  is(withLimit.column, without.column)
  is(withLimit.input.offset, without.input.offset)
  equal(withLimit.input.source, without.input.source)
})

test('a bare block entry is counted and balanced', () => {
  let root = parse('{}', { maxDepth: LIMIT })
  is(root.toString(), '{}')
  is(blockDepth(root), 1)
})

// Simulates the long-running request handler from the task: each request
// gets its own parser/budget; a rejected document is reported by name and
// never publishes a replacement tree.
function createRequestService(): RequestService {
  let published: null | Root = null

  function compile(documentName: string, css: string): CompileResult {
    let from = '/srv/requests/' + documentName
    try {
      let root = parse(css, { from, maxDepth: LIMIT })
      published = root
      return {
        css: root.toString(),
        depth: blockDepth(root),
        document: documentName,
        ok: true
      }
    } catch (error: any) {
      return {
        column: error.column,
        document: documentName,
        file: error.file,
        line: error.line,
        message: error.message,
        name: error.name,
        ok: false,
        reason: error.reason
      }
    }
  }

  return {
    compile,
    published: () => published
  }
}

test('fixed sample sequence: shallow, critical, over-deep, independent style', () => {
  let service = createRequestService()

  let shallowCss = 'body { color: red; }\n'
  let shallow = service.compile('01-shallow.css', shallowCss)
  is(shallow.ok, true)
  if (shallow.ok) {
    equal(shallow.css, shallowCss)
    is(shallow.depth, 1)
  }

  let criticalCss = nestedRules(256)
  let critical = service.compile('02-critical-256.css', criticalCss)
  is(critical.ok, true)
  if (critical.ok) {
    equal(critical.css, criticalCss)
    is(critical.depth, 256)
    equal(critical.css, parse(criticalCss, { maxDepth: Infinity }).toString())
  }
  let publishedAfterCritical = service.published()
  ok(publishedAfterCritical)
  is(publishedAfterCritical.source?.input.from, '/srv/requests/02-critical-256.css')

  let deepCss = nestedRules(257)
  let deep = service.compile('03-overdeep-257.css', deepCss)
  is(deep.ok, false)
  if (!deep.ok) {
    is(deep.name, 'CssSyntaxError')
    is(deep.document, '03-overdeep-257.css')
    is(deep.file, '/srv/requests/03-overdeep-257.css')
    match(deep.reason, /depth 257.*limit of 256/)
    is(deep.line, 1)
    is(deep.column, 514)
    match(deep.message, /03-overdeep-257\.css:1:514/)
  }

  // The failed document must not replace the last published good tree
  // with a half-built tree.
  let stillPublished = service.published()
  ok(stillPublished)
  is(stillPublished.source?.input.from, '/srv/requests/02-critical-256.css')
  is(stillPublished.toString(), criticalCss)

  let followingCss = '.after { margin: 0; }\n'
  let following = service.compile('04-following.css', followingCss)
  is(following.ok, true)
  if (following.ok) {
    equal(following.css, followingCss)
    is(following.depth, 1)
  }
  is(service.published()?.source?.input.from, '/srv/requests/04-following.css')
})

test('failures do not carry depth or tree state into later documents', () => {
  let service = createRequestService()
  let deep257 = nestedRules(257)
  let deep300 = nestedRules(300)

  for (let round = 0; round < 3; round += 1) {
    let failedA = service.compile(`deep-a-${round}.css`, deep257)
    is(failedA.ok, false)
    if (!failedA.ok) {
      is(failedA.document, `deep-a-${round}.css`)
      is(failedA.column, 514)
    }

    let failedB = service.compile(`deep-b-${round}.css`, deep300)
    is(failedB.ok, false)
    if (!failedB.ok) {
      is(failedB.document, `deep-b-${round}.css`)
      // Both samples are compact one-line chains; the boundary brace is
      // always the 257th opener, regardless of the attacked total depth.
      is(failedB.column, 514)
      match(failedB.reason, /depth 257/)
    }

    // A fresh critical document must always start its depth at zero and
    // still accept exactly 256 levels after repeated failures.
    let critical = service.compile(`critical-${round}.css`, nestedRules(256))
    is(critical.ok, true)
    if (critical.ok) is(critical.depth, 256)

    let shallow = service.compile(`shallow-${round}.css`, 'a{color:red}')
    is(shallow.ok, true)
    if (shallow.ok) equal(shallow.css, 'a{color:red}')
  }

  // The process-wide default entry is unaffected as well.
  is(parse(nestedRules(6000)).toString(), nestedRules(6000))
})

test('processor with plugins rejects the document and serves the next one', async () => {
  let identity = () => () => {}
  let processor = postcss([identity()])

  let syncError = catchError(() =>
    processor.process(nestedRules(257), {
      from: '/srv/requests/plugin-deep.css',
      maxDepth: LIMIT
    }).root
  )
  is(syncError.name, 'CssSyntaxError')
  match(syncError.message, /plugin-deep\.css:1:514/)

  let asyncError: any = null
  try {
    await processor
      .process(nestedRules(257), { from: '/srv/requests/plugin-async-deep.css', maxDepth: LIMIT })
      .async()
  } catch (error) {
    asyncError = error
  }
  is(asyncError?.name, 'CssSyntaxError')
  match(asyncError?.message, /plugin-async-deep\.css/)

  let next = await processor.process('.next { color: green; }', {
    from: '/srv/requests/plugin-next.css'
  })
  equal(next.css, '.next { color: green; }')
  is(next.root.first?.source?.input.from, '/srv/requests/plugin-next.css')
})

test('a very large high-density attack stops at the boundary quickly', () => {
  let css = nestedRules(200000)
  let started = Date.now()
  let error = catchError(() =>
    parse(css, { from: '/srv/requests/massive.css', maxDepth: LIMIT })
  )
  let elapsed = Date.now() - started

  is(error.name, 'CssSyntaxError')
  is(error.input.offset, 513)
  match(error.reason, /depth 257/)
  ok(elapsed < 5000, `rejection took ${elapsed}ms`)
})

test.run()
