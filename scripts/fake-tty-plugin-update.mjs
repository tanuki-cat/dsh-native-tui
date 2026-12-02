/** Real Host update against a private loopback registry. Set DSH_CLI_ENTRY to the matching CLI. */
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const repo = dirname(dirname(fileURLToPath(import.meta.url)))
const cli = process.env.DSH_CLI_ENTRY
assert(cli, 'Set DSH_CLI_ENTRY to the target CLI lib/bin.js')
const exec = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), 'dsh-plugin-update-'))
const home = join(root, 'home')
const profile = join(home, 'profiles', 'tui')
const bundle = 'dsh-native-tui-update-fixture'
const packages = new Map()
console.log('Plugin update evidence: ' + root)

for (const version of ['1.0.0', '1.1.0']) {
  const dir = join(root, version)
  const pkg = join(dir, 'package')
  await mkdir(pkg, { recursive: true })
  const manifest = { name: bundle, version, dsh: { bundle: { patch: './cordis.patch.yml' } } }
  if (version === '1.1.0') {
    manifest.scripts = { install: 'node build.cjs' }
    await writeFile(join(pkg, 'build.cjs'), 'require("node:fs").writeFileSync("built.txt", "fixture built")\n')
  }
  await writeFile(join(pkg, 'package.json'), JSON.stringify(manifest))
  await writeFile(join(pkg, 'cordis.patch.yml'), '[]\n')
  const file = join(dir, 'package.tgz')
  await exec('tar', ['-czf', file, '-C', dir, 'package'])
  packages.set(version, { manifest, bytes: await readFile(file) })
}

let registry
const server = createServer((req, res) => {
  if (req.url === '/' + bundle) {
    const versions = Object.fromEntries([...packages].map(([version, { manifest, bytes }]) => [version, {
      ...manifest,
      dist: { tarball: registry + version + '.tgz', integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64') },
    }]))
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ name: bundle, 'dist-tags': { latest: '1.1.0' }, versions }))
    return
  }
  const tarball = packages.get(req.url?.slice(1, -4))
  if (tarball !== undefined) res.end(tarball.bytes)
  else { res.writeHead(404); res.end() }
})
const listening = once(server, 'listening')
server.listen(0, '127.0.0.1')
await listening
registry = 'http://127.0.0.1:' + server.address().port + '/'
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/KEY|TOKEN|SECRET|CREDENTIAL/i.test(name))),
  DSH_HOME: home,
  DSH_NATIVE_TUI_NO_LAUNCHER: '1',
  TERM: 'xterm-256color',
}
const installed = join(profile, 'node_modules', bundle)
const installedVersion = async () => JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')).version
const policy = join(profile, 'pnpm-workspace.yaml')
const buildPermission = async () => {
  const row = (await readFile(policy, 'utf8')).split('\n').map(line => line.trim()).find(line =>
    line.startsWith(bundle + '@1.1.0:') || line.startsWith(bundle + ':'))
  return row?.slice(row.indexOf(':') + 1).trim()
}

try {
  await mkdir(profile, { recursive: true })
  await writeFile(join(profile, 'package.json'), JSON.stringify({
    private: true,
    dependencies: { [bundle]: '1.0.0', 'dsh-native-tui': 'link:' + repo },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-native-tui', bundle] } },
  }))
  await writeFile(join(profile, 'cordis.yml'), '[]\n')
  await writeFile(join(profile, 'cordis.patch.yml'), `- id: plugin-manager\n  config: { registry: ${registry}, fallbackRegistries: [] }\n`)
  await writeFile(join(profile, '.npmrc'), 'registry=' + registry + '\n')
  await writeFile(policy, 'minimumReleaseAge: 0\nstoreDir: ' + join(root, 'store') + '\n')
  const install = await exec('pnpm', ['install'], { cwd: profile, env, timeout: 30_000 })
  await writeFile(join(root, 'install.txt'), install.stdout + '\n' + install.stderr)
  assert.equal(await installedVersion(), '1.0.0')

  const child = spawn(process.execPath, [join(repo, 'scripts', 'fake-tty-entry.mjs'), '--profile', 'tui'], {
    cwd: root, env: { ...env, DSH_CLI_ENTRY: cli }, stdio: ['pipe', 'pipe', 'pipe'],
  })
  let output = '', stderr = '', phase = 0, failure
  const clean = () => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')
  child.stdout.on('data', chunk => {
    output += chunk
    const screen = clean()
    if (phase === 0 && screen.includes('enter send')) {
      phase = 1
      child.stdin.write('/plugins update ' + bundle + ' 1.1.0\r')
    } else if (phase === 1 && screen.includes('1.0.0 → 1.1.0?')) {
      phase = 2
      child.stdin.write('\x1b[B\r')
    } else if (phase === 2 && screen.includes('Allow the build script for ' + bundle)) {
      phase = 3
      void (async () => {
        assert.equal(await installedVersion(), '1.0.0', 'restore the old version before offering approval')
        assert.equal(await buildPermission(), 'set this to true or false')
        await assert.rejects(readFile(join(installed, 'built.txt')), { code: 'ENOENT' })
        child.stdin.write('\x1b[B\r')
      })().catch(error => { failure = error; child.kill('SIGTERM') })
    } else if (phase === 3 && screen.includes('step install · applied')) {
      phase = 4
      child.stdin.write('\x04')
    }
  })
  child.stderr.on('data', chunk => { stderr += chunk })
  const timeout = setTimeout(() => child.kill('SIGTERM'), 60_000)
  try {
    const [code, signal] = await once(child, 'exit')
    await writeFile(join(root, 'terminal.txt'), clean() + '\nSTDERR\n' + stderr)
    if (failure !== undefined) throw failure
    assert(code === 0 && signal === null && phase === 4, 'Update did not finish, phase ' + phase + '\n' + clean().slice(-4500) + stderr)
    assert.equal(await installedVersion(), '1.1.0')
    assert.equal(await readFile(join(installed, 'built.txt'), 'utf8'), 'fixture built')
    assert.equal(await buildPermission(), 'true')
    console.log('PASS blocked build, old version restored, approval saved, 1.1.0 installed and built')
  } finally {
    clearTimeout(timeout)
  }
} finally {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
