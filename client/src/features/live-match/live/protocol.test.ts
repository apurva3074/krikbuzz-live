import { describe, expect, it } from 'vitest'
import { openingBalls } from '../../../test/fixtures/innings'
import { READY_AFTER_OPENING_OVER, readyMessage, resumedMessage } from '../../../test/fixtures/live'
import { closeAction, liveSocketUrl, parseServerMessage } from './protocol'

const json = (value: unknown) => JSON.stringify(value)

describe('parseServerMessage', () => {
  it('parses a ready message, keeping limits, target and the crease', () => {
    const ready = readyMessage({
      lastSeq: 70,
      state: { innings: 2, target: 58, strikerId: 'team2-p01', nonStrikerId: 'team2-p02', previousBowlerId: 'team1-p10' },
      config: { maxLegalBalls: 120, maxWickets: 10 },
    })
    expect(parseServerMessage(json(ready))).toEqual({ ok: true, message: ready })
  })

  it('parses a ball event with the shared ball validator', () => {
    const ball = openingBalls()[0]!
    expect(parseServerMessage(json(ball))).toEqual({ ok: true, message: ball })
  })

  it('parses a resumed message', () => {
    expect(parseServerMessage(json(resumedMessage(8, 11)))).toEqual({ ok: true, message: resumedMessage(8, 11) })
  })

  it('ignores unknown extra properties', () => {
    const result = parseServerMessage(json({ ...resumedMessage(3, 3), extra: true }))
    expect(result).toEqual({ ok: true, message: resumedMessage(3, 3) })
  })

  it('reports malformed JSON', () => {
    expect(parseServerMessage('{"type":"ball",')).toMatchObject({ ok: false, error: { kind: 'malformed-json' } })
  })

  it('reports a binary frame', () => {
    expect(parseServerMessage(new ArrayBuffer(4))).toMatchObject({ ok: false, error: { kind: 'binary-frame' } })
  })

  it('reports an unknown message type without throwing', () => {
    expect(parseServerMessage(json({ type: 'heartbeat' }))).toEqual({
      ok: false,
      error: { kind: 'unknown-type', message: 'unknown message type "heartbeat"', messageType: 'heartbeat' },
    })
  })

  it.each([
    ['a non-object', json([1, 2])],
    ['no type', json({ matchId: 'demo' })],
    ['a numeric type', json({ type: 1 })],
    ['a ready without config', json({ ...READY_AFTER_OPENING_OVER, config: undefined })],
    ['a ready with dismissed batters not matching wickets', json(readyMessage({ lastSeq: 9, state: { wickets: 1 } }))],
    ['a ready with a target in the first innings', json(readyMessage({ lastSeq: 0, state: { target: 10 } }))],
    ['a ready without a target in the second innings', json(readyMessage({ lastSeq: 70, state: { innings: 2 } }))],
    ['a ready with lastSeq below legalBalls', json(readyMessage({ lastSeq: 2, state: { legalBalls: 3 } }))],
    ['a ready over the ball limit', json(readyMessage({ lastSeq: 200, state: { legalBalls: 121 } }))],
    ['a ready with the same striker and non-striker', json(readyMessage({ lastSeq: 0, state: { nonStrikerId: 'team1-p01' } }))],
    ['a ready with a null striker', json(readyMessage({ lastSeq: 0, state: { strikerId: null as unknown as string } }))],
    ['a resumed that goes backwards', json(resumedMessage(9, 8))],
    ['a ball whose totals do not add up', json({ ...openingBalls()[0]!, totalRuns: 5 })],
  ])('reports an invalid message: %s', (_label, data) => {
    expect(parseServerMessage(data)).toMatchObject({ ok: false, error: { kind: 'invalid-message', message: expect.any(String) } })
  })
})

describe('closeAction', () => {
  it.each([
    [1001, 'resume'],
    [1006, 'resume'],
    [1011, 'resume'],
    [1013, 'resume'],
    [4401, 'resume'],
    [4408, 'resume'],
    [4429, 'resume'],
    [1000, 'resume'],
    [4999, 'resume'],
    [4409, 'fresh'],
    [4404, 'stop-not-found'],
    [4400, 'stop-client-error'],
    [1009, 'stop-client-error'],
  ])('%i -> %s', (code, action) => {
    expect(closeAction(code)).toBe(action)
  })
})

describe('liveSocketUrl', () => {
  it('builds a fresh URL without since', () => {
    expect(liveSocketUrl('ws://localhost:5173', 'demo', null)).toBe('ws://localhost:5173/ws?matchId=demo')
  })

  it('adds since for a resume, including since=0', () => {
    expect(liveSocketUrl('wss://krickbuzz.example.com', 'demo', 39)).toBe('wss://krickbuzz.example.com/ws?matchId=demo&since=39')
    expect(liveSocketUrl('ws://h', 'demo', 0)).toBe('ws://h/ws?matchId=demo&since=0')
  })

  it('encodes the match id', () => {
    expect(liveSocketUrl('ws://h', 'a b&c', null)).toBe('ws://h/ws?matchId=a%20b%26c')
  })
})
