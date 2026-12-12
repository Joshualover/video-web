import assert from 'node:assert/strict'
import { deriveKey, __test } from '../server/hongguo/drm.js'

// 与 openhongguo internal/drm/spade.go 对拍的向量（真实播放响应的 spade_a）
const vectors = [
  ['lbwb92eOG/dXui7qZqAo6ledL81hsB/gT6cD6lKjLfJ9vTW5uQ==', '85eceb47b90362faa96ff8704581f869'],
  ['{{SECRET_q6maevcw}}', '{{SECRET_5rcwbtrp}}']
]
for (const [spadeA, expectedHex] of vectors) {
  const key = deriveKey(spadeA)
  assert.equal(key.hex, expectedHex)
  assert.equal(key.version, '1')
}
assert.throws(() => deriveKey('!!!not-base64'))
assert.equal(__test.hexDigit(0x30), 0)
assert.equal(__test.hexDigit(0x66), 15)
assert.equal(__test.popcount(0xffffffff), 32)
console.log('hongguo-drm: CENC 内容密钥派生（spade_a）与 Go 向量全部通过')
