'use strict'

let AtRule = require('./at-rule')
let Comment = require('./comment')
let Declaration = require('./declaration')
let Document = require('./document')
let Input = require('./input')
let PreviousMap = require('./previous-map')
let Root = require('./root')
let Rule = require('./rule')
let sparseSlots = require('./sparse-slots')

const NODE_TYPES = {
  atrule: AtRule,
  comment: Comment,
  decl: Declaration,
  document: Document,
  root: Root,
  rule: Rule
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  let proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hydrateInputs(json, inputs) {
  if (!json.inputs) return inputs
  if (!Array.isArray(json.inputs)) {
    throw new Error('Invalid AST snapshot: `inputs` must be an array')
  }
  return json.inputs.map(input => {
    if (!isPlainObject(input)) {
      throw new Error('Invalid AST snapshot: each input must be an object')
    }
    let inputHydrated = { ...input, __proto__: Input.prototype }
    if (inputHydrated.map) {
      inputHydrated.map = {
        ...inputHydrated.map,
        __proto__: PreviousMap.prototype
      }
    }
    return inputHydrated
  })
}

function resolveInput(source, inputs) {
  let { inputId, ...rest } = source
  if (inputId == null) {
    // Old snapshots (or hand-built ones) carry no input table. Keep the
    // source positions intact and leave the input absent instead of
    // fabricating one.
    return rest
  }
  if (
    !Array.isArray(inputs) ||
    !Number.isInteger(inputId) ||
    inputId < 0 ||
    inputId >= inputs.length
  ) {
    throw new Error(
      'Invalid AST snapshot: source references missing input #' + inputId
    )
  }
  rest.input = inputs[inputId]
  return rest
}

function constructNode(json, inputs, frame) {
  let NodeClass = NODE_TYPES[json.type]
  if (!NodeClass) {
    throw new Error('Unknown node type: ' + json.type)
  }

  let defaults = { ...json }
  delete defaults.inputs
  delete defaults.nodes
  if (defaults.source) {
    defaults.source = resolveInput(defaults.source, inputs)
  }

  let node = new NodeClass(defaults)

  // Rehydrated children are attached after construction. Passing them
  // through the container constructor would re-run insertion spacing
  // normalization and overwrite each child's own `raws.before`.
  if (frame) {
    node.nodes = frame.children
    for (let child of node.nodes) child.parent = node
    if (frame.holes.length > 0) {
      Object.defineProperty(node, sparseSlots, {
        configurable: true,
        enumerable: false,
        value: frame.holes.slice(),
        writable: true
      })
    }
  }
  return node
}

function validateFrame(json) {
  if (!isPlainObject(json)) {
    throw new Error('Invalid AST snapshot: each node must be an object')
  }
  if (!NODE_TYPES[json.type]) {
    throw new Error('Unknown node type: ' + json.type)
  }
  if (json.nodes != null && !Array.isArray(json.nodes)) {
    throw new Error(
      'Invalid AST snapshot: `nodes` of `' +
        json.type +
        '` must be an array when present'
    )
  }
  if (json.source != null && !isPlainObject(json.source)) {
    throw new Error(
      'Invalid AST snapshot: `source` of `' +
        json.type +
        '` must be an object when present'
    )
  }
}

function hydrateOne(json) {
  // An explicit stack instead of recursive calls to survive deeply
  // nested trees. Children are rehydrated before their parent node
  // is constructed. The whole tree is built from local frames only,
  // so a failure never leaves partially linked nodes behind.
  let result
  let stack = [
    {
      childIndex: 0,
      children: [],
      holes: [],
      inputs: hydrateInputs(json),
      json
    }
  ]

  while (stack.length > 0) {
    let frame = stack[stack.length - 1]
    let jsonNodes = frame.json.nodes

    if (jsonNodes && frame.childIndex < jsonNodes.length) {
      let childJson = jsonNodes[frame.childIndex]
      let slotIndex = frame.childIndex
      frame.childIndex += 1

      if (childJson === null || childJson === undefined) {
        // JSON cannot encode array holes: absent children travel as null.
        // Record the original slot and keep the live array compact so all
        // traversals keep working.
        frame.holes.push(slotIndex)
        continue
      }
      validateFrame(childJson)
      stack.push({
        childIndex: 0,
        children: [],
        holes: [],
        inputs: hydrateInputs(childJson, frame.inputs),
        json: childJson
      })
      continue
    }

    stack.pop()
    validateFrame(frame.json)
    let node = constructNode(
      frame.json,
      frame.inputs,
      jsonNodes ? frame : undefined
    )
    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node)
    } else {
      result = node
    }
  }

  return result
}

function fromJSON(json) {
  if (json === null || typeof json !== 'object') {
    throw new Error(
      'Invalid AST snapshot: expected a node object or an array of nodes'
    )
  }
  if (Array.isArray(json)) {
    return json.map(entry =>
      entry === null || entry === undefined ? undefined : hydrateOne(entry)
    )
  }
  return hydrateOne(json)
}

// Cache of the last tree rehydrated from a valid snapshot. Only a fully
// successful hydration is published here, so an invalid snapshot can never
// overwrite a good tree with a half-built one.
let lastValidTree
let lastValidKey

fromJSON.load = function (json, key) {
  let tree = fromJSON(json)
  lastValidTree = tree
  lastValidKey = key
  return tree
}

fromJSON.getCached = function (key) {
  if (arguments.length === 0 || key === lastValidKey) {
    return lastValidTree
  }
  return undefined
}

fromJSON.clearCache = function () {
  lastValidTree = undefined
  lastValidKey = undefined
}

module.exports = fromJSON
fromJSON.default = fromJSON
