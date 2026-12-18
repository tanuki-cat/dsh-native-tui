/**
 * Real-Host probe for generic user questions and approval remember toggles.
 *
 * A staged Host plugin turns one bash tool call into `ctx.userQuestions.ask`.
 * The generic path verifies ordinary question answers, and the remember path
 * drives all four terminal outcomes and asserts the exact labels the Host
 * received through the question waterfall:
 *
 *   unchecked-allow -> Allow for this session
 *   checked-allow   -> Always allow
 *   checked-reject  -> Always deny
 *   toggle-cancel   -> ASK_ABORTED without an answer
 *
 * Run: node scripts/fake-tty-question.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const root = mkdtempSync(join(tmpdir(), 'native-question-probe-'))
const home = join(root, 'home')
const profile = join(home, 'profiles', 'tui')
const workspace = join(root, 'workspace')
const server = createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'mock-model', name: 'mock-model', context_length: 128000, max_tokens: 4096 }] }))
    return
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = ''
    req.on('data', chunk => { raw += String(chunk) })
    req.on('end', () => {
      let body = {}
      try { body = JSON.parse(raw) } catch {}
      const messages = Array.isArray(body.messages) ? body.messages : []
      const isTitle = JSON.stringify(body).includes('Create a concise title')
      const toolMessage = [...messages].reverse().find(message => message.role === 'tool')
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const send = value => res.write('data: ' + JSON.stringify(value) + '\n\n')
      const base = () => ({ id: 'chatcmpl-question-probe', object: 'chat.completion.chunk', model: 'mock-model' })
      send({ ...base(), choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
      if (isTitle) {
        send({ ...base(), choices: [{ index: 0, delta: { content: 'Question probe' }, finish_reason: null }] })
      } else if (toolMessage === undefined) {
        send({ ...base(), choices: [{ index: 0, delta: { tool_calls: [{
          index: 0, id: 'call-question-probe', type: 'function',
          function: { name: 'bash', arguments: JSON.stringify({ description: 'Question probe', command: 'echo question-probe-ok' }) },
        }] }, finish_reason: null }] })
        send({ ...base(), choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else {
        const content = typeof toolMessage.content === 'string' ? toolMessage.content : JSON.stringify(toolMessage.content)
        send({ ...base(), choices: [{ index: 0, delta: { content: 'FINAL ' + content }, finish_reason: null }] })
      }
      send({ ...base(), choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      res.end('data: [DONE]\n\n')
    })
    return
  }
  res.writeHead(404)
  res.end('not found')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
for (const dir of [join(profile, 'node_modules'), workspace, join(home, 'agents'), join(home, 'bundled')]) mkdirSync(dir, { recursive: true })
writeFileSync(join(profile, 'cordis.yml'), '[]\n')
writeFileSync(join(profile, 'package.json'), JSON.stringify({
  name: 'question-probe-profile', private: true,
  dependencies: { 'dsh-native-tui': 'link:' + repo, 'question-probe': 'file:./node_modules/question-probe' },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
}))
symlinkSync(repo, join(profile, 'node_modules', 'dsh-native-tui'), 'dir')
cpSync(join(repo, 'scripts', 'question-probe'), join(profile, 'node_modules', 'question-probe'), { recursive: true })
writeFileSync(join(profile, 'cordis.patch.yml'), [
  '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-completions',
  '        baseURL: http://127.0.0.1:' + port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
  '        models:', '          - id: mock-model', '            contextWindow: 128000', '            maxTokens: 4096',
  '- insert:', '    - id: question-probe', '      name: question-probe',
  '- id: native-tui', '  config:', '    agentPreset: standard', '    fullscreen: false', '    theme: plain',
  '- id: agent-default-model', '  config:', '    provider: mock', '    model: mock-model', '',
].join('\n'))
const clean = text => stripTerminalSequences(text)
const baseEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|TOKEN|SECRET|CREDENTIAL/.test(key))),
  DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), DSH_BUNDLED_SKILL_DIR: join(home, 'bundled'),
  MOCK_API_KEY: 'dummy', DSH_PERMISSION_MODE: 'danger-full-access', TERM: 'xterm-256color', COLORTERM: 'truecolor',
  FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '42', ...(process.env.DSH_CLI_ENTRY ? { DSH_CLI_ENTRY: process.env.DSH_CLI_ENTRY } : {}) }

async function runCase(label, { kind, keys, expected, afterOverlay }) {
  const log = join(root, label + '.jsonl')
  const child = spawn(process.execPath, [join(repo, 'scripts', 'fake-tty-entry.mjs'), '--profile', 'tui'], {
    cwd: workspace, env: { ...baseEnv, QUESTION_PROBE_KIND: kind, QUESTION_PROBE_LOG: log, QUESTION_PROBE_TIMEOUT_MS: '1200' }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  const waitUntil = async (predicate, stage, timeout = 20000) => {
    const until = Date.now() + timeout
    while (!predicate()) {
      assert.ok(child.exitCode === null && child.signalCode === null && Date.now() < until, label + ': waiting for ' + stage + '\n' + err.slice(-1500) + '\n' + clean(out).slice(-2000))
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  const entries = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  let sawOverlay = false
  try {
    await waitUntil(() => clean(out).includes('● Ready'), 'ready')
    child.stdin.write('run the question probe\r')
    await waitUntil(() => clean(out).includes(kind === 'remember' ? 'Remember my choice for this app' : 'Pick one'), 'question overlay')
    sawOverlay = true
    if (afterOverlay !== undefined) await afterOverlay()
    for (const key of keys) {
      child.stdin.write(key)
      await new Promise(resolve => setTimeout(resolve, key === 'r' ? 180 : 220))
    }
    await waitUntil(() => entries().length > 0, 'Host question outcome')
    await new Promise(resolve => setTimeout(resolve, 250))
    child.stdin.write('\x04')
    const [code, signal] = await once(child, 'exit')
    assert.equal(signal, null, label + ': exit signal')
    assert.equal(code, 0, label + ': exit code')
    const entry = entries().at(-1)
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual(key.split('.').reduce((current, part) => current?.[part], entry), value, label + ': ' + key)
    }
    console.log('PASS ' + label + ' overlay=' + String(sawOverlay) + ' outcome=' + JSON.stringify(entry))
  } catch (error) {
    console.log('FAIL ' + label + ' overlay=' + String(sawOverlay))
    console.log('--- ' + label + ' stdout tail ---')
    console.log(clean(out).slice(-4000))
    console.log('--- ' + label + ' stderr tail ---')
    console.log(err.slice(-2000))
    throw error
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit').catch(() => {}) }
  }
}

let failed = 0
try {
  await runCase('generic', { kind: 'generic', keys: ['\r'], expected: { 'type': 'answer', 'answer.answers.0.selected.0': 'A' } })
  await runCase('unchecked-allow', { kind: 'remember', keys: ['\x1b[B', '\r'], expected: { 'type': 'answer', 'answer.answers.0.selected.0': 'Allow for this session' } })
  await runCase('checked-allow', { kind: 'remember', keys: ['r', '\x1b[B', '\r'], expected: { 'type': 'answer', 'answer.answers.0.selected.0': 'Always allow' } })
  await runCase('checked-reject', { kind: 'remember', keys: ['r', '\r'], expected: { 'type': 'answer', 'answer.answers.0.selected.0': 'Always deny' } })
  await runCase('toggle-cancel', { kind: 'remember', keys: ['r', '\x1b'], expected: { 'type': 'error', 'error.code': 'ASK_ABORTED' } })
  await runCase('timeout-held', {
    kind: 'timeout', keys: ['\r'], expected: { 'type': 'answer', 'answer.answers.0.selected.0': 'A' },
    afterOverlay: async () => { await new Promise(resolve => setTimeout(resolve, 1700)) },
  })
  console.log('OK question, timeout hold and remember approval verified')
} catch (error) {
  failed = 1
  console.error(error instanceof Error ? error.message : String(error))
} finally {
  await new Promise(resolve => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
process.exit(failed)
