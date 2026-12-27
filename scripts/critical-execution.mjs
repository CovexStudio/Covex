// Grading is independent of test discovery. Removing a test from a runner
// cannot remove its identity from the reviewed baseline.
import { createHash, randomUUID } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = dirname(here)
const frontend = join(root, 'frontend')
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')
const hash = text => createHash('sha256').update(text)
const token = title => hash(title).digest().subarray(0, 16).toString('base64url')
const policy = read(join(here, 'critical-tests.v1.json'))
export const manifest = JSON.parse(policy)
const inventory = read(join(here, 'critical-inventory.v1.tsv'))
const suites = ['frontend', 'backend', 'compiler', 'transitions']
const check = (ok, why) => { if (!ok) throw new Error(why) }
const rows = new Map()
const identity = (file, name) => file + '\t' + token(name)
const count = (map, key) => map.set(key, (map.get(key) || 0) + 1)

check(manifest.version === 1 && manifest.required.length && manifest.skips.length === 7 &&
  manifest.ignores.length === 33 && manifest.ignores.every(i => i.reason) && hash(inventory).digest('hex') === manifest.inventorySha256,
  'QA: unsupported manifest or changed test inventory')
for (const line of inventory.trimEnd().split('\n')) {
  const [file, tokens, extra] = line.split('\t')
  check(file && tokens && !extra && !rows.has(file), 'QA: invalid inventory row ' + file)
  rows.set(file, tokens.split(' '))
}
const names = new Map()
for (const entry of [...manifest.required, ...manifest.skips, ...manifest.ignores]) {
  const file = entry.file || 'backend'
  const id = identity(file, entry.name)
  check(entry.owner && entry.name && rows.get(file)?.includes(token(entry.name)) && !names.has(id),
    'QA: absent or duplicate critical test in manifest ' + entry.name)
  names.set(id, entry)
}
for (const skip of manifest.skips) {
  check(skip.reason && (skip.check === null || manifest.capacity[skip.check]?.includes(skip.file)),
    'QA: missing coverage for ' + skip.name)
}
for (const suite of suites) {
  check(manifest.owners[suite] && (suite === 'backend' || suite === 'frontend' || manifest.capacity[suite]?.length),
    'QA: no ownership or coverage for ' + suite)
}
const rustIgnore = new Set(manifest.ignores.map(i => identity('backend', i.name)))
const frontendSkip = new Set(manifest.skips.map(i => identity(i.file, i.name)))
const rustAbsent = new Set([
  ...(process.platform !== 'linux' ? manifest.platforms.linux : []),
  ...(process.platform === 'win32' ? manifest.platforms.unix : []),
].map(name => identity('backend', name)))

function selected(suite, file) {
  if (suite === 'backend') return file === 'backend'
  if (suite === 'frontend') return file !== 'backend'
  return manifest.capacity[suite].includes(file)
}

function diagnostic(suite, file, name) {
  const item = names.get(identity(file, name))
  return '[' + (item?.owner || manifest.owners[suite]) + '] ' + file + ' > ' + name
}

// Preserve multiplicity for parameterized cases that intentionally share a
// display title. A different passing test cannot replace a missing identity.
export function grade(suite, cases) {
  check(suites.includes(suite), 'Unknown suite')
  const seen = new Map(), expected = new Map()
  const exceptions = suite === 'frontend' ? frontendSkip : suite === 'backend' ? rustIgnore : new Set()
  for (const [file, tokens] of rows) {
    if (!selected(suite, file)) continue
    for (const t of tokens) {
      const id = file + '\t' + t
      if (!rustAbsent.has(id)) count(expected, id)
    }
  }
  let skipped = 0
  for (const {file, name, status} of cases) {
    check(typeof file === 'string' && typeof name === 'string' && name.trim() && selected(suite, file),
      'Unexpected test in ' + suite)
    const id = identity(file, name)
    const label = diagnostic(suite, file, name)
    count(seen, id)
    check(seen.get(id) <= (expected.get(id) ?? 1), 'Duplicate test ' + label)
    const exception = exceptions.has(id)
    check(status === (exception ? 'skipped' : 'passed'), 'Unexpected ' + status + ' ' + label)
    if (exception) skipped++
  }
  const missing = []
  for (const [id, n] of expected) {
    if (seen.get(id) === n) continue
    const [file, t] = id.split('\t')
    const entry = names.get(id)
    missing.push({named: !!entry, label: diagnostic(suite, file, entry?.name ?? ('case ' + t))})
  }
  if (missing.length) {
    missing.sort((a, b) => Number(b.named) - Number(a.named))
    throw new Error('Missing ' + missing.length + ' test(s) in ' + suite + '\n' +
      missing.slice(0, 12).map(m => m.label).join('\n'))
  }
  return {passed: cases.length - skipped, skipped}
}

export function vitestCases(report, base = frontend) {
  const files = new Set(), cases = []
  for (const f of report.testResults) {
    const file = relative(base, f.name).replaceAll('\\', '/')
    check(isAbsolute(f.name) && file && !file.startsWith('../') && !isAbsolute(file) && !files.has(file),
      'Invalid or duplicate Vitest file ' + file)
    files.add(file)
    check(f.status === 'passed' && !f.message && f.assertionResults.length, 'Failed or empty file ' + file)
    for (const a of f.assertionResults) {
      check(a.failureMessages?.length === 0, 'Failure in ' + diagnostic('frontend', file, a.fullName))
      cases.push({file, name: a.fullName, status: a.status})
    }
  }
  const passed = cases.filter(c => c.status === 'passed').length
  check(report.success === true && report.numFailedTests === 0 && report.numTodoTests === 0 &&
    report.numFailedTestSuites === 0 && report.numPendingTestSuites === 0 &&
    report.numTotalTestSuites === report.numPassedTestSuites && report.numTotalTestSuites >= files.size &&
    report.numTotalTests === cases.length && report.numPassedTests === passed &&
    report.numPendingTests === cases.length - passed, 'Failed or inconsistent Vitest summary')
  return cases
}

export function rustCases(output) {
  const cases = []
  let run, complete = 0
  for (const line of output.split(/\r?\n/)) {
    const header = /^running (\d+) tests?$/.exec(line)
    const result = /^test (.+?) \.\.\. (ok|ignored(?:, .*)?|FAILED)$/.exec(line)
    const summary = /^test result: ok\. (\d+) passed; 0 failed; (\d+) ignored; 0 measured; 0 filtered out; finished in [\d.]+s$/.exec(line)
    if (header) {
      check(!run && Number(header[1]) > 0, 'Empty or incomplete Rust binary')
      run = {size: Number(header[1]), passed: 0, skipped: 0}
    } else if (result) {
      check(run && result[2] !== 'FAILED', 'Unexpected Rust result ' + result[1])
      const status = result[2] === 'ok' ? 'passed' : 'skipped'
      run[status]++
      cases.push({file: 'backend', name: result[1], status})
    } else if (summary) {
      check(run && run.passed === Number(summary[1]) && run.skipped === Number(summary[2]) &&
        run.passed + run.skipped === run.size, 'Inconsistent Rust result counts')
      complete++
      run = null
    } else if (/^(test |running |failures:)/.test(line) || (run && line.trim())) {
      throw new Error('Malformed, failed or filtered Rust execution')
    }
  }
  check(!run && complete >= 5, 'Incomplete Rust execution. Expected the binary and four integration targets.')
  return cases
}

// Generate a review proposal only. This command never updates policy, writes
// an acceptance record, or turns a filtered report into a successful stage.
export function inventoryText(cases) {
  const grouped = new Map()
  for (const {file, name} of cases) {
    check(file && !/[\t\r\n]/.test(file) && name?.trim(), 'Invalid test identity')
    if (!grouped.has(file)) grouped.set(file, [])
    grouped.get(file).push(token(name))
  }
  return [...grouped.keys()].sort().map(file => file + '\t' + grouped.get(file).sort().join(' ') + '\n').join('')
}

function execute(suite) {
  const env = {...process.env}
  delete env.COVEX_EXECUTION_DIR
  if (suite === 'backend') {
    // Capture stdout directly. PowerShell's native pipeline may re-encode or
    // merge stderr, including Cargo's build messages, with libtest results.
    const child = spawnSync('cargo', ['test', '--release', '--locked', '--', '--format=pretty', '--color=never'],
      {cwd: join(root, 'backend'), env, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 32 << 20})
    process.stdout.write(child.stdout || '')
    check(!child.error && child.status === 0, 'Cargo failed or was interrupted')
    return rustCases(child.stdout)
  }

  const args = ['node_modules/vitest/vitest.mjs', 'run']
  if (suite === 'frontend') {
    check(!env.COVEX_FIXTURE_REPLAY_URL && !env.COVEX_LIVE_COMPILE && !env.RUN_LIVE_COMPILE,
      'Live compile and replay settings are forbidden outside the isolated capacity suites')
    args.push('--maxWorkers=2')
  } else {
    const target = suite === 'compiler' ? env.COVEX_API : env.COVEX_FIXTURE_REPLAY_URL
    check(target === 'http://127.0.0.1:58491' && env['LAB_' + suite.toUpperCase()] === '1',
      'Run the isolated capacity harness for ' + suite)
    args.push(...manifest.capacity[suite], '--maxWorkers=1', '--no-cache')
    if (suite === 'compiler') args.push('--bail=1', '--sequence.shuffle=false')
  }
  const temp = mkdtempSync(join(tmpdir(), 'covex-execution-'))
  try {
    const report = join(temp, 'vitest.json')
    args.push('--reporter=' + (suite === 'transitions' ? 'verbose' : 'default'),
      '--reporter=json', '--outputFile.json=' + report)
    const child = spawnSync(process.execPath, args, {cwd: frontend, env, stdio: 'inherit'})
    check(!child.error && child.status === 0, 'Vitest failed or was interrupted in ' + suite)
    return vitestCases(JSON.parse(read(report)))
  } finally {
    rmSync(temp, {force: true, recursive: true})
  }
}

function candidate() {
  const git = (...args) => execFileSync('git', args, {cwd: root, encoding: 'utf8'}).trim()
  check(!git('--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'),
    'Execution evidence requires a clean release candidate')
  return git('rev-parse', 'HEAD') + '/' + hash(policy).digest('hex')
}

function run(command) {
  const dir = process.env.COVEX_EXECUTION_DIR
  check(dir === undefined || isAbsolute(dir), 'Execution directory must be absolute')
  if (command === 'start') {
    check(dir, 'Set COVEX_EXECUTION_DIR to a new directory outside the checkout')
    const parent = relative(root, realpathSync(dirname(dir)))
    check(isAbsolute(parent) || parent === '..' || parent.startsWith('..' + sep), 'Place evidence outside the checkout')
    const stamp = {candidate: candidate(), run: randomUUID()}
    mkdirSync(dir, {mode: 0o700})
    writeFileSync(join(dir, 'candidate.json'), JSON.stringify(stamp), {flag: 'wx', mode: 0o600})
    console.log('Recording', stamp.run, stamp.candidate)
    return
  }
  const stamp = dir && JSON.parse(read(join(dir, 'candidate.json')))
  if (dir) check(stamp.run && stamp.candidate === candidate(), 'Stale or mismatched execution directory')
  if (command === 'verify') {
    check(dir, 'Missing execution directory. Need frontend, backend, compiler and transitions.')
    check(!existsSync(join(dir, 'duplicate')), 'Duplicate execution. Start a fresh run.')
    for (const suite of suites) {
      let record
      try {
        record = JSON.parse(read(join(dir, suite + '.json')))
      } catch {
        throw new Error('[' + manifest.owners[suite] + '] Missing or malformed execution evidence for ' + suite)
      }
      check(record.run === stamp.run && record.candidate === stamp.candidate && record.suite === suite,
        'Mismatched execution evidence for ' + suite)
      console.log(suite, grade(suite, record.cases))
    }
    console.log('All four execution inventories verified for', stamp.candidate)
    return
  }
  check(suites.includes(command), 'Use frontend, backend, compiler, transitions, start or verify')
  const file = dir && join(dir, command + '.json')
  // Claim a fresh slot before execution. Each run directory is single use.
  if (file) {
    try {
      writeFileSync(file, '', {flag: 'wx', mode: 0o600})
    } catch (error) {
      if (error.code === 'EEXIST') {
        writeFileSync(join(dir, 'duplicate'), command, {flag: 'wx'})
        throw new Error('Duplicate execution for ' + command + '. Start a fresh run.')
      }
      throw error
    }
  }
  const cases = execute(command)
  const result = grade(command, cases)
  if (file) {
    check(stamp.candidate === candidate(), 'Candidate changed during ' + command)
    writeFileSync(file, JSON.stringify({...stamp, suite: command, cases}))
  }
  console.log('Execution verified:', command, result)
}

if (process.argv[1] && process.argv[1] !== '-' && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === 'inventory') {
      check(process.argv.length === 5, 'Specify Vitest JSON and the full Linux libtest log')
      const proposal = inventoryText([
        ...vitestCases(JSON.parse(read(process.argv[3]))), ...rustCases(read(process.argv[4])),
      ])
      console.error('Inventory proposal only. SHA-256', hash(proposal).digest('hex'))
      process.stdout.write(proposal)
    } else {
      check(process.argv.length === 3, 'Exactly one execution stage required. Filters are forbidden.')
      run(process.argv[2])
    }
  } catch (error) {
    console.error('Critical execution gate:', error.message)
    process.exitCode = 1
  }
}
