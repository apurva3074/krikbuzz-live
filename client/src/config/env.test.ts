import { describe, expect, it } from 'vitest'
import { ConfigError, loadConfig, parseApiBaseUrl, parseWsBaseUrl } from './env'

const httpPage = { protocol: 'http:', host: 'localhost:5173' }
const httpsPage = { protocol: 'https:', host: 'krickbuzz.example.com' }

describe('parseApiBaseUrl', () => {
  it('defaults to same-origin relative URLs', () => {
    expect(parseApiBaseUrl(undefined)).toBe('')
    expect(parseApiBaseUrl('   ')).toBe('')
  })

  it('accepts absolute http(s) URLs and strips trailing slashes', () => {
    expect(parseApiBaseUrl('http://localhost:4000/')).toBe('http://localhost:4000')
    expect(parseApiBaseUrl('https://example.com/backend/')).toBe('https://example.com/backend')
  })

  it('accepts a path prefix', () => {
    expect(parseApiBaseUrl('/backend/')).toBe('/backend')
  })

  it.each(['localhost:4000', 'ftp://example.com', '//example.com', 'https://example.com?x=1', '/x#y', 'https://u:p@example.com'])(
    'rejects %s',
    (value) => {
      expect(() => parseApiBaseUrl(value)).toThrow(ConfigError)
    },
  )
})

describe('parseWsBaseUrl', () => {
  it('defaults to the page host with a matching scheme', () => {
    expect(parseWsBaseUrl(undefined, httpPage)).toBe('ws://localhost:5173')
    expect(parseWsBaseUrl('', httpsPage)).toBe('wss://krickbuzz.example.com')
  })

  it('accepts ws(s) URLs', () => {
    expect(parseWsBaseUrl('wss://live.example.com/', httpPage)).toBe('wss://live.example.com')
  })

  it.each(['http://localhost:4000', 'not a url', 'ws://example.com/?a=1'])('rejects %s', (value) => {
    expect(() => parseWsBaseUrl(value, httpPage)).toThrow(ConfigError)
  })
})

describe('loadConfig', () => {
  it('combines both values', () => {
    expect(loadConfig({}, httpPage)).toEqual({ apiBaseUrl: '', wsBaseUrl: 'ws://localhost:5173' })
    expect(loadConfig({ VITE_API_BASE_URL: 'https://a.example', VITE_WS_BASE_URL: 'wss://b.example' }, httpPage)).toEqual({
      apiBaseUrl: 'https://a.example',
      wsBaseUrl: 'wss://b.example',
    })
  })
})
