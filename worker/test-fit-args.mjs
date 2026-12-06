// A direct tool call with every value written as text (2026-12-07: run_flow refused three times
// with "expected record / boolean / number, received string"; the flow never ran).
import assert from 'node:assert/strict'
import { fitArgsToSchema } from './converse-messages.js'

const schema = { type: 'object', properties: {
  graphId: { type: 'string' },
  inputs: { type: 'object', additionalProperties: {} },
  live: { type: 'boolean' },
  waitSeconds: { type: 'number' },
  count: { type: 'integer' },
  tags: { type: 'array', items: { type: 'string' } },
  either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
  maybe: { type: ['boolean', 'null'] },
} }
const fit = (i) => fitArgsToSchema(i, schema)

// The call from the screenshot.
assert.deepEqual(
  fit({ graphId: '6402', inputs: '{"graphId":"39be"}', live: 'true', waitSeconds: '30' }),
  { graphId: '6402', inputs: { graphId: '39be' }, live: true, waitSeconds: 30 },
)
assert.deepEqual(fit({ live: 'false', count: '4', tags: '["a","b"]', maybe: 'true' }), { live: false, count: 4, tags: ['a', 'b'], maybe: true })
// Text stays text where the schema takes text, also when it looks like a number.
assert.deepEqual(fit({ graphId: '123', either: '5' }), { graphId: '123', either: '5' })
// What is really wrong is left for the server to refuse.
assert.deepEqual(fit({ live: 'ja', waitSeconds: 'soon', count: '1.5', inputs: 'graphId=1', tags: '{"a":1}' }), { live: 'ja', waitSeconds: 'soon', count: '1.5', inputs: 'graphId=1', tags: '{"a":1}' })
assert.deepEqual(fit({ inputs: '{broken' }), { inputs: '{broken' })
// Right types and unknown names pass through untouched; the input object is not changed.
const given = { live: true, waitSeconds: 5, other: 'true' }
assert.deepEqual(fit(given), given)
const text = { live: 'true' }
fit(text)
assert.equal(text.live, 'true')
assert.deepEqual(fitArgsToSchema({ a: '1' }, null), { a: '1' })
assert.deepEqual(fit({ constructor: 'true' }), { constructor: 'true' })
console.log('test-fit-args: ok')
