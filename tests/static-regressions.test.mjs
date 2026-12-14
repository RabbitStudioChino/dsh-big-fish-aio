import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

for (const draft of [null, '/synthetic/edited']) {
  test(`排除候选名字后使用当前档案目录重新扫描（${draft === null ? '已保存' : '草稿'}）`, async () => {
    const source = read('modules/memory/lib/client.js')
    const start = source.indexOf('const 标掉名字 =')
    const end = source.indexOf('// 一个候选名字块', start)
    assert.ok(start >= 0 && end > start)
    const requests = [], errors = [], names = []
    const context = {
      找名字: { 不是名字: [] }, open: 'synthetic-session', impDir: draft, imp: { data: { dir: '/synthetic/saved' } },
      saveNames: async body => requests.push(['/names', body]),
      post: async (path, body) => { requests.push([path, body]); return { ok: true } },
      set找名字() {}, 名字们: () => ['测试名字', '保留名字'],
      setImpNames: value => names.push(value), setExpNote: value => errors.push(value),
    }
    vm.runInNewContext(source.slice(start, end) + '\n标掉名字("测试名字")', context)
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(errors, [])
    assert.equal(requests[1]?.[0], '/names/scan')
    assert.equal(requests[1][1].dir, draft ?? '/synthetic/saved')
    assert.deepEqual(names, ['保留名字'])
  })
}

test('QQ 语音不再安装或调用本地转写工具', () => {
  const files = JSON.parse(read('package.json')).files
  assert.ok(files.includes('modules/qq/lib/voice.mjs'))
  assert.ok(!files.includes('modules/qq/tools/asr_cli.py'))
  for (const name of ['host.js', 'client.js', 'voice.mjs']) {
    assert.doesNotMatch(read('modules/qq/lib/' + name), /imageio_ffmpeg|sherpa-onnx|asr-install|asr-status|转写命令|qq-bridge-asr/)
  }
})
