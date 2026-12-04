import { createHash, createHmac } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { bytesToHex, hmacSha256, sha256Hex } from './syncCrypto'

describe('syncCrypto', () => {
  it('computes standard NIST SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
    )
    expect(sha256Hex('中文测试')).toBe(createHash('sha256').update('中文测试', 'utf8').digest('hex'))
    const payload = new Uint8Array(4096)
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff
    expect(sha256Hex(payload)).toBe(createHash('sha256').update(payload).digest('hex'))
  })

  it('computes standard RFC 4231 HMAC-SHA256 test vectors', () => {
    const key = new Uint8Array(20).fill(0x0b)
    expect(bytesToHex(hmacSha256(key, 'Hi There'))).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    )

    expect(bytesToHex(hmacSha256('Jefe', 'what do ya want for nothing?'))).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    )

    // 长度超过 64 字节的密钥先做 SHA-256 折叠
    const longKey = new Uint8Array(131).fill(0xaa)
    expect(bytesToHex(hmacSha256(longKey, 'Test Using Larger Than Block-Size Key - Hash Key First'))).toBe(
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    )

    expect(bytesToHex(hmacSha256('AWS4secret', '20261204'))).toBe(
      createHmac('sha256', 'AWS4secret').update('20261204').digest('hex'),
    )
  })
})
