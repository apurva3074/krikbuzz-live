import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { openingBalls } from '../../../test/fixtures/innings'
import { ballRange } from '../../../test/fixtures/matches'
import { ThisOver } from './ThisOver'

describe('ThisOver', () => {
  it('shows the over in progress with its runs, a chip per ball and empty slots for the rest', () => {
    // Over 1 is complete, so over 2's runs are known from the running totals.
    render(<ThisOver balls={ballRange(0, 8)} />)
    expect(screen.getByRole('heading', { name: 'Over 2' })).toBeInTheDocument()
    expect(screen.getByText('2 runs this over')).toBeInTheDocument()
    const over = screen.getByRole('list', { name: 'Over 2' })
    expect(within(over).getAllByRole('listitem').map((chip) => chip.textContent)).toEqual(['1', '1'])
    expect(over.querySelectorAll('[aria-hidden="true"]')).toHaveLength(4)
  })

  it('labels each delivery and its kind, extras included', () => {
    render(<ThisOver balls={openingBalls().slice(0, 8)} />)
    expect(screen.getByRole('listitem', { name: '0.3: Four' })).toHaveAttribute('data-kind', 'boundary')
    expect(screen.getByRole('listitem', { name: '0.3: Wide, 1 run' })).toHaveAttribute('data-kind', 'extra')
    expect(screen.getByRole('listitem', { name: '0.6: Bye, 1 run' })).toHaveAttribute('data-kind', 'extra')
    expect(screen.getByRole('heading', { name: 'Over 1 · finished' })).toBeInTheDocument()
  })

  it('says when nothing has been bowled', () => {
    render(<ThisOver balls={[]} />)
    expect(screen.getByText('No deliveries yet.')).toBeInTheDocument()
  })
})
