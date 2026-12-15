# dsh-acp-live

Live assistant streaming for the DeepSeek Harness ACP server, packaged as a
drop-in `dsh` bundle.

The shipped `@deepseek-ai/dsh-acp` bridge only publishes *committed* assistant
messages and thoughts as `session/update` notifications: the client sees the
whole answer after the turn settles. `dsh-acp-live` subscribes to the public
`agent/assistant-stream` event and forwards `text-delta` / `reasoning-delta`
frames as they are generated, then suppresses the committed blocks that were
already streamed so text is never delivered twice. Tool calls, configuration,
images, and `usage_update` behavior are unchanged.

This is a source fork of `@deepseek-ai/dsh-acp` (MIT). It replaces the official
`acp` row through a bundle patch rather than modifying DeepSeek Harness.

## Requirements

- Node.js `>= 24.9.0`
- DeepSeek Harness `dsh` `0.2.2-rc.x` (this build targets the `0.2.2-rc.x`
  line; `engines.dsh` is locked to it)

> Upgrading to a `0.3.0-rc.x` line requires a separate build. The `0.3.0-rc.x`
> packages declare `engines.node` `^24.22.3 || >=26.13.1`, which **does not
> include Node 25**. Align Node before switching lines; one build is not
> claimed to work across both lines.

## Install

`dsh plugin add` installs the package but does **not** select it as a bundle.
You must select it afterwards or the plugin will not load.

```sh
# 1. install into the ACP profile
dsh plugin --profile acp add dsh-acp-live

# 2. select the bundle (pick one)
#    a) Web UI → Plugins → enable "dsh-acp-live"; or
#    b) edit ~/.dsh/profiles/acp/package.json and append "dsh-acp-live"
#       to dsh.profile.bundles

# 3. confirm the patch applied: the `acp` row is disabled and an
#    `acp-stream` row appears
dsh --profile acp --dump-config
```

The `acp` profile disables HMR, so restart any running `dsh --profile acp`
process (and, for AgentDock, the daemon and its warm pool) after installing or
upgrading.

### Only install into an ACP-backed profile

The bundle patch assumes an existing `acp` row provided by
`@deepseek-ai/dsh-acp-app`. Installing it into `web`, `headless`, or any profile
that does not compose the ACP app prints a "patch names an entry that does not
exist" warning on stderr and inserts a second, unintended ACP server. Keep it in
the `acp` profile (or a custom profile that includes `@deepseek-ai/dsh-acp-app`).

### Manual `--patch` (no npm install)

Point a `--patch` overlay at an absolute path instead of selecting a bundle:

```yaml
# overlay.yml
- id: acp
  name: '@deepseek-ai/dsh-acp'
  disabled: true
- insert:
    - id: acp-stream
      name: /absolute/path/to/dsh-acp-live/lib/index.js
      inject: [acpAppStartup]
```

```sh
dsh --profile acp --patch overlay.yml
```

## Default route

The inserted row defaults to `provider: deepseek-official` and
`model: deepseek-v4-flash`, matching the shipped ACP app. To change the default,
target the `acp-stream` row in your own overlay (not `acp`, which is disabled).
Per-session `session/set_config_option` still overrides it at runtime.

## How it works

The bundle ships a `cordis.patch.yml` declared as `dsh.bundle.patch`. When the
package is selected in `dsh.profile.bundles`, that patch is applied after the
`@deepseek-ai/dsh-acp-app` layer: it disables the official `acp` row and inserts
`acp-stream`, which is this package's server. The replacement keeps
`inject: [acpAppStartup]`, so stdout ownership and stdin-EOF shutdown are
identical to the shipped row. See `UPSTREAM.md` for the exact vendored base and
the streaming change set.

Trade-offs are the same as upstream's streaming design: a failed or interrupted
turn keeps its already-published visible prefix (an ACP notification cannot be
retracted), and in mixed image+text messages the body text may arrive before
its image.

## Development

```sh
pnpm install
pnpm run typecheck   # tsc --noEmit
pnpm test            # keyless: real ACP transport + real agent loop + scripted LLM
pnpm run build       # tsdown → lib/index.js + lib/index.d.ts
npm pack             # inspect the published file set
pnpm run sync-upstream  # diff vendored src against the upstream release
```

## License

MIT. Derived from `@deepseek-ai/dsh-acp`; see `LICENSE` and `NOTICE`.
