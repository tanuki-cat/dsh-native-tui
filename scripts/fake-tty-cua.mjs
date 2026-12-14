/** Real-Host built-in CUA probe: provider active, /cua status, and cua_run_code offered to standard agents. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

mkdirSync('.tmp', { recursive: true })
const temporaryRoot = realpathSync('.tmp')
const home = mkdtempSync(join(temporaryRoot, 'cua-probe-'))
const profile = join(home, 'profiles/tui')
const modelRequests = []
const server = createServer((req, res) => {
  let raw = ''
  req.on('data', chunk => { raw += String(chunk) })
  req.on('end', () => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'mock-model', context_length: 128000, max_tokens: 4096 }] }))
      return
    }
    if (req.url !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404).end(); return }
    const body = JSON.parse(raw)
    const title = raw.includes('Create a concise title')
    if (!title) modelRequests.push(body)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const chunk = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
      id: 'cua-probe', object: 'chat.completion.chunk', created: 1, model: 'mock-model',
      choices: [{ index: 0, delta, finish_reason }],
    }) + '\n\n')
    chunk({ role: 'assistant' }, null)
    chunk({ content: title ? 'CUA probe' : 'CUA PROBE READY' }, null)
    chunk({}, 'stop')
    res.end('data: [DONE]\n\n')
  })
})
let child
let closed
let out = ''
let err = ''
let timedOut = false
try {
  server.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  const address = server.address()
  assert(address !== null && typeof address === 'object')
  const origin = 'http://127.0.0.1:' + address.port
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  writeFileSync(join(profile, 'cordis.yml'), '# dsh profile root\n[]\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-tui', private: true,
    dependencies: { 'dsh-native-tui': 'link:' + process.cwd() },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
  }, null, 2) + '\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      mock:',
    '        api: openai-completions',
    '        baseURL: ' + origin + '/v1',
    '        apiKeyEnv: MOCK_API_KEY',
    '        models:',
    '          - { id: mock-model, contextWindow: 128000, maxTokens: 4096 }',
    '- id: agent-default-model',
    '  config: { provider: mock, model: mock-model }',
    '- id: native-tui',
    '  config: { agentPreset: standard, theme: plain }',
    '',
  ].join('\n'))
  symlinkSync(process.cwd(), join(profile, 'node_modules/dsh-native-tui'), 'dir')
  child = spawn(process.execPath, ['scripts/fake-tty-entry.mjs', '--profile', 'tui'], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: home, MOCK_API_KEY: 'dummy', DSH_NATIVE_TUI_NO_LAUNCHER: '1',
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FAKE_TTY_COLUMNS: '140', FAKE_TTY_ROWS: '40' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  closed = new Promise(resolve => { child.on('close', (code, signal) => resolve({ code, signal })) })
  child.stderr.on('data', chunk => { err += String(chunk) })
  child.stdin.on('error', error => { err += String(error) })
  child.stdout.on('data', chunk => { out += String(chunk) })
  const deadline = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 60000)
  const step = async (pattern, keys) => {
    const offset = keys === undefined ? 0 : out.length
    if (keys !== undefined) child.stdin.write(keys)
    const until = Date.now() + 20000
    for (;;) {
      const match = pattern.exec(stripTerminalSequences(out.slice(offset)))
      if (match) return match
      assert(child.exitCode === null && Date.now() < until, 'Waiting for ' + pattern)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await step(/● Ready/u)
  await step(/CUA PROBE READY/u, 'Inspect CUA availability\r')
  const waiting = Date.now() + 5000
  while (modelRequests.length === 0) {
    assert(Date.now() < waiting, 'mock model received the request')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const tools = (modelRequests[0].tools ?? []).map(tool => tool.name ?? tool.function?.name)
  assert(tools.includes('cua_run_code'), 'standard agent receives cua_run_code, got: ' + tools.join(', '))
  await new Promise(resolve => setTimeout(resolve, 300))
  await step(/Computer Use[\s\S]*(?:macOS · Accessibility (?:allowed|not allowed) · Screen Recording (?:allowed|not allowed)|System permissions unavailable:)[\s\S]*Saved applications:/u, '/cua status\r')
  await step(/Usage: \/cua permission <accessibility\|screen-recording>/u, '/cua permission camera\r')
  child.stdin.write('\x04')
  const exit = await closed
  clearTimeout(deadline)
  assert.equal(timedOut, false, 'probe did not time out')
  assert.deepEqual(exit, { code: 0, signal: null })
  console.log('PASS built-in CUA provider active, cua_run_code registered for standard, /cua status and usage · ' + home)
}
catch (error) {
  console.error('FAIL CUA probe', error)
  console.error(stripTerminalSequences(out).slice(-8000))
  console.error(err.slice(-4000))
  process.exitCode = 1
}
finally {
  if (child?.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM')
    await closed
  }
  server.closeAllConnections()
  if (server.listening) await new Promise(resolve => server.close(resolve))
  if (dirname(home) !== temporaryRoot || !basename(home).startsWith('cua-probe-') || realpathSync(home) !== home) {
    throw new Error('Refusing to remove an unexpected probe directory: ' + home)
  }
  rmSync(home, { recursive: true, force: true })
}
