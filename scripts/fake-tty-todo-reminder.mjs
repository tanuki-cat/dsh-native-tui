#!/usr/bin/env node
/**
 * Real Host: an unchanged checklist is reconciled by the preset's todo reminder,
 * and the injected context renders as one compact transcript row.
 *
 * Setup:
 *   pnpm build
 *
 * Run:
 *   node scripts/fake-tty-todo-reminder.mjs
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
const strip = text => text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
const todos = [
  { content: 'Inspect runtime and config wiring', status: 'in_progress' },
  { content: 'Ship the fix', status: 'pending' },
]
/** Text the Host injects before a step once the list stayed unchanged. */
const reminderText = 'An open task list has remained unchanged'
/** Configured steps between reminders, read from the preset this probe boots. */
const intervalFrom = preset => {
  const interval = Number(/intervalSteps:\s*(\d+)/u.exec(readFileSync(join(repo, 'presets/' + preset + '.patch.yml'), 'utf8'))?.[1])
  if (!Number.isSafeInteger(interval) || interval < 1) throw new Error('preset ' + preset + ' has no valid Todo reminder interval')
  return interval
}

async function run(preset) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-native-tui-reminder-'))
  const profile = join(root, 'profiles/tui'), workspace = join(root, 'workspace'), log = join(root, 'frames.jsonl')
  const interval = intervalFrom(preset)
  const label = 'todo-reminder ' + preset
  let steps = 0, answered = false
  const respond = (res, call) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, payload = {}) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n')
    send('response.created', { response: { id: 'reminder', object: 'response', status: 'in_progress', output: [] } })
    if (call === undefined) {
      const message = { id: 'answer', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'REMINDER SEEN', annotations: [] }] }
      send('response.output_item.added', { output_index: 0, item: { ...message, status: 'in_progress', content: [] } })
      send('response.output_text.delta', { output_index: 0, delta: 'REMINDER SEEN' })
      send('response.output_item.done', { output_index: 0, item: message })
    } else {
      const item = { id: 'item-' + steps, type: 'function_call', call_id: 'call-' + steps, name: call.name, arguments: JSON.stringify(call.args) }
      send('response.output_item.added', { output_index: 0, item: { ...item, arguments: '' } })
      send('response.function_call_arguments.delta', { output_index: 0, delta: item.arguments })
      send('response.output_item.done', { output_index: 0, item })
    }
    send('response.completed', { response: { id: 'reminder', status: 'completed', output: [],
      usage: { input_tokens: 1200, output_tokens: 40, total_tokens: 1240 } } })
    res.end('data: [DONE]\n\n')
  }
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', chunk => { raw += chunk })
    req.on('end', () => {
      if (req.url !== '/v1/responses') { res.writeHead(404); res.end(); return }
      if (raw.includes('Create a concise title')) { respond(res); return }
      // Every request carries the whole history: the reminder shows up in the
      // step after the Host injected it, so answer the moment it is visible.
      if (raw.includes(reminderText)) { answered = true; respond(res); return }
      steps += 1
      const call = preset === 'ptc'
        ? { name: 'run_code', args: { description: 'Todo reminder probe', code: steps === 1
            ? 'await tools.todo_write({ todos: ' + JSON.stringify(todos) + ' })'
            : '1 + 1' } }
        : steps === 1
          ? { name: 'todo_write', args: { todos } }
          : { name: 'read', args: { file_path: 'package.json' } }
      // The checklist never changes, so only the reminder can end this turn.
      if (steps > interval + 8) { respond(res); return }
      setTimeout(() => respond(res, call), 30)
    })
  })
  let child, closed, out = '', err = ''
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    for (const dir of [join(profile, 'node_modules'), workspace, join(root, 'agents'), join(root, 'bundled')]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(workspace, 'package.json'), '{"private":true}')
    writeFileSync(join(profile, 'cordis.yml'), '[]\n')
    writeFileSync(join(profile, 'package.json'), JSON.stringify({ name: 'reminder-profile', private: true,
      dependencies: { 'dsh-native-tui': 'link:' + repo }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } } }))
    symlinkSync(repo, join(profile, 'node_modules/dsh-native-tui'), 'dir')
    writeFileSync(join(profile, 'cordis.patch.yml'), [
      '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-responses',
      '        baseURL: http://127.0.0.1:' + server.address().port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
      '        models:', '          - id: reminder-model', '            contextWindow: 128000', '            maxTokens: 4096',
      '- id: native-tui', '  config:', '    agentPreset: ' + preset, '    fullscreen: false', '    theme: dark',
      '- id: agent-default-model', '  config:', '    provider: mock', '    model: reminder-model', '',
    ].join('\n'))
    const env = { ...process.env, DSH_HOME: root, DSH_AGENTS_HOME: join(root, 'agents'), DSH_BUNDLED_SKILL_DIR: join(root, 'bundled'),
      MOCK_API_KEY: 'dummy', TERM: 'xterm-256color', FAKE_TTY_COLUMNS: '100', FAKE_TTY_GEOMETRY_LOG: log, FAKE_TTY_FRAME_SNAPSHOT: '1' }
    delete env.DSH_PERMISSION_MODE; delete env.DSH_TOOLS_MODE
    // PTC runs its program in a child Node process. Full access keeps this
    // local probe independent of the machine's sandbox-exec availability.
    if (preset === 'ptc') env.DSH_PERMISSION_MODE = 'danger-full-access'
    child = spawn(process.execPath, ['--import', join(repo, 'scripts/fake-tty-chrome-trace.mjs'), join(repo, 'scripts/fake-tty-entry.mjs'), '--profile', 'tui'],
      { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] })
    closed = once(child, 'close')
    child.stdout.on('data', chunk => { out += chunk }); child.stderr.on('data', chunk => { err += chunk })
    const frames = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    const waitFor = async (predicate, stage) => {
      const until = Date.now() + 90_000
      while (!predicate()) {
        if (Date.now() > until || child.exitCode !== null || child.signalCode !== null) throw new Error(label + ': ' + stage + ' failed')
        await new Promise(resolve => setTimeout(resolve, 50))
      }
    }
    await waitFor(() => strip(out).includes('● Ready'), 'startup')
    child.stdin.write('track the checklist\r')
    await waitFor(() => answered && strip(out).includes('REMINDER SEEN')
      && frames().some(frame => frame.lines.some(line => line.includes('◇ context · todo-reminder'))), 'reminder')
    const rows = frames().flatMap(frame => frame.rawLines.map(strip).map(line => line.trimEnd()))
    assert.ok(rows.some(row => row === '• Todo 0/2 steps'), 'the strip must show the written checklist')
    const remindersPerFrame = frames().map(frame => frame.lines.filter(line => line.includes('◇ context · todo-reminder')).length)
    assert.ok(remindersPerFrame.includes(1), 'the reminder must render as one context row')
    assert.ok(remindersPerFrame.every(count => count <= 1), 'the reminder must not be duplicated: ' + JSON.stringify(remindersPerFrame))
    assert.ok(rows.some(row => row.includes('◇ context · todo-reminder')), 'the reminder must render as one compact context row; rows: '
      + JSON.stringify(rows.filter(row => row.includes('context')).slice(-10)))
    assert.ok(rows.some(row => row.includes('An open task list has remained unchanged')) === false,
      'the reminder body must stay collapsed by default')
    assert.ok(!rows.some(row => row.includes('todo-reminder · todo-reminder')), 'the source name must not repeat')
    // One write plus the unchanged steps that reach the configured interval.
    assert.equal(steps, interval + 1, 'the reminder must arrive once the configured interval of unchanged steps passed')
    child.stdin.write('\u0004')
    const [code, signal] = await closed
    assert.equal(code, 0); assert.equal(signal, null)
  console.log(label + ' PASS: unchanged checklist triggers the preset reminder after ' + String(interval)
      + ' steps, rendered as one collapsed context row')
  } catch (error) {
    console.error(label, 'stdout', strip(out).slice(-4000), 'stderr', err.slice(-2000))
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

for (const preset of ['standard', 'ptc']) await run(preset)
console.log('RESULT PASS standard + ptc')
