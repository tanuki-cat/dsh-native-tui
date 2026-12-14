/** Real-Host session title probe: /rename updates header, OSC 0, and /sessions, and survives /reload. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

mkdirSync('.tmp', { recursive: true })
const temporaryRoot = realpathSync('.tmp')
const home = mkdtempSync(join(temporaryRoot, 'session-title-probe-'))
const profile = join(home, 'profiles/tui')
let child
let closed
let out = ''
let err = ''
let timedOut = false
const title = '会话标题探针'
try {
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  writeFileSync(join(profile, 'cordis.yml'), '# dsh profile root\n[]\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-tui', private: true,
    dependencies: { 'dsh-native-tui': 'link:' + process.cwd() },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
  }, null, 2) + '\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '- id: native-tui',
    '  config: { agentPreset: standard, theme: plain, title: DeepSeek Harness }',
    '',
  ].join('\n'))
  symlinkSync(process.cwd(), join(profile, 'node_modules/dsh-native-tui'), 'dir')
  child = spawn(process.execPath, ['scripts/fake-tty-entry.mjs', '--profile', 'tui'], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: home, DSH_NATIVE_TUI_NO_LAUNCHER: '1',
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '36' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  closed = new Promise(resolve => { child.on('close', (code, signal) => resolve({ code, signal })) })
  child.stderr.on('data', chunk => { err += String(chunk) })
  child.stdin.on('error', error => { err += String(error) })
  child.stdout.on('data', chunk => { out += String(chunk) })
  const deadline = setTimeout(() => { timedOut = true; child.kill('SIGKILL') }, 45000)
  const step = async (pattern, keys) => {
    const offset = keys === undefined ? 0 : out.length
    if (keys !== undefined) child.stdin.write(keys)
    const until = Date.now() + 15000
    for (;;) {
      const match = pattern.exec(stripTerminalSequences(out.slice(offset)))
      if (match) return match
      assert(child.exitCode === null && Date.now() < until, 'Waiting for ' + pattern)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await step(/● Ready/u)
  await step(new RegExp('Session renamed to: ' + title, 'u'), '/rename ' + title + '\r')
  const header = new RegExp('DeepSeek Harness · ' + title + ' {2,}', 'u')
  const headerDeadline = Date.now() + 5000
  while (!header.test(out)) {
    assert(Date.now() < headerDeadline, 'header shows the accepted session title')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const oscDeadline = Date.now() + 5000
  let titles = []
  for (;;) {
    titles = [...out.matchAll(/\x1b\]0;([^\x07]*)\x07/g)].map(match => match[1])
    if (titles.some(value => value.includes(title))) break
    assert(Date.now() < oscDeadline, 'OSC 0 title carries the accepted session title')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const listed = await step(new RegExp('(native-tui-[0-9a-f-]+)\\s+' + title, 'u'), '/sessions\r')
  const sessionId = listed[1]
  assert(sessionId, 'the session list contains the renamed session id')
  child.stdin.write('\x04')
  const exit = await closed
  assert.equal(timedOut, false, 'probe did not time out')
  assert.deepEqual(exit, { code: 0, signal: null })
  out = ''
  err = ''
  child = spawn(process.execPath, ['scripts/fake-tty-entry.mjs', '--profile', 'tui', '--resume', sessionId], {
    cwd: process.cwd(),
    env: { ...process.env, DSH_HOME: home, DSH_NATIVE_TUI_NO_LAUNCHER: '1',
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '36' },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  closed = new Promise(resolve => { child.on('close', (code, signal) => resolve({ code, signal })) })
  child.stderr.on('data', chunk => { err += String(chunk) })
  child.stdin.on('error', error => { err += String(error) })
  child.stdout.on('data', chunk => { out += String(chunk) })
  await step(/● Ready/u)
  const resumedHeaderDeadline = Date.now() + 5000
  while (!header.test(out)) {
    assert(Date.now() < resumedHeaderDeadline, 'resumed header shows the persisted session title')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  child.stdin.write('\x04')
  const resumedExit = await closed
  clearTimeout(deadline)
  assert.equal(timedOut, false, 'probe did not time out')
  assert.deepEqual(resumedExit, { code: 0, signal: null })
  console.log('PASS /rename header, OSC 0, /sessions, and resume persistence · ' + home)
}
catch (error) {
  console.error('FAIL session-title probe', error)
  console.error(stripTerminalSequences(out).slice(-8000))
  console.error(err.slice(-4000))
  process.exitCode = 1
}
finally {
  if (child?.exitCode === null && child.signalCode === null) {
    child.kill('SIGTERM')
    await closed
  }
  if (dirname(home) !== temporaryRoot || !basename(home).startsWith('session-title-probe-') || realpathSync(home) !== home) {
    throw new Error('Refusing to remove an unexpected probe directory: ' + home)
  }
  rmSync(home, { recursive: true, force: true })
}
