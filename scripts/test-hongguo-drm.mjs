import assert from "node:assert/strict"
import { deriveKey, __test } from "../server/hongguo/drm.js"

const VECTORS = [
  ["lbwb92eOG/dXui7qZqAo6ledL81hsB/gT6cD6lKjLfJ9vTW5uQ==", "85eceb47b90362faa96ff8704581f869"],
  ["nLwSxG6JI85zhT//c7AK4HauO+lzrg7TdZwO0XWrP+J0pDypqQ==", "1be760855c48a8c86000eeb8c5bb1010"],
]
for (const [spadeA, expectedHex] of VECTORS) {
  const key = deriveKey(spadeA)
  assert.equal(key.hex, expectedHex)
  assert.equal(key.version, '1')
}
assert.throws(() => deriveKey(''))
assert.equal(__test.hexDigit(0x30), 0)
assert.equal(__test.hexDigit(0x66), 15)
assert.equal(__test.popcount(0xffffffff), 32)
console.log('hongguo-drm: CENC 密钥派生与 Go 向量逐字节对齐')
