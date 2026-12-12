import { test } from 'uvu'
import { equal, instance, is, ok, throws } from 'uvu/assert'
import * as v8 from 'v8'

import postcss, {
  AtRule,
  Comment,
  Declaration,
  Document,
  Input,
  Root,
  Rule
} from '../lib/postcss.js'

// Non-enumerable marker key used by the hydrator (see lib/sparse-slots.js).
const SPARSE_SLOTS = '__postcssSparseSlots'

function hydrateRoot(snapshot: object | object[]): Root {
  let rehydrated = postcss.fromJSON(snapshot)
  if (!(rehydrated instanceof Root)) throw new Error('Expected Root')
  return rehydrated
}

// Independent tree manifest: the ordered list of facts a structurally
// complete round-trip has to preserve. It intentionally includes comments,
// leading whitespace, nested rules, custom fields and a node without a
// source position.
function buildFixedTree(): Root {
  let root = postcss.parse(
    '\n\n@media screen {\n  .outer {\n    color: red;\n    /* keep me */\n  }\n}\n.tail { width: 0 }\n'
  )

  // Custom fields on every node kind, including nested custom data.
  let rootAny = root as any
  rootAny._treeMeta = { flags: [1, 2, { deep: true }], plugin: 'round-trip' }
  let atRule = root.first as AtRule
  ;(atRule as any)._atMeta = 'at-custom'
  let rule = atRule.first as Rule
  ;(rule as any)._ruleMeta = 42
  let decl = rule.first as Declaration
  ;(decl as any)._declMeta = { nested: ['a', 'b'] }
  let comment = rule.last as Comment
  ;(comment as any)._commentMeta = null

  // A node with a missing source position.
  delete comment.source

  // Custom data living inside raws must survive too.
  ;(decl.raws as any)._rawMeta = { keep: true }

  return root
}

// Plain-data manifest of a tree: type, order, texts, custom fields, source
// positions, raws and parent relations, independent of class identity.
function manifest(node: any, trail: number[] = []): any {
  let entry: any = {
    custom: {},
    parentTrail: node.parent ? trail.slice(0, -1) : null,
    raws: node.raws ? JSON.parse(JSON.stringify(node.raws)) : undefined,
    trail: trail.slice(),
    type: node.type
  }

  for (let key of ['selector', 'prop', 'value', 'name', 'params', 'text']) {
    if (key in node) entry[key] = node[key]
  }
  for (let key of Object.keys(node)) {
    if (key.startsWith('_')) entry.custom[key] = node[key]
  }
  if (node.source) {
    entry.source = {
      end: node.source.end ? { ...node.source.end } : undefined,
      hasInput: node.source.input instanceof Input,
      inputCss: node.source.input ? node.source.input.css : undefined,
      start: { ...node.source.start }
    }
  } else {
    entry.source = null
  }
  if (node.nodes) {
    entry.nodes = node.nodes.map((child: any, i: number) =>
      manifest(child, trail.concat(i))
    )
  }
  return entry
}

test('rehydrates a JSON AST', () => {
  let cssWithMap = postcss().process(
    '.foo { color: red; font-size: 12pt; } /* abc */ @media (width: 60em) { }',
    {
      from: 'x.css',
      map: {
        inline: true
      },
      stringifier: postcss.stringify
    }
  ).css

  let root = postcss.parse(cssWithMap)

  let json = root.toJSON()
  let serialized = v8.serialize(json)
  let deserialized = v8.deserialize(serialized)
  let rehydrated = postcss.fromJSON(deserialized as object)
  if (!(rehydrated instanceof Root)) throw new Error('Expected Root')

  rehydrated.nodes[0].remove()

  is(rehydrated.nodes.length, 3)

  is(
    postcss().process(rehydrated, {
      from: undefined,
      map: {
        inline: true
      },
      stringifier: postcss.stringify
    }).css,
    `/* abc */ @media (width: 60em) { }
/*# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInguY3NzIl0sIm5hbWVzIjpbXSwibWFwcGluZ3MiOiJBQUFzQyxRQUFRLEVBQUUsdUJBQXVCIiwiZmlsZSI6InRvLmNzcyIsInNvdXJjZXNDb250ZW50IjpbIi5mb28geyBjb2xvcjogcmVkOyBmb250LXNpemU6IDEycHQ7IH0gLyogYWJjICovIEBtZWRpYSAod2lkdGg6IDYwZW0pIHsgfSJdfQ== */`
  )
})

test('preserves node raws when rehydrating a JSON AST', () => {
  let css = 'a {}\nb {}\n\nc {}\n'
  let root = postcss.parse(css)

  let rehydrated = postcss.fromJSON(JSON.parse(JSON.stringify(root.toJSON())))
  if (!(rehydrated instanceof Root)) throw new Error('Expected Root')

  is(rehydrated.toString(), css)
  is(rehydrated.nodes[1].raws.before, '\n')
  is(rehydrated.nodes[2].raws.before, '\n\n')
})

test('rehydrates an array of Nodes via JSON.stringify', () => {
  let root = postcss.parse('.cls { color: orange; }')

  let rule = root.first as Rule
  let json = JSON.stringify(rule.nodes)
  let rehydrated = postcss.fromJSON(JSON.parse(json)) as any
  instance(rehydrated[0], Declaration)
  instance(rehydrated[0].source?.input, Input)
})

test('throws when rehydrating an invalid JSON AST', () => {
  throws(() => {
    postcss.fromJSON({ type: 'not-a-node-type' })
  }, 'Unknown node type: not-a-node-type')
})

test('does not allow to change prototype', () => {
  let node = postcss.fromJSON(
    JSON.parse(
      '{"type":"decl","prop":"color","value":"red","__proto__":{"hijacked":true}}'
    )
  )
  // @ts-expect-error
  equal(typeof node.hijacked, 'undefined')
})

test('performs a complete structural round-trip against the tree manifest', () => {
  let root = buildFixedTree()
  let expected = manifest(root)

  let snapshot = JSON.parse(JSON.stringify(root.toJSON()))
  let rehydrated = postcss.fromJSON(snapshot)
  if (!(rehydrated instanceof Root)) throw new Error('Expected Root')

  // 1. Types, order, texts and custom fields match the independent manifest.
  equal(manifest(rehydrated), expected)

  // 2. Class identity is restored for every node and its input.
  instance(rehydrated, Root)
  instance(rehydrated.first, AtRule)
  let innerRule = (rehydrated.first as AtRule).first as Rule
  instance(innerRule, Rule)
  instance(innerRule.first, Declaration)
  instance(innerRule.last, Comment)
  instance(innerRule.first!.source!.input, Input)

  // 3. Parent relations form the same tree, including the missing-source node.
  rehydrated.walk((node: any) => {
    if (node.type !== 'root') ok(node.parent, `${node.type} has a parent`)
  })
  is((innerRule.last as Comment).source, undefined)

  // 4. Leading whitespace and all raws reproduce the original text.
  is(rehydrated.toString(), root.toString())

  // 5. A second round-trip keeps producing the identical manifest.
  let again = postcss.fromJSON(JSON.parse(JSON.stringify(rehydrated.toJSON())))
  equal(manifest(again), expected)
})

test('the serialized snapshot is self-contained across processes', () => {
  let root = buildFixedTree()

  // v8 structured serialization has no shared in-process node/input tables:
  // everything the hydrator needs has to travel inside the snapshot itself.
  let transferred = v8.deserialize(v8.serialize(root.toJSON()))
  let rehydrated = hydrateRoot(transferred as object)

  equal(manifest(rehydrated), manifest(root))
  rehydrated.walk((node: any) => {
    if (node.source) instance(node.source.input, Input)
  })
})

test('rehydrates Document nodes with their roots', () => {
  let document = postcss.document()
  document.append(postcss.parse('a { color: red }'))
  document.append(postcss.parse('b { margin: 0 }'))

  let rehydrated = postcss.fromJSON(
    JSON.parse(JSON.stringify(document.toJSON()))
  )
  if (!(rehydrated instanceof Document)) throw new Error('Expected Document')
  is(rehydrated.nodes.length, 2)
  instance(rehydrated.first, Root)
  is(rehydrated.first!.parent, rehydrated)
  is(rehydrated.toString(), document.toString())
})

test('preserves sparse node slots without breaking traversal', () => {
  let root = postcss.parse('a { color: red } b { width: 0 } /* c */')
  let snapshot: any = root.toJSON()
  snapshot.nodes[1] = null // JSON can only represent the hole as null

  let rehydrated = hydrateRoot(JSON.parse(JSON.stringify(snapshot)))

  // Live tree stays compact and fully traversable.
  is(rehydrated.nodes.length, 2)
  let seen: string[] = []
  rehydrated.walk(node => {
    seen.push(node.type)
  })
  equal(seen, ['rule', 'decl', 'comment'])

  // The original sparse layout is recorded and re-emitted by toJSON.
  equal((rehydrated as any)[SPARSE_SLOTS], [1])
  let reSerialized: any = rehydrated.toJSON()
  is(reSerialized.nodes[1], null)
  is(reSerialized.nodes[0].type, 'rule')
  is(reSerialized.nodes[2].type, 'comment')

  // Another hydration round restores the same compact tree and slot table.
  let again = hydrateRoot(JSON.parse(JSON.stringify(reSerialized)))
  is(again.nodes.length, 2)
  equal((again as any)[SPARSE_SLOTS], [1])
})

test('keeps surviving indices stable with multiple sparse slots', () => {
  let root = postcss.parse('a {} b {} c {} d {}')
  let snapshot: any = root.toJSON()
  snapshot.nodes[0] = null
  snapshot.nodes[2] = null

  let rehydrated = hydrateRoot(JSON.parse(JSON.stringify(snapshot)))
  equal(
    rehydrated.nodes.map((node: any) => node.selector),
    ['b', 'd']
  )
  equal((rehydrated as any)[SPARSE_SLOTS], [0, 2])

  let reSerialized: any = rehydrated.toJSON()
  is(reSerialized.nodes[0], null)
  is(reSerialized.nodes[1].selector, 'b')
  is(reSerialized.nodes[2], null)
  is(reSerialized.nodes[3].selector, 'd')
})

test('accepts old snapshots without an input table', () => {
  let oldSnapshot = {
    nodes: [
      {
        nodes: [],
        raws: { before: '', between: ' ' },
        selector: 'a',
        source: {
          end: { column: 4, line: 1 },
          start: { column: 1, line: 1 }
        },
        type: 'rule'
      }
    ],
    raws: { after: '' },
    type: 'root'
  }

  let rehydrated = hydrateRoot(oldSnapshot)
  is(rehydrated.toString(), 'a {}')
  is(rehydrated.first!.source!.input, undefined)
  equal(rehydrated.first!.source!.start, { column: 1, line: 1 })
})

test('rejects snapshots whose source points at a missing input', () => {
  let root = postcss.parse('a {}')
  let snapshot: any = root.toJSON()
  snapshot.nodes[0].source.inputId = 99

  throws(
    () => postcss.fromJSON(snapshot),
    /references missing input #99/
  )
})

test('rejects malformed snapshots with explicit errors', () => {
  throws(() => postcss.fromJSON(null as unknown as object), /Invalid AST snapshot/)
  throws(() => postcss.fromJSON({ raws: {} }), /Unknown node type: undefined/)
  throws(
    () => postcss.fromJSON({ nodes: {}, type: 'root' }),
    /`nodes` .* must be an array/
  )
  throws(
    () => postcss.fromJSON({ inputs: {}, type: 'root' }),
    /`inputs` must be an array/
  )
  throws(
    () => postcss.fromJSON({ source: [], type: 'root' }),
    /`source` .* must be an object/
  )
})

test('does not allow snapshot fields to pollute prototypes', () => {
  let polluting = JSON.parse(
    '{"type":"root","nodes":[],"constructor":{"prototype":{"polluted":true}}}'
  )
  let rehydrated = postcss.fromJSON(polluting) as any
  equal(({} as any).polluted, undefined)
  equal(typeof rehydrated.constructor, 'object')
})

function hydrateCached(snapshot: object, key: string): Root {
  let rehydrated = postcss.fromJSON.load(snapshot, key)
  if (!(rehydrated instanceof Root)) throw new Error('Expected Root')
  return rehydrated
}

test('never publishes a half-built tree and retries start from scratch', () => {
  let good = hydrateCached(buildFixedTree().toJSON(), 'tree-a')
  let goodFirst = good.first

  let broken = buildFixedTree().toJSON() as any
  broken.nodes[0].nodes[0].type = 'broken'

  // The invalid snapshot fails instead of replacing the cached valid tree.
  throws(() => postcss.fromJSON.load(broken, 'tree-b'), /Unknown node type/)
  is(postcss.fromJSON.getCached('tree-a'), good)
  is(postcss.fromJSON.getCached('tree-b'), undefined)

  // Fixing the snapshot allows a clean retry: no leftover parent links or
  // temporary fields from the failed attempt.
  let fixed = buildFixedTree().toJSON()
  let retried = hydrateCached(fixed, 'tree-b')
  is(postcss.fromJSON.getCached('tree-b'), retried)
  ok(retried !== good, 'retry builds a fresh tree')
  is(retried.first!.parent, retried)
  ok(retried.first !== goodFirst)
  ok(!(SPARSE_SLOTS in retried))

  postcss.fromJSON.clearCache()
  is(postcss.fromJSON.getCached(), undefined)
})

test('hydrated trees do not share node identity across loads', () => {
  let snapshot = buildFixedTree().toJSON()
  let first = hydrateRoot(snapshot)
  let second = hydrateRoot(snapshot)

  ok(first !== second, 'each load builds a distinct tree')
  ok(first.first !== second.first, 'node identities are not shared')
  equal(manifest(first), manifest(second))
})

test.run()
