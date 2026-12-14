import { appendFileSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'

const KEY = 'BIG_FISH_QQ_VOICE_API_KEY'
const LIMIT = 8 * 1024 * 1024
const ledger = 'qq-voice-usage.jsonl'
const credentials = ctx => ctx.get?.('credentials') || ctx.credentials

// 只匹配本条来信的请求，忽略转述、否定和对语音功能本身的讨论。
export function requestsVoice(text) {
  const clauses = text.replace(/[“「『"‘][^”」』"’\n]*[”」』"’]/gu, '').split(/[，,。！？!?；;\n]/u)
  return clauses.some(part => {
    const line = part.replace(/\s+/gu, '').replace(/能不能|可不可以|行不行/g, '')
    if (/(?:不要|别|不用|不想|无需|不需要|不能|禁止|取消|不许|不必|不再|没让|没有让).{0,10}(?:语音|给我听|声音|说话)/u.test(line)) return false
    if (/语音(?:功能|识别|合成|转写|通话|输入|消息设置)/u.test(line)) return false
    return /(?:用|换成|改成|来|发|回|录|整)(?:给我)?(?:一?[条个段次])?语音|语音(?:说|讲|念|读|答|回复|回答|回我|回一下|给我|发给我|来一条)|想听你(?:的声音|说话)|(?:读|念|说)给我听/u.test(line)
  })
}

export function shouldSynthesize(config, requested, needsText, random = Math.random) {
  if (!config.总开关 || config.试运行 || !config.语音合成) return false
  if (config.指定语音必发 && requested) return true
  const rate = config.语音合成频率
  return !needsText && (rate === 100 || (rate > 0 && random() * 100 < rate))
}

export async function hasVoiceKey(ctx) {
  return Boolean((await credentials(ctx)?.resolve(KEY))?.value)
}

export async function saveVoiceKey(ctx, value) {
  if (typeof value !== 'string' || !/^[!-~]{0,512}$/.test(value.trim())) throw Error('API Key 格式无效')
  const service = credentials(ctx)
  if (value.trim()) await service.set(KEY, value.trim())
  else await service.unset(KEY)
}

async function auth(ctx, endpoint) {
  const service = credentials(ctx)
  let key = (await service?.resolve(KEY))?.value
  if (!key) {
    let ref = 'DEEPSEEK_API_KEY'
    for (const ns of ['llm-deepseek-api-key', 'llm-deepseek']) {
      try {
        const configured = ctx.get?.('settings')?.get(ns)?.apiKeyEnv
        if (typeof configured === 'string' && configured) { ref = configured; break }
      } catch { /* 旧版 DSH 只注册一个命名空间 */ }
    }
    key = service ? (await service.resolve(ref))?.value : process.env[ref]
  }
  if (key) return { Authorization: 'Bearer ' + key }
  const token = await ctx.get?.('deepseekAccount')?.resolveToken?.(endpoint)
  if (!token) throw Error('请配置语音 API Key 或登录 DSH')
  return { 'x-dsh-auth-token': token }
}

export function readVoiceUsage(home, workspace) {
  let text
  try { text = readFileSync(join(home, ledger), 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return []; throw error }
  const events = []
  for (const line of text.split('\n')) {
    if (!line) continue
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event?.workspace !== workspace || !event.sessionId || !Number.isFinite(event.at) ||
      !['asr', 'tts'].includes(event.type) || !(event.units > 0 && Number.isSafeInteger(event.units)) ||
      !(event.cost >= 0 && Number.isFinite(event.cost))) continue
    events.push(event)
  }
  return events
}

async function audio(data, call) {
  const file = String(data.file || data.file_id || data.url || '')
  const inline = file.startsWith('base64://')
  const info = inline ? { base64: file.slice(9) } : file && await call('get_record', { file, out_format: 'wav' })
  const encoded = info?.base64 || data.base64
  let bytes
  if (typeof encoded === 'string' && encoded.length <= Math.ceil(LIMIT / 3) * 4 + 64) {
    bytes = Buffer.from(encoded.replace(/^data:audio\/[^,]+,|^base64:\/\//, ''), 'base64')
  } else {
    // 仅接受后端转码返回的文件，不读取消息中指定的本机路径。
    const path = info?.file || info?.path
    if (typeof path === 'string' && isAbsolute(path) && path !== file && /\.wav$/i.test(path)) {
      const stat = statSync(path)
      if (stat.isFile() && stat.size <= LIMIT) bytes = readFileSync(path)
    }
  }
  if (!bytes || bytes.length > LIMIT || bytes.length <= 44) throw Error('QQ 后端未提供有效音频')
  const wav = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE'
  if (!wav && !(bytes.toString('ascii', 0, 4) === 'OggS' && bytes.includes('OpusHead'))) throw Error('音频格式无效')
  const form = new FormData()
  form.append('file', new Blob([bytes], { type: wav ? 'audio/wav' : 'audio/ogg' }), wav ? 'voice.wav' : 'voice.ogg')
  return form
}

export async function voiceRequest({ ctx, home, workspace, sessionId, text, voice, data, call, signal, log }) {
  const type = data ? 'asr' : 'tts'
  const endpoint = 'https://api.deepseek.com/v1/tools/' + type
  const headers = await auth(ctx, endpoint)
  let units = 0, body
  if (data) body = await audio(data, call)
  else {
    for (const char of text) units += /\p{Unified_Ideograph}/u.test(char) ? 2 : 1
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify({ text, voice_id: voice === 'tide' ? 'tide' : 'stella', format: 'wav' })
    if (!units || units > 10000 || Buffer.byteLength(body) > 65536) throw Error('超出语音合成限制')
  }
  const timeout = AbortSignal.timeout(90000)
  const response = await fetch(endpoint, { method: 'POST', headers, body, redirect: 'error',
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('DeepSeek HTTP ' + response.status)
  }
  let result
  if (data) {
    const json = await response.json()
    if (!Number.isFinite(json.duration_ms) || json.duration_ms < 0 || json.duration_ms > 120000 || typeof json.text !== 'string') throw Error('识别响应无效')
    units = Math.max(1, Math.ceil(json.duration_ms / 1000))
    result = json.text.trim()
  } else {
    const wav = Buffer.from(await response.arrayBuffer())
    if (wav.length <= 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw Error('合成响应无效')
    result = { type: 'record', data: { file: 'base64://' + wav.toString('base64') } }
  }
  // 按请求保存当时的估价，后续调价不重算历史，QQ 投递失败仍有合成费用。
  // https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ 限时五折
  const cost = data ? units * 0.39 / 3600 : units * 1.5 / 10000
  const event = { at: Date.now(), workspace, sessionId, type, units, cost }
  try { appendFileSync(join(home, ledger), JSON.stringify(event) + '\n', { mode: 0o600 }) }
  catch { log('QQ 语音费用写入失败，请检查数据目录权限') }
  return result
}
