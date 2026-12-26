import { StrictMode } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ApiError } from '../api/http'
import type { HealthResponse } from '../api/types/health'
import { BackendStatus } from './BackendStatus'

type CheckHealth = (options: { signal: AbortSignal }) => Promise<HealthResponse>

describe('BackendStatus', () => {
  it('shows a checking state, then online', async () => {
    let resolve!: (value: HealthResponse) => void
    const checkHealth = vi.fn<CheckHealth>(() => new Promise((r) => (resolve = r)))
    render(<BackendStatus checkHealth={checkHealth} />)

    expect(screen.getByRole('status')).toHaveTextContent('Checking server…')
    resolve({ status: 'ok' })
    expect(await screen.findByText('Server online')).toBeInTheDocument()
  })

  it('shows the failure reason when the check fails', async () => {
    const checkHealth = vi.fn<CheckHealth>().mockRejectedValue(
      new ApiError({ kind: 'network', message: 'Could not reach the server', retryable: true }),
    )
    render(<BackendStatus checkHealth={checkHealth} />)

    const badge = await screen.findByText('Server unreachable')
    expect(badge).toHaveAttribute('title', 'Could not reach the server')
  })

  it('aborts the request on unmount', () => {
    const checkHealth = vi.fn<CheckHealth>(() => new Promise(() => {}))
    const { unmount } = render(<BackendStatus checkHealth={checkHealth} />)
    const { signal } = checkHealth.mock.calls[0]![0]

    expect(signal.aborted).toBe(false)
    unmount()
    expect(signal.aborted).toBe(true)
  })

  it('leaves only one live request under StrictMode', async () => {
    const checkHealth = vi.fn<CheckHealth>().mockResolvedValue({ status: 'ok' })
    render(
      <StrictMode>
        <BackendStatus checkHealth={checkHealth} />
      </StrictMode>,
    )

    expect(await screen.findByText('Server online')).toBeInTheDocument()
    const signals = checkHealth.mock.calls.map(([options]) => options.signal)
    expect(signals.filter((signal) => !signal.aborted)).toHaveLength(1)
  })
})
