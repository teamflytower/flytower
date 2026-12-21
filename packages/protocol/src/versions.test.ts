import { describe, expect, it } from 'bun:test'
import { compareVersions } from './versions'

describe('compareVersions', () => {
  it('orders releases, pre-releases and native builds as the Rust agent does', () => {
    const newestFirst = [
      // year.month.count versions, from 2026.12.1, come after every 1.x.
      '2027.1.1',
      '2026.12.10',
      '2026.12.9',
      '2026.12.1',
      '1.6.0-beta.1',
      '1.5.0',
      '1.5.0-beta.10',
      '1.5.0-beta.9',
      '1.4.1',
      '1.4.0',
      '1.4.0-native.1',
      '1.4.0-beta.2.native.1',
      '1.4.0-beta.2',
      '0.9.0',
    ]
    newestFirst.forEach((a, i) =>
      newestFirst.forEach((b, j) =>
        expect(Math.sign(compareVersions(a, b))).toBe(Math.sign(j - i)),
      ),
    )
  })
})
