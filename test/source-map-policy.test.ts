import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'
import { test } from 'uvu'
import { equal, is, match, ok, throws } from 'uvu/assert'

import postcss from '../lib/postcss.js'
import PreviousMap from '../lib/previous-map.js'
import {
  CATEGORY,
  classifyMappingValue,
  classifySourceMapUrl,
  createSourceMapPolicy,
  filterSourceMapAnnotations,
  processSourceMapDocument,
  scanSourceMapAnnotations,
  SourceMapPolicyError
} from '../lib/source-map-policy.js'

let dir = join(__dirname, 'source-map-policy-fixtures')

function deleteDir(path: string): void {
  if (existsSync(path)) {
    readdirSync(path).forEach(i => {
      let file = join(path, i)
      if (lstatSync(file).isDirectory()) {
        deleteDir(file)
      } else {
        unlinkSync(file)
      }
    })
    rmdirSync(path)
  }
}

test.after.each(() => {
  deleteDir(dir)
})

let mapJson = JSON.stringify({
  mappings: '',
  names: [],
  sources: [],
  version: 3
})
let mapB64 = Buffer.from(mapJson).toString('base64')
let dataMapB64 = `data:application/json;base64,${mapB64}`
let dataMapPlain =
  'data:application/json,' + encodeURIComponent(mapJson)

/**
 * Independent policy table. Expected categories and decisions are derived from
 * the task policy (allowlist of map address forms + normalization before
 * scheme inspection), not from the implementation output.
 */
interface PolicyRow {
  action: 'keep' | 'remove'
  address: string
  category: string
  name: string
  obfuscated?: boolean
  scheme?: null | string
}

const POLICY_TABLE: PolicyRow[] = [
  // Ordinary relative paths — the default debugging mapping form.
  {
    action: 'keep',
    address: 'app.css.map',
    category: CATEGORY.RELATIVE,
    name: 'ordinary relative path',
    obfuscated: false,
    scheme: null
  },
  {
    action: 'keep',
    address: './maps/app.map',
    category: CATEGORY.RELATIVE,
    name: 'relative path with ./',
    scheme: null
  },
  {
    action: 'keep',
    address: '../dist/app.css.map',
    category: CATEGORY.RELATIVE,
    name: 'relative path with ../',
    scheme: null
  },
  {
    action: 'keep',
    address: 'app.css.map?v=2',
    category: CATEGORY.RELATIVE,
    name: 'relative path with query',
    scheme: null
  },
  // Data URLs carrying a JSON source map, including casing variants.
  {
    action: 'keep',
    address: dataMapB64,
    category: CATEGORY.DATA_MAP,
    name: 'base64 JSON data URL',
    obfuscated: false,
    scheme: 'data'
  },
  {
    action: 'keep',
    address: `data:application/json;charset=utf-8;base64,${mapB64}`,
    category: CATEGORY.DATA_MAP,
    name: 'base64 JSON data URL with charset',
    scheme: 'data'
  },
  {
    action: 'keep',
    address: `data:application/json;charset=UTF-8;base64,${mapB64}`,
    category: CATEGORY.DATA_MAP,
    name: 'upper-case charset data URL',
    scheme: 'data'
  },
  {
    action: 'keep',
    address: `DATA:APPLICATION/JSON;BASE64,${mapB64}`,
    category: CATEGORY.DATA_MAP,
    name: 'fully upper-case data URL scheme and media type',
    obfuscated: true,
    scheme: 'data'
  },
  {
    action: 'keep',
    address: dataMapPlain,
    category: CATEGORY.DATA_MAP,
    name: 'percent-encoded plain JSON data URL',
    scheme: 'data'
  },
  // Legitimate protocol-bearing maps must not be deleted.
  {
    action: 'keep',
    address: 'https://example.com/assets/app.css.map',
    category: CATEGORY.REMOTE,
    name: 'https map URL',
    obfuscated: false,
    scheme: 'https'
  },
  {
    action: 'keep',
    address: 'hTtPs://Example.COM/Assets/App.CSS.MAP',
    category: CATEGORY.REMOTE,
    name: 'mixed-case https map URL',
    obfuscated: true,
    scheme: 'https'
  },
  {
    action: 'keep',
    address: 'http://example.com/app.map',
    category: CATEGORY.REMOTE,
    name: 'http map URL',
    scheme: 'http'
  },
  {
    action: 'keep',
    address: 'file:///tmp/build/app.css.map',
    category: CATEGORY.FILE,
    name: 'file map URL',
    scheme: 'file'
  },
  {
    action: 'keep',
    address: '//cdn.example.com/maps/app.map',
    category: CATEGORY.PROTOCOL_RELATIVE,
    name: 'protocol-relative map URL',
    scheme: null
  },
  {
    action: 'keep',
    address: '%68%74%74%70%73://example.com/app.map',
    category: CATEGORY.REMOTE,
    name: 'percent-encoded legitimate https scheme',
    obfuscated: true,
    scheme: 'https'
  },
  {
    action: 'keep',
    address: '&#104;ttps://example.com/app.map',
    category: CATEGORY.REMOTE,
    name: 'entity-encoded legitimate https scheme',
    obfuscated: true,
    scheme: 'https'
  },
  // Encoded / obfuscated dangerous protocols must be reached after
  // normalization and classified as blocked.
  {
    action: 'remove',
    address: 'javascript:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'bare javascript protocol',
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'JaVaScRiPt:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'mixed-case javascript protocol',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: '&#106;avascript:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'decimal HTML entity encoded j',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: '&#x6A;avascript:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'hex HTML entity encoded j',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: '&#x4A;aVaScRiPt&#58;alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'hex entity, mixed case and entity colon combined',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'javascript&#58;alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'entity-encoded colon',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'javascript&colon;alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'named entity colon',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: '%6A%61%76%61%73%63%72%69%70%74:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'fully percent-encoded javascript scheme',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'javascript%3Aalert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'percent-encoded colon',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: '%4AavaScr%69pt:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'mixed percent and case encoding',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address:
      '%256A%2561%2576%2561%2573%2563%2572%2569%2570%2574:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'double percent-encoded scheme',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'java script:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'whitespace hidden inside scheme',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'java\\script:alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'backslash hidden inside scheme',
    obfuscated: true,
    scheme: 'javascript'
  },
  {
    action: 'remove',
    address: 'vbscript:msgbox(1)',
    category: CATEGORY.DANGEROUS,
    name: 'vbscript protocol',
    scheme: 'vbscript'
  },
  {
    action: 'remove',
    address: 'data:text/html,<script>alert(1)</script>',
    category: CATEGORY.DANGEROUS,
    name: 'HTML data URL',
    scheme: 'data'
  },
  {
    action: 'remove',
    address: 'data:text/javascript,alert(1)',
    category: CATEGORY.DANGEROUS,
    name: 'JavaScript data URL',
    scheme: 'data'
  },
  // Non-map and non-allowlisted addresses are deterministically rejected.
  {
    action: 'remove',
    address: 'data:image/png;base64,iVBORw0KGgo=',
    category: CATEGORY.UNSUPPORTED,
    name: 'image data URL is not a source map',
    scheme: 'data'
  },
  {
    action: 'remove',
    address: 'ftp://example.com/a.map',
    category: CATEGORY.UNSUPPORTED,
    name: 'ftp protocol not on the allowlist',
    scheme: 'ftp'
  },
  {
    action: 'remove',
    address: '',
    category: CATEGORY.INVALID,
    name: 'empty address',
    scheme: null
  }
]

for (let row of POLICY_TABLE) {
  test(`policy table: ${row.name}`, () => {
    let verdict = classifySourceMapUrl(row.address)
    is(
      verdict.category,
      row.category,
      `category for ${row.name} (normalized=${verdict.normalized})`
    )
    is(verdict.action, row.action, `decision for ${row.name}`)
    is(verdict.keep, row.action === 'keep', `keep flag for ${row.name}`)
    if (row.scheme !== undefined) {
      is(verdict.scheme, row.scheme, `scheme for ${row.name}`)
    }
    if (row.obfuscated !== undefined) {
      is(
        verdict.obfuscated,
        row.obfuscated,
        `obfuscated flag for ${row.name}`
      )
    }
  })
}

test('classification is deterministic across repeated calls', () => {
  let encoded = '&#x4A;aVaScRiPt&#58;alert(1)'
  let first = classifySourceMapUrl(encoded)
  for (let i = 0; i < 20; i++) {
    let again = classifySourceMapUrl(encoded)
    equal(again.category, first.category)
    equal(again.action, first.action)
    equal(again.normalized, first.normalized)
  }
})

test('normalizer keeps unknown entities and malformed percent escapes deterministic', () => {
  // An unknown named entity is preserved while the dangerous scheme is seen.
  let unknownEntity = classifySourceMapUrl('javascript:&bogus;alert(1)')
  is(unknownEntity.category, CATEGORY.DANGEROUS)
  match(unknownEntity.raw, /&bogus;/)

  // A malformed trailing percent sequence makes decodeURIComponent throw; the
  // fallback decodes valid ASCII escapes and preserves the malformed byte.
  let malformed = classifySourceMapUrl(
    '%6A%61%76%61%73%63%72%69%70%74:%E0'
  )
  is(malformed.category, CATEGORY.DANGEROUS)
  is(malformed.scheme, 'javascript')
  match(malformed.normalized, /javascript:%E0$/)
  equal(
    classifySourceMapUrl('%6A%61%76%61%73%63%72%69%70%74:%E0').normalized,
    malformed.normalized
  )
})

test('a policy instance exposes classifyValue and scan with isolated options', () => {
  let policy = createSourceMapPolicy()
  let verdict = policy.classifyValue('url("JaVaScRiPt:alert(1)")')
  is(verdict.category, CATEGORY.DANGEROUS)
  let records = policy.scan('a{}\n/*# sourceMappingURL=app.map */')
  is(records.length, 1)
  is(records[0].verdict.category, CATEGORY.RELATIVE)

  let defaultPolicy = createSourceMapPolicy()
  let allowFtp = createSourceMapPolicy({ allowedSchemes: ['ftp'] })
  is(defaultPolicy.classify('ftp://x/a.map').action, 'remove')
  is(allowFtp.classify('ftp://x/a.map').action, 'keep')
  // Instance defaults are not mutated by per-call option overrides.
  is(policy.classify('ftp://x/a.map').action, 'remove')
})

test('the same URL gets one verdict in every comment spelling', () => {
  let url = '&#106;avascript:alert(1)'
  let direct = classifySourceMapUrl(url)
  let variants = [
    `/*# sourceMappingURL=${url} */`,
    `/*# sourceMappingURL=${url}*/`,
    `/*#  sourceMappingURL=${url} */`,
    `/* # sourceMappingURL=${url} */`,
    `/*#\tsourceMappingURL=${url} */`,
    `/*# sourceMappingURL=${url}   */`,
    `/*# SOURCEMAPPINGURL=${url} */`
  ]
  for (let css of variants) {
    let records = scanSourceMapAnnotations(css)
    is(records.length, 1, `one marker in ${JSON.stringify(css)}`)
    let record = records[0]
    ok(record.closed, 'variant is closed')
    equal(record.verdict.category, direct.category, 'same category')
    equal(record.verdict.action, direct.action, 'same action')
  }
})

test('the same safe URL is retained under every comment spelling', () => {
  let url = 'maps/app.map'
  let variants = [
    `a{}/*# sourceMappingURL=${url} */`,
    `a{}/*#  sourceMappingURL=${url} */`,
    `a{}/* # sourceMappingURL=${url} */`,
    `a{}/*#\tsourceMappingURL=${url} */`,
    `a{}/*# SOURCEMAPPINGURL=${url} */`
  ]
  for (let css of variants) {
    let filtered = filterSourceMapAnnotations(css)
    is(filtered.css, css, `byte-identical retention for ${JSON.stringify(css)}`)
    is(filtered.report.kept, 1)
    is(filtered.report.removed, 0)
  }
})

test('classification is context independent for value wrappers', () => {
  let dangerous = 'JaVaScRiPt:alert(1)'
  let direct = classifySourceMapUrl(dangerous)
  equal(classifyMappingValue(`url("${dangerous}")`).category, direct.category)
  equal(classifyMappingValue(`url('${dangerous}')`).action, direct.action)
  equal(classifyMappingValue(`url(${dangerous})`).category, direct.category)
  equal(
    classifyMappingValue('"https://example.com/a.map"').category,
    CATEGORY.REMOTE
  )
  equal(
    classifyMappingValue("'https://example.com/a.map'").action,
    'keep'
  )
  // A bare value is its own context.
  equal(classifyMappingValue(dangerous).category, CATEGORY.DANGEROUS)
})

test('fixed safe non-data samples survive the default postcss processor unchanged', () => {
  let samples = [
    'a { color: red }\n/*# sourceMappingURL=app.css.map */\n',
    'a{}\n/*# sourceMappingURL=https://example.com/assets/app.css.map */\n',
    'a{}\n/*# sourceMappingURL=file:///tmp/build/app.css.map */',
    'a{}\n/*# sourceMappingURL=//cdn.example.com/maps/app.map */'
  ]
  for (let css of samples) {
    let result = postcss().process(css, { from: undefined })
    is(result.css, css, `safe sample preserved: ${css.slice(0, 60)}`)
  }
})

test('fixed Data URL samples are retained (map pipeline may re-encode them)', () => {
  let samples = [
    `a{}\n/*# sourceMappingURL=${dataMapB64} */`,
    `a{}\n/*# sourceMappingURL=${dataMapPlain} */`,
    `a{}\n/*# sourceMappingURL=DATA:APPLICATION/JSON;BASE64,${mapB64} */`
  ]
  for (let css of samples) {
    let result = postcss().process(css, { from: undefined })
    match(result.css, /\/\*\s*#\s*sourceMappingURL=data:/i, 'data annotation retained')
    match(result.css, /a\{\}/, 'stylesheet body retained')
    ok(!/javascript|&#106;|%6A%61/i.test(result.css), 'no blocked protocol')
  }
})

test('fixed dangerous samples are removed with complete output', () => {
  let cases: {
    css: string
    expected: string
    name: string
    retains?: RegExp
  }[] = [
    {
      css: 'a{}\n/*# sourceMappingURL=&#106;avascript:alert(1) */',
      expected: 'a{}',
      name: 'encoded entity at EOF'
    },
    {
      css: 'a {}\n/*# sourceMappingURL=%6A%61%76%61%73%63%72%69%70%74:alert(1) */\n/* c */\n',
      expected: 'a {}\n/* c */\n',
      name: 'percent encoded with trailing comment',
      retains: /\/\* c \*\//
    },
    {
      css: 'a{}\n/*# sourceMappingURL=safe.map */\nb{}\n/*# sourceMappingURL=JaVaScRiPt:alert(1) */\n/* c */',
      expected:
        'a{}\n/*# sourceMappingURL=safe.map */\nb{}\n/* c */',
      name: 'mixed safe and dangerous annotations',
      retains: /safe\.map/
    }
  ]
  for (let item of cases) {
    let result = postcss().process(item.css, { from: undefined })
    is(result.css, item.expected, item.name)
    if (item.retains) {
      match(result.css, item.retains, `${item.name}: safe content remains`)
    }
    ok(
      !/javascript|&#106;|%6A%61|JaVaScRiPt/i.test(result.css),
      `${item.name}: encoded protocol is gone`
    )
  }
})

test('erroneously truncated annotation is left untouched', () => {
  let truncated = 'a{}\n/*# sourceMappingURL=app.map'
  let result = postcss().process(truncated, { from: undefined })
  is(result.css, truncated)

  let filtered = filterSourceMapAnnotations(truncated)
  is(filtered.css, truncated)
  is(filtered.report.truncated, 1)
  is(filtered.report.removed, 0)

  // A complete blocked annotation before the truncated tail is still handled.
  let mixed =
    'a{}\n/*# sourceMappingURL=javascript:alert(1) */\nb{}\n/*# sourceMappingURL=app.map'
  is(
    postcss().process(mixed, { from: undefined }).css,
    'a{}\nb{}\n/*# sourceMappingURL=app.map'
  )
})

test('ordinary CSS and mapping-free comments keep original output', () => {
  let samples = [
    'a { color: red; }\n',
    'a { color: red; }',
    '/* just a comment */\na { color: red }\n',
    '/*#region layout */\na {}\n/*#endregion */\n',
    '@media (width: 60em) {\n  a { color: red }\n}\n',
    'a{}\n/* hello world */\nb{color:blue}'
  ]
  for (let css of samples) {
    is(postcss().process(css, { from: undefined }).css, css, `noop: ${css}`)
    is(
      postcss([() => {}]).process(css, { from: undefined }).css,
      css,
      `plugin path: ${css}`
    )
  }
})

test('no-plugin and plugin processors agree on policy filtering', () => {
  let docs = [
    'a{}\n/*# sourceMappingURL=app.map */',
    'a{}\n/*# sourceMappingURL=&#106;avascript:x */',
    'a{}\n/*# sourceMappingURL=https://example.com/a.map */\n/* c */'
  ]
  for (let css of docs) {
    let noWork = postcss().process(css, { from: undefined }).css
    let lazy = postcss([() => {}]).process(css, { from: undefined }).css
    is(lazy, noWork, `parity for ${css.slice(0, 50)}`)
  }
})

test('strict transaction rejects a blocked document without output', () => {
  let policy = createSourceMapPolicy()
  let css = 'a{}\n/*# sourceMappingURL=&#106;avascript:alert(1) */\nb{}'
  let original = css

  let error: unknown
  try {
    policy.process(css, { strict: true })
  } catch (e) {
    error = e
  }
  ok(error instanceof SourceMapPolicyError, 'throws SourceMapPolicyError')
  is((error).name, 'SourceMapPolicyError')
  equal((error).report?.violations.length, 1)
  is(css, original, 'original stylesheet string is untouched')

  // Retry with the same policy instance in non-strict mode publishes one
  // complete safe result: blocked span removed, surrounding CSS intact.
  let retried = policy.filter(css)
  is(retried.css, 'a{}\nb{}')
  equal(retried.report.removed, 1)
  ok(!/javascript|&#106;/i.test(retried.css))

  // The rejected document did not poison the policy for the next document.
  let next = policy.filter('z{}\n/*# sourceMappingURL=ok.map */')
  is(next.css, 'z{}\n/*# sourceMappingURL=ok.map */')
  equal(next.report.removed, 0)
})

test('retry with a corrected document publishes the complete safe result', () => {
  let policy = createSourceMapPolicy()
  let dangerous =
    'a{}\n/*# sourceMappingURL=JaVaScRiPt:alert(1) */\n'
  throws(
    () => processSourceMapDocument(dangerous, { strict: true }),
    'SourceMap policy rejected'
  )

  let corrected = 'a{}\n/*# sourceMappingURL=app.css.map */\n'
  let result = policy.process(corrected)
  is(result.css, corrected)
  equal(result.report.removed, 0)
  equal(result.report.kept, 1)
})

test('interleaved documents never inherit previous mapping state', () => {
  let policy = createSourceMapPolicy()
  let dataDoc = 'e{}/*# sourceMappingURL=data:application/json;base64,' + mapB64 + ' */'
  let docs: [string, string][] = [
    ['a{}\n/*# sourceMappingURL=relative.map */', 'a{}\n/*# sourceMappingURL=relative.map */'],
    ['b{}\n/*# sourceMappingURL=&#106;avascript:x */', 'b{}'],
    [
      'c{}\n/*# sourceMappingURL=https://example.com/c.map */',
      'c{}\n/*# sourceMappingURL=https://example.com/c.map */'
    ],
    ['d{}\n/*# sourceMappingURL=%6A%61%76%61%73%63%72%69%70%74:x */', 'd{}'],
    [dataDoc, dataDoc]
  ]

  let firstRun = docs.map(([css]) => policy.filter(css).css)
  let secondRun = docs.map(([css]) => policy.filter(css).css)
  for (let i = 0; i < docs.length; i++) {
    is(firstRun[i], docs[i][1], `document ${i} first run`)
    is(secondRun[i], docs[i][1], `document ${i} retry run`)
    is(firstRun[i], secondRun[i], `document ${i} is stable`)
  }
})

test('policy configuration is isolated between instances', () => {
  let strictAllowFtp = createSourceMapPolicy({ allowedSchemes: ['ftp'] })
  let defaultPolicy = createSourceMapPolicy()

  let url = 'ftp://example.com/a.map'
  is(defaultPolicy.classify(url).category, CATEGORY.UNSUPPORTED)
  is(defaultPolicy.classify(url).action, 'remove')
  is(strictAllowFtp.classify(url).category, CATEGORY.REMOTE)
  is(strictAllowFtp.classify(url).action, 'keep')

  // A custom policy still blocks obfuscated javascript regardless of allowlist.
  let encoded = '%6A%61%76%61%73%63%72%69%70%74:alert(1)'
  is(strictAllowFtp.classify(encoded).category, CATEGORY.DANGEROUS)
})

test('filtering is idempotent', () => {
  let css =
    'a{}\n/*# sourceMappingURL=safe.map */\nb{}\n' +
    '/*# sourceMappingURL=&#x6A;avascript:x */\n/* c */'
  let once = filterSourceMapAnnotations(css)
  let twice = filterSourceMapAnnotations(once.css)
  is(twice.css, once.css)
  equal(twice.report.removed, 0)
})

test('postcss public API exposes the unified policy', () => {
  equal(postcss.sourceMapPolicy.classifySourceMapUrl, classifySourceMapUrl)
  equal(postcss.classifySourceMapUrl('JaVaScRiPt:x').category, CATEGORY.DANGEROUS)
  ok(typeof postcss.sourceMapPolicy.filterSourceMapAnnotations === 'function')
})

test('PreviousMap consumes only allowed addresses and isolates documents', () => {
  // Case-insensitive data URL detection now covers an upper-case scheme too.
  let upperData =
    'a{}\n/*# sourceMappingURL=DATA:APPLICATION/JSON;BASE64,' + mapB64 + ' */'
  let upperRoot = postcss.parse(upperData)
  is(upperRoot.source?.input.map.text, mapJson)
  is(upperRoot.source?.input.map.inline, true)

  // Encoded dangerous annotation is not consumed as a map source.
  let dangerous =
    'a{}\n/*# sourceMappingURL=&#106;avascript:alert(1) */'
  let dangerousRoot = postcss.parse(dangerous)
  is(dangerousRoot.source?.input.map, undefined)
  let pm = new PreviousMap(dangerous, {})
  is(pm.annotation, '&#106;avascript:alert(1)')
  is(pm.inline, false)

  // The next document starts from no previous mapping state.
  let plainRoot = postcss.parse('a{ color: red }')
  is(plainRoot.source?.input.map, undefined)

  // A loose comment spelling is extracted by the same scanner and, when the
  // map file is reachable under `from`, loaded exactly like the canonical form.
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'loose.map'), mapJson)
  let looseCss = 'a{}\n/* # sourceMappingURL=loose.map */'
  let looseRoot = postcss.parse(looseCss, { from: join(dir, 'a.css') })
  is(looseRoot.source?.input.map.text, mapJson)
  is(looseRoot.source?.input.map.annotation, 'loose.map')
})

test('a reused processor processes successive documents independently', () => {
  let processor = postcss([() => {}])
  let safe = 'a{}\n/*# sourceMappingURL=one.map */'
  let bad = 'b{}\n/*# sourceMappingURL=javascript:alert(1) */'
  let plain = 'c{color:red}'

  let r1 = processor.process(safe, { from: undefined }).css
  let r2 = processor.process(bad, { from: undefined }).css
  let r3 = processor.process(plain, { from: undefined }).css
  let r4 = processor.process(safe, { from: undefined }).css

  is(r1, safe)
  is(r2, 'b{}')
  is(r3, plain)
  is(r4, safe)
})

test.run()
