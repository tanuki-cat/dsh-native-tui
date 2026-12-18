/**
 * Real Host: /goal drives the durable Goal strip through active, blocked, pause,
 * clear, and a resumed Session without fabricating the goal projection.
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
const root = mkdtempSync(join(tmpdir(), 'dsh-native-tui-goal-'))
const profile = join(root, 'profiles/tui'), workspace = join(root, 'workspace'), log = join(root, 'frames.jsonl')
let child, closed, out = '', err = ''
let chatRequests = 0

const server = createServer((req, res) => {
  if (req.url === '/v1/models') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ data: [{ id: 'goal-model', name: 'goal-model', context_length: 128000, max_tokens: 4096 }] }))
    return
  }
  if (req.url === '/v1/chat/completions' && req.method === 'POST') {
    let raw = ''
    req.on('data', chunk => { raw += String(chunk) })
    req.on('end', () => {
      const titleRequest = raw.includes('Create a concise title')
      if (!titleRequest) chatRequests += 1
      const content = titleRequest ? 'Goal probe' : 'GOAL ROUND DONE'
      // Keep a frame of the durable pre-round state observable before the reply.
      const respond = () => {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
        const send = delta => res.write('data: ' + JSON.stringify({ id: 'chatcmpl-goal-probe', object: 'chat.completion.chunk', model: 'goal-model',
          choices: [{ index: 0, delta, finish_reason: null }] }) + '\n\n')
        send({ role: 'assistant' }); send({ content })
        res.write('data: ' + JSON.stringify({ id: 'chatcmpl-goal-probe', object: 'chat.completion.chunk', model: 'goal-model',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }) + '\n\n')
        res.end('data: [DONE]\n\n')
      }
      if (titleRequest) respond()
      else setTimeout(respond, 700)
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
    name: 'goal-probe-profile', private: true,
    dependencies: { 'dsh-native-tui': 'link:' + repo },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
  }))
  symlinkSync(repo, join(profile, 'node_modules/dsh-native-tui'), 'dir')
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '- id: llm-pi-ai', '  config:', '    providers:', '      mock:', '        api: openai-completions',
    '        baseURL: http://127.0.0.1:' + port + '/v1', '        apiKeyEnv: MOCK_API_KEY',
    '        models:', '          - id: goal-model', '            contextWindow: 128000', '            maxTokens: 4096',
    '- id: native-tui', '  config:', '    agentPreset: standard', '    fullscreen: false', '    theme: plain',
    '- id: agent-default-model', '  config:', '    provider: mock', '    model: goal-model',
    '- id: goal', '  config:', '    defaultMaxGoalRounds: 1',
    '',
  ].join('\n'))
  const env = { ...process.env, DSH_HOME: root, DSH_AGENTS_HOME: join(root, 'agents'), DSH_BUNDLED_SKILL_DIR: join(root, 'bundled'),
    MOCK_API_KEY: 'dummy', DSH_PERMISSION_MODE: 'danger-full-access', TERM: 'xterm-256color', COLORTERM: 'truecolor',
    FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '40', FAKE_TTY_GEOMETRY_LOG: log, FAKE_TTY_FRAME_SNAPSHOT: '1' }
  const start = (args = []) => {
    child = spawn(process.execPath, ['--import', join(repo, 'scripts/fake-tty-chrome-trace.mjs'), join(repo, 'scripts/fake-tty-entry.mjs'), '--profile', 'tui', ...args],
      { cwd: workspace, env, stdio: ['pipe', 'pipe', 'pipe'] })
    closed = once(child, 'close')
    child.stdout.on('data', chunk => { out += String(chunk) })
    child.stderr.on('data', chunk => { err += String(chunk) })
  }
  const frames = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  const strip = text => text.replace(/\x1b\][^\x07]*\x07/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  const waitFor = async (predicate, stage, timeout = 30000) => {
    const until = Date.now() + timeout
    while (!predicate()) {
      assert.ok(child.exitCode === null && child.signalCode === null && Date.now() < until, stage + '\n' + strip(out).slice(-3000) + '\n' + err.slice(-1500))
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  const after = mark => frames().slice(mark)
  const goalLineFrom = (mark, state) => after(mark).some(frame => frame.lines.some(line => line.includes('• Goal ' + state)))
  const frameForFrom = (mark, state) => after(mark).find(frame => frame.lines.some(line => line.includes('• Goal ' + state)))

  start()
  await waitFor(() => strip(out).includes('● Ready'), 'startup')
  const sessionId = /native-tui-[0-9a-f-]{36}/u.exec(strip(out))?.[0]
  assert.ok(sessionId, 'startup printed the Session id')

  let mark = frames().length
  child.stdin.write('/goal Finish the goal probe objective\r')
  await waitFor(() => goalLineFrom(mark, 'active'), 'active goal strip after /goal')
  const active = frameForFrom(mark, 'active')
  assert.ok(active.lines.some(line => line.includes('Finish the goal probe objective')), 'active strip shows the objective')
  assert.ok(active.lines.some(line => line.includes('0/1 auto-continuation rounds')), 'active strip labels the automatic continuation round budget')
  await waitFor(() => goalLineFrom(mark, 'blocked'), 'blocked goal after exhausting its round')
  const blocked = frameForFrom(mark, 'blocked')
  assert.ok(blocked.lines.some(line => line.includes('1/1 auto-continuation rounds')), 'blocked strip shows exhausted automatic continuation rounds')
  assert.ok(blocked.lines.some(line => line.includes('Goal reached its configured limit of 1 rounds.')), 'blocked strip shows the blocker message')
  assert.equal(chatRequests, 1, 'the goal round used the mock model exactly once')

  mark = frames().length
  child.stdin.write('/goal clear\r')
  await waitFor(() => after(mark).some(frame => frame.lines.some(line => line.includes('Goal cleared.')) && !frame.lines.some(line => line.includes('• Goal '))), 'goal clear hides the strip')
  console.log('PASS goal active -> blocked with round limit -> cleared')

  mark = frames().length
  child.stdin.write('/goal Pause the goal probe objective\r')
  await waitFor(() => goalLineFrom(mark, 'active'), 'second active goal strip')
  child.stdin.write('/goal pause\r')
  await waitFor(() => goalLineFrom(mark, 'paused'), 'paused goal strip after /goal pause')
  // The admitted goal round can finish, but the paused goal must not drive another.
  await waitFor(() => frames().at(-1).status.includes('Ready'), 'idle after pausing the goal')
  await new Promise(resolve => setTimeout(resolve, 300))
  assert.ok(frames().at(-1).lines.some(line => line.includes('• Goal paused')), 'paused goal remains in the final frame')
  child.stdin.write('\x04')
  let [code, signal] = await closed
  assert.equal(code, 0); assert.equal(signal, null)

  out = ''; err = ''
  mark = frames().length
  start(['--resume', sessionId])
  await waitFor(() => strip(out).includes('● Ready'), 'resumed startup')
  await waitFor(() => goalLineFrom(mark, 'paused'), 'persisted paused goal after --resume')
  assert.ok(frameForFrom(mark, 'paused').lines.some(line => line.includes('Pause the goal probe objective')), 'resumed strip keeps the objective')
  console.log('PASS paused goal survives --resume with its objective')
  mark = frames().length
  child.stdin.write('/goal clear\r')
  await waitFor(() => after(mark).some(frame => frame.lines.some(line => line.includes('Goal cleared.')) && !frame.lines.some(line => line.includes('• Goal '))), 'resumed clear hides the strip')
  child.stdin.write('\x04')
  ;[code, signal] = await closed
  assert.equal(code, 0); assert.equal(signal, null)
  console.log('RESULT PASS goal strip: active, blocked, paused, persisted across resume, cleared · ' + root)
}
catch (error) {
  console.error('FAIL goal probe', error)
  console.error(strip(out).slice(-5000))
  console.error(err.slice(-2000))
  process.exitCode = 1
}
finally {
  if (child?.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await closed.catch(() => {}) }
  server.closeAllConnections()
  if (server.listening) await new Promise(resolve => server.close(resolve))
  rmSync(root, { recursive: true, force: true })
}
