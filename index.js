import * as memory from './modules/memory/lib/index.js'
import * as qq from './modules/qq/lib/host.js'
import * as mood from './modules/mood/lib/index.js'
import * as speak from './modules/speak/lib/host.js'
import { readFileSync } from 'node:fs'
import { cmpVer, createSelfUpdate, validVersion } from './lib/selfupdate.mjs'
import { fileURLToPath } from 'node:url'
import { createOpenPlatform } from './lib/open-platform.mjs'
import { createScheduledMessages } from './lib/scheduled-messages.mjs'

import { registerBigfishAssets } from './lib/bigfish-assets.mjs'

export const name = 'big-fish-aio'
export const inject = [...new Set(['connection', ...memory.inject, ...qq.inject, ...mood.inject, ...speak.inject])]

export function apply(ctx) {
  // DSH allows per-plugin version exemptions. Check the running profile even after installation.
  const minimum = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).engines.dsh.replace(/^>=/, '')
  const anchor = ctx.get('profileContext')?.installAnchor
  let version
  try { version = anchor && JSON.parse(readFileSync(anchor, 'utf8')).version }
  catch { throw new Error('大肥鱼无法读取 DSH 版本，请检查宿主安装并更新到最新版。') }
  if (typeof version !== 'string' || !validVersion(version) || cmpVer(version, minimum) < 0 || typeof ctx.get('connection')?.admit !== 'function') {
    throw new Error(`大肥鱼需要 DSH ${minimum} 或更高版本。请先将 DSH 更新到最新版并重启，桌面端可前往「设置 → 通用」检查更新。`)
  }
  registerBigfishAssets(ctx)
  createOpenPlatform(ctx, { schedule: createScheduledMessages(ctx), readFeatures(execution) {
    const sid = execution.sessionId || ''
    const agents = ctx.agents?.list?.() || []
    const session = sid ? agents.find(agent => String(agent.session?.id || agent.id) === sid)?.session || ctx.sessions?.get?.(sid) : undefined
    return [['qq', () => qq.readSkillFeatures(sid)], ['memory', () => memory.readSkillFeatures(sid, session)],
      ['mood', () => mood.readSkillFeatures(sid)], ['speak', () => speak.readSkillFeatures(sid, ctx)]].flatMap(([module, read]) => {
      try { return read() }
      catch { return [{ id: module + '.unavailable', module, title: module + ' 配置状态未知', description: '配置读取失败，请勿推断此模块的开关和参数。',
        mode: 'unknown', enabled: false, effective: false, reason: '无法读取模块配置', parameters: [] }] }
    })
  } })
  ctx.plugin(memory)
  ctx.plugin(qq)
  ctx.plugin(mood)
  ctx.plugin(speak)
  createSelfUpdate({ packageRoot: fileURLToPath(new URL('.', import.meta.url)) })
    .register(ctx, '/dsh-big-fish-aio')
}
