import { describe, expect, it } from 'vitest'
import { callText, PREVIEW_LENGTH, previewAt } from './previewMatch'

describe('previewAt', () => {
  it('starts at 142/3 after 16.2 overs with Menon facing', () => {
    const s = previewAt(0)
    expect([s.runs, s.wickets, s.legalBalls]).toEqual([142, 3, 98])
    expect(s.over).toBe(17)
    expect(s.thisOver).toEqual([1, 4])
    expect(s.batters[0]).toMatchObject({ name: 'R. Menon', facing: true })
    expect(s.feed[0]?.over).toBe('16.2')
  })

  it('plays the script: the wicket brings in Sandhu, over 18 follows over 17', () => {
    const afterWicket = previewAt(2)
    expect([afterWicket.runs, afterWicket.wickets]).toEqual([142, 4])
    expect(afterWicket.batters[0].name).toBe('K. Sandhu')
    expect(afterWicket.feed[0]).toMatchObject({ over: '16.4', ball: 'W' })

    const end = previewAt(PREVIEW_LENGTH)
    expect([end.runs, end.wickets, end.legalBalls]).toEqual([159, 4, 108])
    expect(end.over).toBe(18)
    expect(end.thisOver).toEqual([1, 0, 4, 1, 2, 1])
    expect(end.feed).toHaveLength(7)
  })

  it('reports a prediction while it is open, while its over is bowled and once it is done', () => {
    expect(callText(previewAt(0), {})).toBe('Pick before over 18 starts.')
    expect(callText(previewAt(0), { 18: '7–12' })).toBe('You called 7–12. Change it until over 18 starts.')
    expect(callText(previewAt(7), { 18: '7–12' })).toBe('Over 18: you called 7–12. 5 runs so far.')
    expect(callText(previewAt(PREVIEW_LENGTH), { 18: '7–12' })).toBe('Over 18 went for 9. You called it!')
    expect(callText(previewAt(PREVIEW_LENGTH), { 18: '13+' })).toBe('Over 18 went for 9. You called 13+.')
  })
})
