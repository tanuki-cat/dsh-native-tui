/** Real-Host DeepSeek official sign-in/sign-out probe using a local mock Platform and browser opener. */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, join } from 'node:path'
import { stripTerminalSequences } from '@earendil-works/pi-tui'

mkdirSync('.tmp', { recursive: true })
const temporaryRoot = realpathSync('.tmp')
const home = mkdtempSync(join(temporaryRoot, 'login-probe-'))
const profile = join(home, 'profiles/tui')
const bin = join(home, 'bin')
const browserLog = join(home, 'browser.log')
let origin = ''
let init = undefined
let exchange = undefined
let cancelled = 0
let logout = 0
const server = createServer((req, res) => { void reply(req, res).catch(error => { res.destroy(error) }) })

async function readBody(req) {
  let text = ''
  for await (const chunk of req) text += String(chunk)
  return text === '' ? {} : JSON.parse(text)
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(value))
}

async function reply(req, res) {
  const url = new URL(req.url, origin)
  if (url.pathname === '/auth-api/v0/dsh/auth_init') {
    const body = await readBody(req)
    init = { body, headers: req.headers }
    json(res, { code: 0, data: { biz_code: 0, biz_data: {
      authorize_url: origin + '/dsh/authorize?authorize_id=test', authorize_id: 'test', expires_in: 600,
    } } })
    return
  }
  if (url.pathname === '/auth-api/v0/dsh/auth_exchange') {
    const body = await readBody(req)
    exchange = { body, headers: req.headers }
    json(res, { code: 0, data: { biz_code: 0, biz_data: {
      token: 'dsh_mock_test',
      authorized_url: origin + '/dsh/authorized?result=test',
      user: { id: 'test-user', email: 't***@example.test', id_profile: { name: 'Test User' }, token: 'discard-me' },
    } } })
    return
  }
  if (url.pathname === '/auth-api/v0/dsh/auth_cancel') {
    await readBody(req)
    cancelled++
    json(res, { code: 0, data: { biz_code: 0, biz_data: null } })
    return
  }
  if (url.pathname === '/auth-api/v0/users/logout') {
    logout++
    json(res, { code: 0, data: { biz_code: 0, biz_data: null } })
    return
  }
  if (url.pathname === '/auth-api/v0/users/current') {
    json(res, { code: 0, data: { biz_code: 0, biz_data: {
      id: 'test-user', email: 't***@example.test', id_profile: { name: 'Test User' },
    } } })
    return
  }
  if (url.pathname === '/api/v0/users/get_user_summary') {
    json(res, { code: 0, data: { biz_code: 0, biz_data: { normal_wallets: [], bonus_wallets: [] } } })
    return
  }
  res.writeHead(404).end()
}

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
  origin = 'http://127.0.0.1:' + address.port
  mkdirSync(bin, { recursive: true })
  mkdirSync(join(profile, 'node_modules'), { recursive: true })
  writeFileSync(join(bin, 'open'), '#!/bin/sh\nprintf "%s\\n" "$@" >> ' + JSON.stringify(browserLog) + '\n', { mode: 0o755 })
  writeFileSync(join(profile, 'cordis.yml'), '# dsh profile root\n[]\n')
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-tui', private: true,
    dependencies: { 'dsh-native-tui': 'link:' + process.cwd() },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui'] } },
  }, null, 2) + '\n')
  writeFileSync(join(profile, 'cordis.patch.yml'), [
    '- id: deepseek-account',
    '  config:',
    '    platformOrigin: ' + origin,
    '    harnessOrigin: ' + origin,
    '    inferenceOrigin: ' + origin,
    '    allowLoopbackHttp: true',
    '    logoutRetryDelayMs: 1',
    '- id: native-tui',
    '  config: { agentPreset: standard, theme: plain }',
    '',
  ].join('\n'))
  symlinkSync(process.cwd(), join(profile, 'node_modules/dsh-native-tui'), 'dir')
  child = spawn(process.execPath, ['scripts/fake-tty-entry.mjs', '--profile', 'tui'], {
    cwd: process.cwd(),
    env: {
      ...process.env, DSH_HOME: home, DSH_NATIVE_TUI_NO_LAUNCHER: '1',
      PATH: bin + ':' + (process.env.PATH ?? ''),
      TERM: 'xterm-256color', COLORTERM: 'truecolor', FAKE_TTY_COLUMNS: '120', FAKE_TTY_ROWS: '40',
    },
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
    const until = Date.now() + 15000
    for (;;) {
      const match = pattern.exec(stripTerminalSequences(out.slice(offset)))
      if (match) return match
      assert(child.exitCode === null && Date.now() < until, 'Waiting for ' + pattern)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  await step(/● Ready/u)
  await step(/选择登录平台[\s\S]*CodeBuddy \/ WorkBuddy[\s\S]*ChatGPT Codex[\s\S]*DeepSeek 官方[\s\S]*Enter 选择/u, '/login\r')
  await step(/DeepSeek sign-in · waiting-browser[\s\S]*Open this URL in your browser: (https?:\/\/[^\s]+)/u, '\x1b[B\x1b[B\r')
  const urlMatch = /Open this URL in your browser: (https?:\/\/[^\s]+)/u.exec(stripTerminalSequences(out))
  assert(urlMatch, 'authorization URL was printed')
  const authorizeUrl = urlMatch[1]
  assert.equal(init?.body?.login_source, 'web')
  assert.equal(init?.body?.redirect_uri.startsWith('http://127.0.0.1:'), true)
  assert.equal(init?.body?.redirect_uri.endsWith('/oauth/callback'), true)
  assert.equal(init?.headers?.['x-client-platform'], 'web')
  assert.ok(init?.headers?.['x-client-version'])
  const browserDeadline = Date.now() + 5000
  for (;;) {
    let browser = ''
    try { browser = readFileSync(browserLog, 'utf8') } catch {}
    if (browser.includes(authorizeUrl)) break
    assert(Date.now() < browserDeadline, 'browser opener received the authorization URL')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  const callback = new URL(init.body.redirect_uri)
  callback.searchParams.set('state', init.body.state)
  callback.searchParams.set('code', 'fixture-code')
  const response = await fetch(callback, { redirect: 'manual' })
  assert.equal(response.status, 302)
  assert.equal(exchange?.body?.code, 'fixture-code')
  await step(/Signed in to DeepSeek account · Test User[\s\S]*\/model/u)
  await step(/选择登录平台/u, '/login\r')
  await step(/Sign out of DeepSeek account\?/u, '\x1b[B\x1b[B\r')
  await step(/Signed out of DeepSeek account\./u, '\x1b[B\r')
  await step(/选择登录平台/u, '/login\r')
  await step(/DeepSeek sign-in · waiting-browser/u, '\x1b[B\x1b[B\r')
  await step(/DeepSeek sign-in cancelled\./u, '\x1b')
  assert(cancelled >= 1, 'Host observed the cancelled authorization attempt')
  assert(logout >= 1, 'Host called the logout endpoint')
  child.stdin.write('\x04')
  const exit = await closed
  clearTimeout(deadline)
  assert.equal(timedOut, false, 'probe did not time out')
  assert.deepEqual(exit, { code: 0, signal: null })
  console.log('PASS official login, browser URL, callback, profile, sign-out, and cancel · ' + home)
}
catch (error) {
  console.error('FAIL login probe', error)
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
  if (dirname(home) !== temporaryRoot || !basename(home).startsWith('login-probe-') || realpathSync(home) !== home) {
    throw new Error('Refusing to remove an unexpected probe directory: ' + home)
  }
  rmSync(home, { recursive: true, force: true })
}
