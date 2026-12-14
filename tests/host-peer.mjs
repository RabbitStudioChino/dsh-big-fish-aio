import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function withPeer(handler, status = () => 0) {
  return (req, res) => {
    const code = status()
    const peer = code === 503 ? undefined : {
      signal: code === 401 ? AbortSignal.abort() : new AbortController().signal,
      principal: { kind: code === 403 ? 'guest' : 'owner' },
    }
    return handler(req, res, peer)
  }
}

export function hostServices(home, version = '0.3.0-rc.2') {
  const installAnchor = join(home, 'runtime.json')
  writeFileSync(installAnchor, JSON.stringify({ version }))
  return { profileContext: { installAnchor }, connection: { admit() { throw Error('不应重复鉴权') } } }
}
