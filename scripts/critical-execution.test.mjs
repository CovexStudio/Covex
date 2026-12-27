import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { grade, inventoryText, manifest, rustCases, vitestCases } from './critical-execution.mjs'

const cli = fileURLToPath(new URL('./critical-execution.mjs', import.meta.url))
const amount = manifest.required.find(c => c.name.includes('accepts one sompi and the uint64 limit'))
const skipped = manifest.skips.filter(c => c.check === 'compiler')
const [gates, buttons, status] = manifest.capacity.compiler
const compiler = [
  ...['keeps compile ready when the contract has no constructor',
    'waits for a pubkey constructor before compile is ready',
    'encodes a pubkey constructor as bytes',
    'emits blake2b of a byte array compared with a byte[32] image']
    .map(name => ({file: gates, name: 'compiler gate sources ' + name})),
  {file: buttons, name: 'opcode buttons apply a compiling contract has a button for every compiling opcode and every insertable Studio opcode inserts'},
  manifest.required.find(c => c.file === status), ...skipped,
].map(({file, name}) => ({file, name, status: 'passed'}))

test('a missing money test names its owner and exact assertion', () => {
  assert.throws(() => grade('frontend', []), /\[Finance\].*accepts one sompi and the uint64 limit/)
  for (const status of ['skipped', 'failed', 'todo', 'pending', undefined]) {
    assert.throws(() => grade('frontend', [{...amount, status}]), /Unexpected .*\[Finance\]/)
  }
})

test('the isolated compiler must execute the tests deferred from the normal run', () => {
  assert.deepEqual(grade('compiler', compiler), {passed: 8, skipped: 0})
  assert.throws(() => grade('compiler', [...compiler, ...compiler]), /Duplicate test/)
  const incomplete = compiler.slice(0, -1)
  assert.throws(() => grade('compiler', incomplete), /Missing 1 test.*\n\[Compiler\]/)
  assert.throws(() => grade('compiler', [...incomplete, {...compiler.at(-1), name: 'unrelated'}]), /Missing 1/)
  assert.throws(() => grade('compiler', [...incomplete, {...compiler.at(-1), status: 'skipped'}]), /Unexpected skipped/)
  assert.throws(() => grade('frontend', compiler), /Unexpected passed/)
  assert.throws(() => grade('transitions', []), /\[Protocol\]/)
  assert.throws(() => grade('backend', []), /Missing .*backend/)
})

test('a changed ignore or extra backend skip is blocking', () => {
  const name = manifest.ignores.find(item => item.reason.startsWith('Live mainnet')).name
  assert.throws(() => grade('backend', [{file: 'backend', name, status: 'passed'}]), /Unexpected passed.*Security/)
  assert.throws(() => grade('backend', [{file: 'backend', name: 'new', status: 'skipped'}]), /Unexpected skipped/)
})

test('malformed totals, hidden failures, wrong paths or duplicate Vitest files cannot pass', () => {
  const row = {name: cli, status: 'passed', message: '',
    assertionResults: [{fullName: 'example', status: 'passed', failureMessages: []}]}
  const report = {testResults: [row], success: true, numFailedTests: 0, numFailedTestSuites: 0,
    numPendingTestSuites: 0, numPassedTestSuites: 1, numTotalTestSuites: 1,
    numPassedTests: 1, numTotalTests: 1, numPendingTests: 0, numTodoTests: 0}
  const parse = changes => vitestCases({...report, ...changes}, fileURLToPath(new URL('.', import.meta.url)))
  assert.equal(parse({}).length, 1)
  for (const changes of [{numTotalTests: 2}, {success: false}, {numPendingTests: 1}, {numFailedTests: 1},
    {numTotalTestSuites: 2}, {testResults: [row, row]}, {testResults: [{...row, message: 'unhandled'}]},
    {testResults: [{...row, assertionResults: []}]}]) assert.throws(() => parse(changes))
  assert.throws(() => vitestCases(report), /Invalid or duplicate/)
})

test('Rust requires complete, unfiltered, reconciled results for all five binaries', () => {
  const output = Array.from({length: 5}, (_, i) =>
    'running 2 tests\ntest example' + i + ' ... ok\ntest opted_out' + i + ' ... ignored, reason\n' +
    'test result: ok. 1 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.02s\n').join('')
  assert.equal(rustCases(output).length, 10)
  for (const broken of [output.slice(0, -6), output.slice(output.indexOf('running', 1)),
    output.replace('0 filtered', '1 filtered'), output.replace('1 passed', '9 passed'),
    output.replace('... ok', '... FAILED'), output.replace('running 2', 'running 3'),
    output.replace('ignored, reason', 'ok'), output.replace('example1 ... ok', 'junk')]) {
    assert.throws(() => rustCases(broken))
  }
})

test('stable review inventory ignores ordering but preserves multiplicity', () => {
  assert.equal(inventoryText(compiler), inventoryText([...compiler].reverse()))
  assert.notEqual(inventoryText(compiler), inventoryText([...compiler, compiler[0]]))
})

test('no invocation can silently filter a runner or pass without collected evidence', () => {
  for (const args of [['frontend', '--exclude', amount.file], ['backend', '--ignored'], ['verify']]) {
    const child = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', env: {}})
    assert.equal(child.status, 1)
    assert.match(child.stderr, /Filters are forbidden|Missing execution directory/)
  }
})
