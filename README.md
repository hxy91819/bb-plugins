# Third-party plugins for bb

[The collection manifest](.bb/plugins.json) lists the plugins available from this repository. Each plugin owns its dependencies, settings and storage. See the [bb feature index](https://github.com/invclaw/bb/blob/main/docs/feature-index.md) for features shipped with bb.

## Install

If an older bb installation loads plugins from this checkout, read the [upgrade instructions](docs/migration.md) before updating the checkout.

```sh
bb plugin install git:https://github.com/hxy91819/bb-plugins.git@main --plugin acp-profile-icons
```

Choose a name from the manifest. See the plugin's own README for setup and permissions. The [AGY launch helper](tools/agy-launch/README.md) is a build dependency with a separate lockfile.

## Verify

Use Node 24 and a new directory for the [pinned runtime](bb-runtime.json). Run verification in the host's resource isolation scope.

```sh
npm ci --ignore-scripts
export BB_PLUGINS_RUNTIME_DIR="$(node scripts/fetch-runtime.mjs /path/to/new-directory)"
node scripts/verify.mjs ci
plugins/team/node_modules/.bin/playwright install chromium webkit
node scripts/runtime-toolchain.mjs npm run lint
node scripts/runtime-toolchain.mjs npm run typecheck
node scripts/runtime-toolchain.mjs npm test
node scripts/runtime-toolchain.mjs npm run build
node scripts/runtime-toolchain.mjs npm run test:migration
```

## Browser performance

Benchmark the sidebar and composer included in each bb release. The isolated fixture starts a local server and host with synthetic threads and no model requests. Run `npm run --silent benchmark:browser -- "$BB_052_DIR" both 3` for Chromium and WebKit touch emulation. This does not exercise a physical iPad keyboard.

For a trend comparison, use a clean checkout, authenticated GitHub CLI, Node 24.15+, Chromium, tar and sha256sum on Linux x64. Run `npm run --silent benchmark:trend -- "$A" "$B"` with two release tags. The runner checks package hashes and revisions, samples A/A noise and then compares both releases in alternating order. It measures switching, editing, sidebar requests, heap usage and idle rendering. Only comparable fixtures contribute to history. Reports live in `~/.local/state/bb-perf-trend/`.

The scheduled `node scripts/browser-trend.mjs --weekly` command selects the latest two published releases and reports regressions to [invclaw/bb#33](https://github.com/invclaw/bb/issues/33). Manual comparisons do not post comments.
