import type { Agent } from '@deepseek-ai/dsh-agent'
import { describe, expect, it, vi } from 'vitest'
import { settleSubagentChildren, type SubagentLifecycle } from '../src/session.ts'

const agent = {} as Agent

function lifecycle(overrides: Partial<SubagentLifecycle> = {}): SubagentLifecycle {
  return { drainDescendants: () => Promise.resolve(), ...overrides }
}

describe('settleSubagentChildren dual-API compatibility', () => {
  it('prefers waitForTreeWork when the host ships both methods', async () => {
    const waitForTreeWork = vi.fn(() => Promise.resolve(true))
    const waitForChildren = vi.fn(() => Promise.resolve(false))

    await expect(settleSubagentChildren(lifecycle({ waitForTreeWork, waitForChildren }), agent))
      .resolves.toBe(true)
    expect(waitForTreeWork).toHaveBeenCalledWith(agent)
    expect(waitForChildren).not.toHaveBeenCalled()
  })

  it('falls back to waitForChildren on the shipped 0.2.2-rc.1 lifecycle', async () => {
    const waitForChildren = vi.fn(() => Promise.resolve(true))

    await expect(settleSubagentChildren(lifecycle({ waitForChildren }), agent)).resolves.toBe(true)
    expect(waitForChildren).toHaveBeenCalledWith(agent)
  })

  it('returns false when neither method is present', async () => {
    await expect(settleSubagentChildren(lifecycle(), agent)).resolves.toBe(false)
  })

  it('returns false when the subagents service is absent', async () => {
    await expect(settleSubagentChildren(undefined, agent)).resolves.toBe(false)
  })
})
