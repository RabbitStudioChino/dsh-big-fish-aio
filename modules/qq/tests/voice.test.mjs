import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requestsVoice, shouldSynthesize, voiceRequest, hasVoiceKey, saveVoiceKey, readVoiceUsage } from '../lib/voice.mjs'

test('独立密钥、DSH 引用、登录账户依次生效，语音账单不含正文或密钥', async t => {
  const home = mkdtempSync(join(tmpdir(), 'fish-voice-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const keys = new Map([['SYNTHETIC_DSH_KEY', 'host-test']])
  const services = {
    credentials: { resolve: ref => ({ value: keys.get(ref) }), set: (ref, key) => keys.set(ref, key), unset: ref => keys.delete(ref) },
    settings: { get: () => ({ apiKeyEnv: 'SYNTHETIC_DSH_KEY' }) },
    deepseekAccount: { resolveToken: url => url === 'https://api.deepseek.com/v1/tools/tts' ? 'account-test' : undefined },
  }
  const ctx = { get: name => services[name] }
  const common = { ctx, home, workspace: 'a', sessionId: 's', log: assert.fail }
  const headers = []
  const wav = Buffer.from('RIFF....WAVE' + '0'.repeat(48))
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    headers.push(options.headers)
    assert.equal(options.redirect, 'error')
    if (url.endsWith('/asr')) {
      assert.equal(options.body.get('file').size, wav.length)
      return Response.json({ text: '识别结果', duration_ms: 1001 })
    }
    assert.equal(JSON.parse(options.body).voice_id, 'stella')
    return new Response(wav)
  })
  await saveVoiceKey(ctx, ' independent-test ')
  assert.equal(await hasVoiceKey(ctx), true)
  const record = await voiceRequest({ ...common, text: '你好 A!' })
  await saveVoiceKey(ctx, '')
  assert.equal(await hasVoiceKey(ctx), false)
  assert.equal(await voiceRequest({ ...common, data: record.data }), '识别结果')
  keys.clear()
  await voiceRequest({ ...common, text: '你好' })
  assert.equal(headers[0].Authorization, 'Bearer independent-test')
  assert.equal(headers[1].Authorization, 'Bearer host-test')
  assert.equal(headers[2]['x-dsh-auth-token'], 'account-test')
  const events = readVoiceUsage(home, 'a')
  assert.deepEqual(events.map(e => e.units), [7, 2, 4])
  assert.equal(events[0].cost, 7 * 1.5 / 10000)
  assert.equal(events[1].cost, 2 * 0.39 / 3600)
  assert.deepEqual(readVoiceUsage(home, 'b'), [])
  assert.doesNotMatch(readFileSync(join(home, 'qq-voice-usage.jsonl'), 'utf8'), /你好|结果|base64|-test/)
  await assert.rejects(voiceRequest({ ...common, text: '你'.repeat(5001) }))
  await assert.rejects(voiceRequest({ ...common, data: { file: 'base64://AAAA' } }))
  assert.equal(headers.length, 3)
  globalThis.fetch.mock.mockImplementation(() => new Response('secret', { status: 429 }))
  await assert.rejects(voiceRequest({ ...common, text: '限流' }), /^Error: DeepSeek HTTP 429$/)
  assert.equal(readVoiceUsage(home, 'a').length, 3)
})

test('识别常见语音请求，排除否定、引用以及功能讨论', () => {
  for (const text of ['请用语音说一下', '可以语音回复我吗', '给我发一条语音吧', '能不能用 语音 回答', '换成语音', '念给我听']) {
    assert.equal(requestsVoice(text), true, text)
  }
  for (const text of ['不要用语音说', '别发语音', '我不想听你的声音', '不要念给我听', '不用语音回复', '他说“用语音说”是什么意思', '语音合成怎么设置', '我在用语音输入', '你好']) {
    assert.equal(requestsVoice(text), false, text)
  }
})

test('按回答抽样，明确请求仅跳过概率，不绕过开关与试运行', () => {
  const config = { 总开关: true, 语音合成: true, 语音合成频率: 30, 指定语音必发: true }
  assert.equal(shouldSynthesize(config, false, false, () => 0.299), true)
  assert.equal(shouldSynthesize(config, false, false, () => 0.30), false)
  assert.equal(shouldSynthesize(config, false, true, () => 0), false)
  config.语音合成频率 = 0
  assert.equal(shouldSynthesize(config, false, false, () => 0), false)
  assert.equal(shouldSynthesize(config, true, true, assert.fail), true)
  for (const patch of [{ 总开关: false }, { 语音合成: false }, { 试运行: true }, { 指定语音必发: false }]) {
    assert.equal(shouldSynthesize({ ...config, ...patch }, true, false), false)
  }
})
