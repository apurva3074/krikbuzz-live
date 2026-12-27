import type { Ball } from './previewMatch'

/** A round delivery marker: red for a wicket, yellow for a boundary, grey otherwise, empty when not bowled yet. */
export function BallChip({ ball, dark, size = 'md' }: { ball: Ball | null; dark: boolean; size?: 'sm' | 'md' }) {
  let look: string
  if (ball === null) look = 'border-kb-line3 bg-transparent'
  else if (ball === 'W') look = 'border-kb-red bg-kb-red text-white'
  else if (ball === 4 || ball === 6) look = 'border-kb-yellow bg-kb-yellow text-kb-ink'
  else look = dark ? 'border-kb-line bg-kb-line text-white' : 'border-kb-rule2 bg-kb-rule2 text-kb-ink'
  const text = ball === null ? '' : ball === 0 ? '•' : String(ball)
  const dims = size === 'sm' ? 'size-[42px] text-[22px]' : 'size-11 text-[23px]'
  return (
    <span className={`inline-flex flex-none items-center justify-center rounded-full border-2 font-display leading-none font-bold ${dims} ${look}`}>{text}</span>
  )
}
