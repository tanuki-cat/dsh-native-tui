/**
 * Real Host: the native `todo_write` card renders the checklist from the model's list.
 *
 * Setup:
 *   pnpm build
 *
 * Run:
 *   node scripts/fake-tty-todo-list.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const strip = text => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replaceAll('\u00a0', ' ')
// More than the old 10-row card fold and 3-row strip cap: every task, including
// completed work in its written position, must reach the real terminal frames.
const todos = Array.from({ length: 12 }, (_, index) => ({
  content: index === 3 ? 'Run targeted cargo tests' : index === 11 ? 'Verify the checklist' : 'Step ' + String(index + 1) + ' of the checklist',
  status: index < 3 ? 'completed' : index === 3 ? 'in_progress' : 'pending',
}))
const calls = [
  { name: 'todo_write', args: { todos } },
  // A queued-only list must keep the strip: it is the plan, not just the task
  // the model happened to mark in progress.
  { name: 'todo_write', args: { todos: [{ content: 'Queued task', status: 'pending' }] } },
  { name: 'todo_write', args: { todos: [] } },
  // A write that is still `in_progress` when the turn settles: the strip must
  // leave with the receipt instead of claiming work that has stopped.
  { name: 'todo_write', args: { todos: [{ content: 'Verify the checklist', status: 'in_progress' }] } },
  // A fully completed list stays visible for one beat, then leaves without
  // waiting for the turn to settle.
  { name: 'todo_write', args: { todos: [{ content: 'Verify the checklist', status: 'completed' }] } },
]

async function run(fullscreen, width, theme) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-native-tui-todo-'))
  const profile = join(root, 'profiles/tui'), workspace = join(root, 'workspace'), log = join(root, 'frames.jsonl')
  const label = [(fullscreen ? 'fullscreen' : 'main-screen'), width, theme].join('-')
  let served = []
  const respond = (res, call, index) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, payload = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
    send('response.created', { response: { id: 'todo', object: 'response', status: 'in_progress', output: [] } })
    if (call) {
      const item = { id: 'item-' + index, type: 'function_call', call_id: 'call-' + index, name: call.name, arguments: JSON.stringify(call.args) }
      send('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } })
      send('response.function_call_arguments.delta', { output_index: 0, delta: item.arguments })
      send('response.output_item.done', { output_index: 0, item })
    } else {
      const item = { id: 'answer', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'TODO LIST DONE', annotations: [] }] }
      send('response.output_item.added', { output_index: 0, item: { ...item, status: 'in_progress', content: [] } })
      send('response.output_text.delta', { output_index: 0, delta: 'TODO LIST DONE' })
      send('response.output_item.done', { output_index: 0, item })
    }
    send('response.completed', { response: { id: 'todo', status: 'completed', output: [],
      usage: { input_tokens: 1200, output_tokens: 40, total_tokens: 1240 } } })
    res.end('data: [DONE]\n\n')
  }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
     if (req.url !== '/v1/responses') { res.writeHead(404); res.end(); return }
     if (raw.includes('Create a concise title')) { respond(res); return }
     served = (JSON.parse(raw).input ?? []).filter(item => item.type === 'function_call_output')
      // One short pause after the early writes leaves a paint between the strip
      // states the assertions read.
      if (served.length === calls.length) setTimeout(() => respond(res), 2_500)
      else if (served.length >= 1 && served.length <= 3) setTimeout(() => respond(res, calls[served.length], served.length), 200)
      else respond(res, calls[served.length], served.length)
    })
  })
  let child, closed, out = '', err = ''
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    for (const dir of [join(profile, 'node_modules'), workspace, join(root, 'agents'), join(root, 'bundled')]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"private":true}')
    writeFileSync(join(profile, 'cordis.yml'), '[]\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'todo-profile', private: true,
      dependencies: { 'dsh-native-tui': 'link:' + repo }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } } }))
    symlinkSync(repo, join(profile, 'node_modules/dsh-native-tui'), 'dir')
    writeFileSync(join(profile, 'cordis.patch.yml'), [
      '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-responses',
      '        baseURL: http://127.0.0.1:' + server.address().port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
      '        models:', '          - id: todo-model', '            contextWindow: 128000', '            maxTokens: 4096',
      '- id: native-tui', '  config:', '    agentPreset: standard', '    fullscreen: ' + fullscreen, '    theme: ' + theme,
      '- id: agent-default-model', '  config:', '    provider: mock', '    model: todo-model', '',
    ].join('\n'))
    const env = { ...process.env, DSH_HOME: root, DSH_AGENTS_HOME: join(root, 'agents'), DSH_BUNDLED_SKILL_DIR: join(root, 'bundled'),
      MOCK_API_KEY: 'dummy', TERM: 'xterm-256color', FAKE_TTY_COLUMNS: String(width), FAKE_TTY_GEOMETRY_LOG: log, FAKE_TTY_FRAME_SNAPSHOT: '1' }
    delete env.DSH_PERMISSION_MODE; delete env.DSH_TOOLS_MODE
    child = spawn(process.execPath, ['--import', join(repo, 'scripts/fake-tty-chrome-trace.mjs'), join(repo, 'scripts/fake-tty-entry.mjs'), '--profile', 'tui'],
      { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] })
    closed = once(child, 'close')
    child.stdout.on('data', chunk => { out += chunk }); child.stderr.on('data', chunk => { err += chunk })
    const frames = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    const waitFor = async (predicate, stage) => {
      const until = Date.now() + 20_000
      while (!predicate()) {
        if (Date.now() > until || child.exitCode !== null || child.signalCode !== null) throw new Error(label + ': ' + stage + ' failed')
        await new Promise(resolve => setTimeout(resolve, 40))
      }
    }
    await waitFor(() => strip(out).includes('● Ready'), 'startup')
    child.stdin.write('track the checklist\r')
    await waitFor(() => frames().some(frame => frame.status.includes('Ready') && frame.lines.some(line => line.includes('TODO LIST DONE'))), 'answer')
    const records = frames(), rows = records.flatMap(frame => frame.rawLines), plain = rows.map(strip)
    const accent = text => '\x1b[' + (theme === 'light' ? '38;5;25' : '38;5;117') + 'm' + text + '\x1b[39m'
    const progress = text => '\x1b[2m' + text + '\x1b[22m'
    assert.ok(rows.some(row => row.includes(accent('Todo write') + ' ' + progress('3/12 steps'))), 'heading must carry the progress and action accent')
    assert.ok(rows.some(row => row.includes('\x1b[32m√ \x1b[39m') && strip(row).includes('√ Step 1 of the checklist')), 'completed rows must use the success marker')
    assert.ok(rows.some(row => row.includes('\x1b[33m● \x1b[39m\x1b[1m\x1b[33mRun targeted cargo tests\x1b[39m\x1b[22m')), 'the active task must be bold and warning-coloured')
    assert.ok(plain.some(row => row.includes('○ Verify the checklist')), 'pending rows must keep the checklist position')
    // Every task of the long list is rendered by default: no fold row, no details footer.
    // pi-tui pads shorter rows with no-break spaces; trimEnd removes them after stripping ANSI.
    const cardPattern = todos.map((todo, index) => ((index === 0 ? '  └ ' : '    ') + (todo.status === 'completed' ? '√ ' : todo.status === 'in_progress' ? '● ' : '○ ') + todo.content).trimEnd())
    const fullCard = records.find(frame => {
      const lines = frame.rawLines.map(strip).map(line => line.trimEnd())
      const start = lines.indexOf('• Todo write 3/12 steps')
      return start >= 0 && JSON.stringify(lines.slice(start + 1, start + 13)) === JSON.stringify(cardPattern)
    })
    assert.ok(fullCard !== undefined, 'the transcript card must render all 12 tasks without manual expansion')
    const cardLines = fullCard.rawLines.map(strip).map(line => line.trimEnd())
    assert.ok(!plain.some(row => row.includes('more step')), 'the todo card must not fold rows into a count')
    const cardIndex = cardLines.indexOf('• Todo write 3/12 steps')
    assert.ok(!cardLines.slice(cardIndex, cardIndex + 13).some(line => line.includes('Show details') || line.includes('ctrl+o')), 'a successful checklist must not ask for manual expansion')
    assert.ok(plain.some(row => row.includes('• Todo write 0 steps · cleared')), 'clearing the list must stay explicit')
    // The fixed strip above the prompt shows only while a task is in progress, in full written order.
    const pinned = records.find(frame => frame.rawLines.map(strip).some(line => line.trimEnd() === '• Todo 3/12 steps'))
    assert.ok(pinned !== undefined, 'the fixed strip must show progress while a task is in progress')
    const pinnedRows = pinned.rawLines.map(strip).map(line => line.trimEnd())
    const stripIndex = pinnedRows.indexOf('• Todo 3/12 steps')
    const prompt = pinnedRows.findIndex(line => line.includes('› Ask DeepSeek Harness'))
    const active = pinnedRows.indexOf('  ● Run targeted cargo tests')
    assert.ok(stripIndex >= 0 && active > stripIndex && prompt > active, 'the strip must sit above the input with the active task')
    const stripPattern = todos.map(todo => '  ' + (todo.status === 'completed' ? '√ ' : todo.status === 'in_progress' ? '● ' : '○ ') + todo.content)
    // The full checklist rows above already prove every task text fits at this width.
    assert.equal(JSON.stringify(pinnedRows.slice(stripIndex + 1, stripIndex + 13)), JSON.stringify(stripPattern), 'the fixed strip must render every task in written order')
    assert.ok(!pinnedRows.slice(stripIndex, stripIndex + 13).some(line => line.includes('more step') || line.includes('Show details')), 'the fixed strip must not fold rows or ask for manual expansion')
    const finalRows = records.at(-1).rawLines.map(strip).map(line => line.trimEnd())
    assert.ok(!finalRows.includes('• Todo 3/12 steps'), 'the strip must hide once no task is in progress')
    // A list with nothing started still describes the running turn.
    const queued = records.find(frame => {
      const lines = frame.rawLines.map(strip).map(line => line.trimEnd())
      return lines.includes('• Todo 0/1 steps') && lines.includes('  ○ Queued task')
    })
    assert.ok(queued !== undefined, 'queued work must stay visible while the turn runs; todo rows: '
      + JSON.stringify(plain.filter(line => line.includes('Todo')).slice(-20)))
    assert.ok(!finalRows.includes('• Todo 0/1 steps'), 'the queued strip must leave with the settled turn')
    assert.ok(finalRows.some(line => line.includes('• Todo write 0 steps · cleared')), 'the cleared transcript card must stay visible')
    const liveStrip = records.find(frame => {
      const lines = frame.rawLines.map(strip).map(line => line.trimEnd())
      return lines.includes('• Todo 1/1 steps') && !lines.some(line => line.startsWith('Worked for'))
    })
    assert.ok(liveStrip !== undefined, 'the completed strip must show its final count before hiding; todo rows: '
      + JSON.stringify(plain.filter(line => line.includes('Todo')).slice(-20)))
    const liveIndex = records.indexOf(liveStrip)
    const afterLinger = records.slice(liveIndex + 1).find(frame => {
      const lines = frame.rawLines.map(strip).map(line => line.trimEnd())
      return !lines.includes('• Todo 1/1 steps') && !lines.some(line => line.startsWith('Worked for'))
    })
    assert.ok(afterLinger !== undefined, 'the completed strip must hide after the linger while the turn still runs')
    assert.ok(finalRows.some(line => line.startsWith('Worked for')), 'the turn must have settled into a receipt')
    assert.ok(!finalRows.includes('• Todo 1/1 steps'), 'the strip must leave with the settled turn')
    assert.ok(finalRows.some(line => line.includes('• Todo write 1/1 steps')), 'the settled transcript card must remain')
    assert.ok(!plain.some(row => row.includes('Updated todo list:')), 'the Host result must not repeat the checklist counts')
    assert.ok(!plain.some(row => row.includes('Approval required')), 'todo_write must not need approval')
    assert.ok(!plain.some(row => row.includes('└ error')), 'todo_write must succeed')
    assert.ok(!records.some(frame => frame.overflow), 'frames must fit the terminal width')
    assert.equal(served.length, calls.length)
    assert.ok(JSON.stringify(served).includes('Updated todo list:'), 'the Host must return the executed list')
    child.stdin.write('\x04')
    const [code, signal] = await closed
    assert.equal(code, 0); assert.equal(signal, null)
    console.log(label, 'PASS: complete checklist and strip in written order, completed count lingers then hides, receipt clears the strip, markers, cleared list, no duplicated result, bounded frames')
  } catch (error) {
    console.error(label, 'stdout', strip(out).slice(-5000), 'stderr', err.slice(-2000))
    throw error
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM')
      const force = setTimeout(() => child.kill('SIGKILL'), 5000)
      try { await closed } finally { clearTimeout(force) }
    }
    server.closeAllConnections()
    if (server.listening) await new Promise(resolve => server.close(resolve))
    rmSync(root, { recursive: true, force: true })
  }
}

for (const fullscreen of [false, true]) {
  for (const [width, theme] of [[100, 'dark'], [60, 'light']]) await run(fullscreen, width, theme)
}
console.log('RESULT PASS 4 configurations')
