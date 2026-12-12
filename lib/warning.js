'use strict'

let Container = require('./container')
let { my } = require('./symbols')

class Warning {
  constructor(text, opts = {}) {
    this.type = 'warning'
    this.text = text

    if (opts.node && opts.node.source) {
      if (!opts.node[my]) {
        // The node comes from another PostCSS copy in node_modules, so it does
        // not have this copy’s methods. Container#normalize() rebuilds such
        // nodes on insert, but a node passed straight to Result#warn() never
        // goes through it.
        Container.rebuild(opts.node)
      }
      // Freeze the whole range at warning creation time. Keeping only the
      // start line/column and recomputing the rest later lets later mutations
      // of the node (changed values, removed sources, moved subtrees) make the
      // formatted warning disagree with its stored positions, and a `word`
      // that has since disappeared silently falls back to the whole node.
      let range = opts.node.rangeBy(opts)
      this.line = range.start.line
      this.column = range.start.column
      this.endLine = range.end.line
      this.endColumn = range.end.column
      // Remember the input this range belongs to, so the warning keeps its
      // file origin even if the node is later removed and loses its source.
      this.input = opts.node.source.input
    }

    for (let opt in opts) {
      // Coordinates are derived from the frozen range and must not be
      // overwritten by option keys that happen to share their names
      // (`opts.end` is an end position, not `endLine`/`endColumn`).
      if (
        opt === 'line' ||
        opt === 'column' ||
        opt === 'endLine' ||
        opt === 'endColumn'
      ) {
        continue
      }
      this[opt] = opts[opt]
    }
  }

  toString() {
    if (this.node) {
      if (this.input) {
        // Format from the range snapshotted when the warning was created.
        // The node may have been modified since, so its current source must
        // not be asked to recompute the range.
        return this.input.error(
          this.text,
          { column: this.column, line: this.line },
          { column: this.endColumn, line: this.endLine },
          { plugin: this.plugin }
        ).message
      }

      // Node without source (e.g. built manually): preserve the previous
      // sourceless formatting.
      let prefix = this.plugin ? this.plugin + ': ' : ''
      return prefix + '<css input>: ' + this.text
    }

    if (this.plugin) {
      return this.plugin + ': ' + this.text
    }

    return this.text
  }
}

module.exports = Warning
Warning.default = Warning
