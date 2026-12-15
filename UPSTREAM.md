# Upstream provenance and local changes

`dsh-acp-live` vendors the source of `@deepseek-ai/dsh-acp` and adds live
assistant streaming on top. This file records exactly what was vendored and
what was changed so the delta can be re-derived and re-applied on each upstream
bump.

## Base

- Upstream package: `@deepseek-ai/dsh-acp`
- Version line: `0.2.2-rc.x` (`engines.node >= 24.9.0`)
- Source extracted read-only from DeepSeek Harness `HEAD`
  (`fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`, `dsh-v0.2.2-rc.1-811-gfcc0ad4621`)
- Vendored files (verbatim from upstream, then patched):
  - `src/index.ts`
  - `src/session.ts`
  - `src/updates.ts`
  - `src/content.ts`
  - `src/codec.ts`
  - `src/mcp.ts`
  - `src/model-control.ts`

`src/` is the whole public surface: the upstream plugin exports only
`name / inject / Config / apply`, so there is no separate runtime seam to keep.

## Local change set (live assistant streaming)

The diff is confined to three files plus tests. It is the same change that was
validated upstream as the "ACP live assistant streaming" patch.

### `src/index.ts`

Subscribe to the public `agent/assistant-stream` event and route each frame to
the bridge-owned session:

```ts
ctx.on('agent/assistant-stream', ({ agent, frame }) => {
  ownedRecord(agent)?.onAssistantStream(frame)
})
```

### `src/session.ts`

- New per-session bookkeeping:
  `streamPositions: Map<attemptId, { turn, step }>` and
  `streamedBlocks: Map<turn, Map<step, StreamedBlocks>>`.
- `onAssistantStream(frame)` publishes `agent_message_chunk` /
  `agent_thought_chunk` for each non-empty `text-delta` / `reasoning-delta`
  immediately (serialized on the same `outputTail` as committed projections),
  records that the block streamed, and clears the attempt position on `end`.
- `onSessionEvent` now claims the streamed record for a committed
  `assistant/message` step (`takeStreamedBlocks`) and prunes a turn on
  `turn/end` (`pruneStreamedTurn`).

### `src/updates.ts`

- Exports `StreamedBlocks { text, reasoning }`.
- `assistantUpdates(..., streamed?)` skips a committed reasoning/text block when
  the client already received it live, while still emitting images and
  `usage_update`. With no record it keeps the original committed-only behavior.

### Semantics preserved

- `inject: [acpAppStartup]` on the replacement row (stdout ownership and
  stdin-EOF shutdown are unchanged).
- Warm-start lifecycle is inherited verbatim from upstream: one long-lived
  `dsh --profile acp` process, multiple `session/prompt`, non-destructive
  `session/cancel`, `session/new|resume|close`, `session/list`, MCP mounts,
  config options, and `usage_update`.

### Accepted trade-offs (unchanged from upstream's decision)

- A failed or interrupted turn keeps the already-published visible prefix; the
  bridge cannot retract emitted ACP notifications.
- In mixed image+text messages, body text may reach the client before its
  image, because images are only projected at commit time.

## Re-syncing against a newer upstream

`scripts/sync-upstream.ts` fetches the matching upstream release (npm tarball
when it ships `src/`, otherwise the upstream git tag), diffs it against this
`src/`, and reports the delta. Re-apply the change set above on each new dsh
line and bump `engines.dsh` / peer ranges accordingly. Do not claim cross-line
compatibility from one build.
