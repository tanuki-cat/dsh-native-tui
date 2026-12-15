/**
 * Real-Host preset probe: an unrecorded Session remains switchable after an
 * existing turn, records the new preset before its next turn, and then locks
 * once a turn has started under the recorded preset.
 *
 * The probe first creates a normal Session through the terminal, strips the
 * header's `agentPreset` to model an imported/legacy Session with no recorded
 * preset, then resumes it with the rc.2 Host. `--resume` exercises the real
 * `agent-preset-registry` locking and selection paths.
 *
 * Run: node scripts/fake-tty-preset-locked.mjs
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { constants, zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const root = mkdtempSync(join(tmpdir(), 'native-preset-probe-'))
const home = join(root, 'home')
const profile = join(home, 'profiles', 'tui')
const workspace = join(root, 'workspace')
let turnCount = 0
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
      const text = JSON.stringify(messages)
      const isTitle = text.includes('Create a concise title')
      if (!isTitle) turnCount += 1
      const marker = turnCount <= 1 ? 'FIRST DONE' : 'SECOND DONE'
      const content = isTitle ? 'Preset probe' : marker
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const send = delta => res.write('data: ' + JSON.stringify({ id: 'chatcmpl-preset-probe', object: 'chat.completion.chunk', model: 'mock-model',
        choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
      send({ role: 'assistant' }); send({ content })
      res.write('data: ' + JSON.stringify({ id: 'chatcmpl-preset-probe', object: 'chat.completion.chunk', model: 'mock-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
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
  name: 'preset-probe-profile', private: true,
  dependencies: { 'dsh-native-tui': 'link:' + repo },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
}))
symlinkSync(repo, join(profile, 'node_modules', 'dsh-native-tui'), 'dir')
writeFileSync(join(profile, 'cordis.patch.yml'), [
  '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-completions',
  '        baseURL: http://127.0.0.1:' + port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
  '        models:', '          - id: mock-model', '            contextWindow: 128000', '            maxTokens: 4096',
  '- id: native-tui', '  config:', '    agentPreset: standard', '    fullscreen: false', '    theme: plain',
  '- id: agent-default-model', '  config:', '    provider: mock', '    model: mock-model', '',
].join('\n'))
const clean = text => stripTerminalSequences(text)
const baseEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|TOKEN|SECRET|CREDENTIAL/.test(key))),
  DSH_HOME: home, DSH_AGENTS_HOME: join(home, 'agents'), DSH_BUNDLED_SKILL_DIR: join(home, 'bundled'),
  MOCK_API_KEY: 'dummy', DSH_PERMISSION_MODE: 'danger-full-access', TERM: 'xterm-256color', COLORTERM: 'truecolor',
  FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '42', ...(process.env.DSH_CLI_ENTRY ? { DSH_CLI_ENTRY: process.env.DSH_CLI_ENTRY } : {}) }

const ZSTD_MAGIC = 0xFD2FB528
function readSession(file) {
  const raw = readFileSync(file)
  const starts = []
  for (let offset = 0; offset + 4 <= raw.length; offset += 1) {
    if (raw.readUInt32LE(offset) === ZSTD_MAGIC) starts.push(offset)
  }
  let text = ''
  for (let index = 0; index < starts.length; index += 1) {
    const end = index + 1 < starts.length ? starts[index + 1] : raw.length
    text += zstdDecompressSync(raw.subarray(starts[index], end)).toString('utf8')
  }
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
}
function writeSession(file, records) {
  const frames = records.map(record => zstdCompressSync(
    Buffer.from(JSON.stringify(record) + '\n', 'utf8'),
    { params: { [constants.ZSTD_c_checksumFlag]: 1 } },
  ))
  writeFileSync(file, Buffer.concat(frames))
}
function findSession(id) {
  const directory = join(home, 'sessions')
  const path = readdirSync(directory, { recursive: true }).find(entry => String(entry).includes(id) && String(entry).endsWith('session.v4.jsonl.zstd'))
  assert.ok(path, 'session journal for ' + id)
  return join(directory, path)
}

async function runTui(label, args, drive) {
  const child = spawn(process.execPath, [join(repo, 'scripts', 'fake-tty-entry.mjs'), '--profile', 'tui', ...args], {
    cwd: workspace, env: baseEnv, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk })
  child.stderr.on('data', chunk => { err += chunk })
  const waitUntil = async (predicate, stage, timeout = 20000) => {
    const until = Date.now() + timeout
    while (!predicate()) {
      assert.ok(child.exitCode === null && child.signalCode === null && Date.now() < until, label + ': waiting for ' + stage + '\n' + err.slice(-1500) + '\n' + clean(out).slice(-3000))
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  const input = async (keys, pattern, stage = String(pattern)) => {
    const offset = out.length
    child.stdin.write(keys)
    await waitUntil(() => pattern.test(clean(out.slice(offset))), stage)
    return clean(out.slice(offset))
  }
  try {
    await waitUntil(() => clean(out).includes('● Ready'), 'ready')
    await drive({ child, out: () => clean(out), rawOut: () => out, waitUntil, input, err: () => err })
    await new Promise(resolve => setTimeout(resolve, 300))
    child.stdin.write('\x04')
    const [code, signal] = await once(child, 'exit')
    assert.equal(signal, null, label + ': exit signal')
    assert.equal(code, 0, label + ': exit code')
  } catch (error) {
    console.log('--- ' + label + ' stdout tail ---')
    console.log(clean(out).slice(-5000))
    console.log('--- ' + label + ' stderr tail ---')
    console.log(err.slice(-2500))
    throw error
  } finally {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await once(child, 'exit').catch(() => {}) }
  }
}

let failed = 0
try {
  let sessionId
  await runTui('create', [], async ({ child, out, waitUntil, input }) => {
    child.stdin.write('first probe\r')
    await waitUntil(() => out().includes('FIRST DONE'), 'first turn')
    sessionId = /native-tui-[0-9a-f-]{36}/u.exec(out())?.[0]
    assert.ok(sessionId, 'session id in terminal output')
  })
  const journal = findSession(sessionId)
  const records = readSession(journal)
  const [header, ...body] = records
  assert.equal(header.id, sessionId)
  assert.equal(header.agentPreset, 'standard')
  assert.equal(body.some(event => event.type === 'agent-preset/selected'), false, 'source session records no selection event')
  delete header.agentPreset
  writeSession(journal, [header, ...body])
  console.log('PASS unrecorded Session fixture keeps existing turn history')

  let sawSwitchable = false
  let sawLocked = false
  await runTui('resume-unrecorded', ['--resume', sessionId], async ({ child, rawOut, waitUntil, input }) => {
    const picker = await input('/preset\r', /Agent preset \(current:/u, 'preset picker')
    assert.match(picker, /current session switchable/u)
    assert.match(picker, /Enter applies if the current session can still switch/u)
    assert.ok(picker.includes('becomes the default for next /new'), 'updated preset hint')
    sawSwitchable = true
    child.stdin.write('\x1b')
    await new Promise(resolve => setTimeout(resolve, 250))
    const switchOffset = rawOut().length
    child.stdin.write('/preset chat\r')
    await waitUntil(() => clean(rawOut().slice(switchOffset)).includes('Agent preset for current session: chat'), 'switch to chat')
    await waitUntil(() => clean(rawOut().slice(switchOffset)).includes('Default preset saved: chat'), 'switch settings result')
    const switched = clean(rawOut().slice(switchOffset))
    assert.doesNotMatch(switched, /cannot switch preset/u)
    await input('second probe\r', /SECOND DONE/u, 'second turn')
    const lockOffset = rawOut().length
    child.stdin.write('/preset minimal\r')
    await waitUntil(() => clean(rawOut().slice(lockOffset)).includes('Current session cannot switch preset'), 'locked after turn')
    await waitUntil(() => clean(rawOut().slice(lockOffset)).includes('Default preset saved: minimal'), 'lock settings result')
    const locked = clean(rawOut().slice(lockOffset))
    assert.match(locked, /next \/new will use minimal/u)
    sawLocked = true
    await waitUntil(() => rawOut().length > 0, 'output collected')
  })
  const updated = readSession(journal)
  const selectedAt = updated.findIndex(event => event.type === 'agent-preset/selected' && event.data?.agentPreset === 'chat')
  assert.ok(selectedAt >= 0, 'selected preset event recorded')
  const secondTurnAt = updated.findLastIndex((event, index) => index > selectedAt && event.type === 'turn/start')
  assert.ok(secondTurnAt > selectedAt, 'preset selection is logged before the next turn starts')
  assert.ok(updated.some(event => event.type === 'turn/start' && updated.indexOf(event) < selectedAt), 'previous turn exists before selection')
  console.log('PASS unrecorded switchable=' + String(sawSwitchable) + ' lockedAfterTurn=' + String(sawLocked))
  console.log('OK preset selectability verified')
} catch (error) {
  failed = 1
  console.error(error instanceof Error ? error.message : String(error))
} finally {
  await new Promise(resolve => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
process.exit(failed)
