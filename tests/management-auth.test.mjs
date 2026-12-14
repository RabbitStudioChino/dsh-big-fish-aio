import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { managementRejection } from '../lib/management-auth.mjs'
import { hostServices } from './host-peer.mjs'

test('只接受宿主传入且未失效的 Peer', () => {
  for (const peer of [undefined, {}, { signal: {} }, { signal: { aborted: 0 } }, { get signal() { throw Error('synthetic secret') } }]) {
    assert.equal(managementRejection(peer), 503)
  }
  const controller = new AbortController()
  assert.equal(managementRejection({ signal: controller.signal }), 403)
  assert.equal(managementRejection({ signal: controller.signal, principal: { kind: 'owner' } }), 0)
  controller.abort()
  assert.equal(managementRejection({ signal: controller.signal }), 401)
})

test('旧版 DSH 即使获得兼容性豁免也必须更新，不能注册任何模块', async t => {
  const home = mkdtempSync(join(tmpdir(), 'bigfish-version-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const { apply } = await import('../index.js')
  for (const version of ['invalid', '0.2.9', '0.3.0-rc.1', '0.3.0-rc.2']) {
    const services = hostServices(home, version)
    if (version === '0.3.0-rc.2') services.connection = {}
    assert.throws(() => apply({ get: name => services[name] }), /DSH 0\.3\.0-rc\.2.*更新到最新版/)
  }
})

test('四模块的管理读写在鉴权不可用时返回 503，且不读取请求正文', async t => {
  const home = mkdtempSync(join(tmpdir(), 'bigfish-auth-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(() => { if (previous === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = previous; rmSync(home, { recursive: true, force: true }) })
  for (const [module, entry, prefix, read, write] of [
    ['qq', 'host.js', '/dsh-qq-bridge', '/state', '/save'],
    ['memory', 'index.js', '/dsh-fish-memory', '/list', '/policy'],
    ['mood', 'index.js', '/dsh-feiyu-mood', '/state', '/config'],
    ['speak', 'host.js', '/dsh-speak-up', '/state', '/save'],
  ]) {
    const routes = new Map(), cleanups = []
    const ctx = {
      get: () => undefined,
      effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup) },
      on: () => () => {}, interval: () => () => {},
      webServer: { register(route) { routes.set(route.path, route); return () => {} } },
      agents: { list: () => [], roots: () => [] }, sessions: { list: () => [] },
    }
    const plugin = await import(`../modules/${module}/lib/${entry}`)
    plugin.apply(ctx)
    try {
      if (module === 'qq') {
        assert.deepEqual([...routes.values()].filter(r => r.auth === 'anonymous').map(r => r.path).sort(), [prefix + '/notice', prefix + '/receive'])
      }
      const extra = module === 'qq' ? ['/stickers', '/stickers/file', '/media-storage', '/media-storage/file', '/space'] : []
      for (const peer of [undefined, {}, { get signal() { throw Error('synthetic secret') } }]) {
        for (const path of [read, write, ...extra]) {
          let status, body, consumed = false
          const response = { set statusCode(value) { status = value }, setHeader() {}, writeHead(value) { status = value }, end(value) { body = String(value) } }
          const { handler, auth } = routes.get(prefix + path)
          assert.equal(auth, 'required')
          assert.ok(handler, module + path)
          await handler({ method: path === write || path === '/space' ? 'POST' : 'GET', url: prefix + path, headers: {}, peer: { signal: { aborted: false }, principal: { kind: 'owner' } },
            async *[Symbol.asyncIterator]() { consumed = true; yield '{"enabled":true}' } }, response, peer)
          assert.equal(status, 503, module + path)
          assert.equal(consumed, false, module + path)
          assert.equal(body.includes('synthetic secret'), false)
        }
      }
    } finally { cleanups.reverse().forEach(fn => fn()) }
  }
})

test('共享鉴权实现随安装包分发', () => {
  assert.ok(JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).files.includes('lib/management-auth.mjs'))
})
