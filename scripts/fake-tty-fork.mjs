/**
 * Real Host: /fork creates an ordinary seeded child at the latest completed turn,
 * switches to it, de-duplicates its title, and keeps both sessions listed.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const root = mkdtempSync(join(tmpdir(), 'dsh-native-tui-fork-'))
const profile = join(root, 'profiles/tui'), workspace = join(root, 'workspace')
let child, closed, out = '', err = ''
let promptCalls = 0
const bodies = []

const server = createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'fork-model', name: 'fork-model', context_length: 128000, max_tokens: 4096 }] }))
    return
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = ''
    req.on('data', chunk => { raw += String(chunk) })
    req.on('end', () => {
      const titleRequest = raw.includes('Create a concise title')
      if (!titleRequest) { promptCalls += 1; bodies.push(raw) }
      const content = titleRequest ? 'Fork probe' : 'FORK ANSWER ' + String(promptCalls)
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
      const send = delta => res.write('data: ' + JSON.stringify({ id: 'chatcmpl-fork-probe', object: 'chat.completion.chunk', model: 'fork-model',
        choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
      send({ role: 'assistant' }); send({ content })
      res.write('data: ' + JSON.stringify({ id: 'chatcmpl-fork-probe', object: 'chat.completion.chunk', model: 'fork-model',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })
    return
  }
  res.writeHead(404); res.end('not found')
})

try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  for (const dir of [join(profile, 'node_modules'), workspace, join(root, 'agents'), join(root, 'bundled')]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(workspace, 'package.json'), '{"private":true}')
  writeFileSync(join(profile, 'cordis.yml'), '[]\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'fork-probe-profile', private: true,
    dependencies: { 'dsh-native-tui': 'link:' + repo },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
  }))
  symlinkSync(repo, join(profile, 'node_modules/dsh-native-tui'), 'dir')
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-completions',
    '        baseURL: http://127.0.0.1:' + port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
    '        models:', '          - id: fork-model', '            contextWindow: 128000', '            maxTokens: 4096',
    '- id: native-tui', '  config:', '    agentPreset: standard', '    fullscreen: false', '    theme: plain',
    '- id: agent-default-model', '  config:', '    provider: mock', '    model: fork-model', '    ',
    '',
  ].join('\n'))
  const env = { ...process.env, DSH_HOME: root, DSH_AGENTS_HOME: join(root, 'agents'), DSH_BUNDLED_SKILL_DIR: join(root, 'bundled'),
    MOCK_API_KEY: 'dummy', DSH_PERMISSION_MODE: 'danger-full-access', TERM: 'xterm-256color', COLORTERM: 'truecolor',
    FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '42' }
  child = spawn(process.execPath, [join(repo, 'scripts/fake-tty-entry.mjs'), '--profile', 'tui'], { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] })
  closed = once(child, 'close')
  child.stdout.on('data', chunk => { out += String(chunk) })
  child.stderr.on('data', chunk => { err += String(chunk) })
  const clean = text => stripTerminalSequences(text)
  const waitFor = async (pattern, stage, timeout = 30000) => {
    const until = Date.now() + timeout
    while (!pattern.test(clean(out))) {
      assert.ok(child.exitCode === null && child.signalCode === null && Date.now() < until, stage + '\n' + clean(out).slice(-3000) + '\n' + err.slice(-1500))
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }
  const send = async (text, pattern, stage) => {
    const start = out.length
    child.stdin.write(text + '\r')
    const until = Date.now() + 30000
    for (;;) {
      const tail = clean(out.slice(start))
      const match = pattern.exec(tail)
      if (match !== null) return { tail, match }
      assert.ok(child.exitCode === null && Date.now() < until, (stage ?? text) + '\n' + clean(out).slice(-3000))
      await new Promise(resolve => setTimeout(resolve, 30))
    }
  }

  await waitFor(/● Ready/u, 'startup')
  const sourceId = /native-tui-[0-9a-f-]{36}/u.exec(clean(out))?.[0]
  assert.ok(sourceId, 'startup printed the source session id')

  const invalid = await send('/fork nope', /Usage: \/fork \[event-seq\]/u, 'invalid arg warning')
  assert.match(invalid.tail, /Usage: \/fork \[event-seq\]/u)
  const empty = await send('/fork', /Could not fork session:/u, 'no-completed-turn error')
  assert.match(empty.tail, /Could not fork session:/u)

  child.stdin.write('first branch source prompt\r')
  await waitFor(/FORK ANSWER 1/u, 'first completed turn')
  assert.equal(promptCalls, 1)
  await send('/rename Parent title', /Session renamed to: Parent title/u, 'rename parent')

  const first = await send('/fork', /Switched to ([^\s]+)/u, 'fork switched to child')
  const firstChild = first.match[1]
  assert.ok(firstChild && firstChild !== sourceId, 'fork switched to a new child session')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.ok(clean(out).includes('Parent title (1)'), 'fork child got a de-duplicated title')
  assert.ok(clean(out).includes('FORK ANSWER 1'), 'fork child keeps inherited transcript text')

  const list1 = await send('/sessions', /Sessions:/u, 'list after first fork')
  assert.ok(list1.tail.includes(sourceId), '/sessions keeps the source session')
  assert.ok(list1.tail.includes(firstChild), '/sessions lists the seeded fork child')

  child.stdin.write('child branch prompt\r')
  await waitFor(/FORK ANSWER 2/u, 'child turn')
  assert.equal(promptCalls, 2)
  assert.ok(bodies[1].includes('first branch source prompt'), 'the child model request includes inherited history')

  const second = await send('/fork', /Switched to ([^\s]+)/u, 'second fork switched')
  const secondChild = second.match[1]
  assert.ok(secondChild && secondChild !== firstChild && secondChild !== sourceId, 'second fork makes another child')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.ok(clean(out).includes('Parent title (2)'), 'second fork increments the title suffix')
  const list2 = await send('/sessions', /Sessions:/u, 'list after second fork')
  for (const id of [sourceId, firstChild, secondChild]) assert.ok(list2.tail.includes(id), '/sessions lists ' + id)

  child.stdin.write('\x04')
  const [code, signal] = await closed
  assert.equal(code, 0); assert.equal(signal, null)
  console.log('RESULT PASS /fork: invalid/no-turn errors, latest boundary, switch, title (1)/(2), seeded child listed, inherited history · ' + root)
}
catch (error) {
  console.error('FAIL fork probe', error)
  console.error(stripTerminalSequences(out).slice(-5000))
  console.error(err.slice(-2000))
  process.exitCode = 1
}
finally {
  if (child?.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await closed.catch(() => {}) }
  server.closeAllConnections()
  if (server.listening) await new Promise(resolve => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
