import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk'
import { ToolCallId, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeBridgeHarness, textResponse, type BridgeHarness } from './harness.ts'

function chunkTexts(harness: BridgeHarness, kind: 'agent_message_chunk' | 'agent_thought_chunk'): string[] {
  return harness.updates.flatMap(update => (
    update.sessionUpdate === kind && update.content.type === 'text' ? [update.content.text] : []
  ))
}

async function newSession(harness: BridgeHarness): Promise<string> {
  await harness.client.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
  return (await harness.client.newSession({ cwd: process.cwd(), mcpServers: [] })).sessionId
}

describe('ACP live assistant streaming', () => {
  let harness: BridgeHarness | undefined

  afterEach(async () => {
    await harness?.dispose()
    harness = undefined
  })

  it('publishes text deltas while the prompt is still running and skips the committed duplicate', async () => {
    harness = await makeBridgeHarness({ script: ['hang'] })
    const sessionId = await newSession(harness)
    const prompt = harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })

    await vi.waitFor(() => { expect(chunkTexts(harness!, 'agent_message_chunk')).toEqual(['partial']) })
    expect(harness.updates[0]).toMatchObject({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'partial' },
    })
    expect('messageId' in harness.updates[0]! && typeof harness.updates[0].messageId).toBe('string')

    await harness.client.cancel({ sessionId })
    await expect(prompt).resolves.toEqual({ stopReason: 'cancelled' })
    expect(harness.ctx.agents.get(SessionId(sessionId))?.status).toBe('idle')
    // The interrupted commit carries the same visible prefix; it must not resend it.
    expect(chunkTexts(harness, 'agent_message_chunk')).toEqual(['partial'])
  })

  it('publishes reasoning deltas as thought chunks without a committed duplicate', async () => {
    const script = [[
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'deliberate' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'deliberate' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'answer' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'answer' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]] satisfies StreamChunk[][]
    harness = await makeBridgeHarness({ script })
    const sessionId = await newSession(harness)

    await expect(harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] }))
      .resolves.toEqual({ stopReason: 'end_turn' })
    expect(chunkTexts(harness, 'agent_thought_chunk')).toEqual(['deliberate'])
    expect(chunkTexts(harness, 'agent_message_chunk')).toEqual(['answer'])
  })

  it('keeps the committed fallback for empty deltas', async () => {
    const script = [[
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '' },
      { type: 'block-start', index: 1, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 1, text: '' },
      { type: 'block-end', index: 1, block: { type: 'reasoning', text: '' } },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'full' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]] satisfies StreamChunk[][]
    harness = await makeBridgeHarness({ script })
    const sessionId = await newSession(harness)

    await harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })
    expect(chunkTexts(harness, 'agent_thought_chunk')).toEqual([])
    expect(chunkTexts(harness, 'agent_message_chunk')).toEqual(['full'])
  })

  it('keeps a later unstreamed step while an earlier step in the turn streamed', async () => {
    const script: StreamChunk[][] = []
    harness = await makeBridgeHarness({ script })
    const ref = await harness.attachments!.saveImage({ data: Uint8Array.of(1), mediaType: 'image/png' })
    harness.ctx.tools.register(defineContentToolFixture({
      name: 'echo',
      description: 'Return a deterministic result.',
      parameters: {},
      execute: () => Promise.resolve([{ type: 'text', text: 'tool result' }]),
    }))
    script.push([
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: 'look' },
      { type: 'block-end', index: 0, block: { type: 'text', text: 'look' } },
      { type: 'block-start', index: 1, blockType: 'tool-call' },
      { type: 'tool-call-delta', index: 1, id: ToolCallId('call-1'), name: 'echo', argumentsDelta: '{}' },
      { type: 'block-end', index: 1, block: { type: 'tool-call', id: ToolCallId('call-1'), name: 'echo', arguments: '{}' } },
      { type: 'finish', reason: { kind: 'tool-calls' } },
    ])
    script.push([
      { type: 'block-start', index: 0, blockType: 'image' },
      { type: 'block-end', index: 0, block: { type: 'image', attachment: ref } },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
    const sessionId = await newSession(harness)

    await harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })
    expect(chunkTexts(harness, 'agent_message_chunk')).toEqual(['look'])
    expect(harness.updates.filter(update => (
      update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'image'
    ))).toEqual([
      expect.objectContaining({ content: { type: 'image', data: 'AQ==', mimeType: 'image/png' } }),
    ])
  })

  it('dedupes each turn independently', async () => {
    harness = await makeBridgeHarness({ script: [textResponse('same'), textResponse('same')] })
    const sessionId = await newSession(harness)
    await harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'one' }] })
    await harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'two' }] })
    expect(chunkTexts(harness, 'agent_message_chunk').join('')).toBe('samesame')
  })

  it('falls back to the committed message when an adapter publishes no deltas', async () => {
    const script = [[
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'quiet thought' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'no deltas' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]] satisfies StreamChunk[][]
    harness = await makeBridgeHarness({ script })
    const sessionId = await newSession(harness)

    await harness.client.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })
    expect(chunkTexts(harness, 'agent_thought_chunk')).toEqual(['quiet thought'])
    expect(harness.updates.filter(update => update.sessionUpdate === 'agent_message_chunk')).toEqual([
      expect.objectContaining({ content: { type: 'text', text: 'no deltas' } }),
    ])
  })
})
