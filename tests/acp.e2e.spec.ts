/**
 * Keyless ACP end-to-end test.
 *
 * Runs the real ACP JSON-RPC transport (cross-wired ndjson streams), the real
 * agent loop, and a scripted mock LLM adapter — no API key or network. It pins
 * the user-visible contract of this package:
 *   - assistant text arrives live, before the `session/prompt` request settles;
 *   - a multi-delta answer is delivered as more than one `agent_message_chunk`;
 *   - the committed message is not re-sent, and the joined chunks equal the
 *     full answer.
 */

import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeBridgeHarness, type BridgeHarness } from './harness.ts'

function messageChunks(harness: BridgeHarness): string[] {
  return harness.updates.flatMap(update => (
    update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text'
      ? [update.content.text]
      : []
  ))
}

/** A multi-delta text answer delivered one character per delta. */
function slowTextResponse(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...Array.from(text, (char): StreamChunk => ({ type: 'text-delta', index: 0, text: char })),
    { type: 'block-end', index: 0, block: { type: 'text', text } },
    { type: 'usage', usage: { inputTokens: 3, outputTokens: text.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

async function startSession(harness: BridgeHarness): Promise<string> {
  await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  return (await harness.client.newSession({ cwd: process.cwd(), mcpServers: [] })).sessionId
}

describe('keyless ACP live streaming over stdio transport', () => {
  let harness: BridgeHarness | undefined

  afterEach(async () => {
    await harness?.dispose()
    harness = undefined
  })

  it('delivers text while the prompt is still open, then suppresses the committed duplicate', async () => {
    harness = await makeBridgeHarness({ script: ['hang'] })
    const sessionId = await startSession(harness)

    let settled = false
    const prompt = harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })
      .finally(() => { settled = true })

    // Live delivery: the chunk is observable while the prompt is still in
    // flight (the adapter is blocked until cancellation).
    await vi.waitFor(() => { expect(messageChunks(harness!).join('')).toBe('partial') })
    expect(settled).toBe(false)

    await harness.client.cancel({ sessionId })
    await expect(prompt).resolves.toEqual({ stopReason: 'cancelled' })
    // The interrupted commit carries the same prefix; it must not be resent.
    expect(messageChunks(harness).join('')).toBe('partial')
  })

  it('streams a multi-delta answer as several chunks without a committed duplicate', async () => {
    const answer = 'streamed over the wire'
    harness = await makeBridgeHarness({ script: [slowTextResponse(answer)] })
    const sessionId = await startSession(harness)

    await expect(harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] }))
      .resolves.toEqual({ stopReason: 'end_turn' })

    const chunks = messageChunks(harness)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(answer)
    expect(chunks.join('')).not.toBe(`${answer}${answer}`)
  })

  it('reports thought deltas and text deltas separately over the real transport', async () => {
    const script: StreamChunk[][] = [[
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'thinking' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'thinking' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'answer' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]]
    harness = await makeBridgeHarness({ script })
    const sessionId = await startSession(harness)

    await expect(harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] }))
      .resolves.toEqual({ stopReason: 'end_turn' })

    const thoughts = harness.updates.flatMap(update => (
      update.sessionUpdate === 'agent_thought_chunk' && update.content.type === 'text'
        ? [update.content.text]
        : []
    ))
    expect(thoughts.join('')).toBe('thinking')
    expect(messageChunks(harness).join('')).toBe('answer')
  })
})
