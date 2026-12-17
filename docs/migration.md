# Upgrading from the external plugin collection

Check `bb updates app status` and `bb plugin list --json` before pulling a new revision into an installation that uses `path:` sources. Older hosts still load code from those directories. Keep the previous host and matching checkout available for rollback, and back up the stopped installation before upgrading.

Use [invclaw/bb](https://github.com/invclaw/bb/releases) with the [official successor migration](https://github.com/invclaw/bb/blob/main/apps/server/src/services/plugins/plugin-succession.json). The first consolidated release is `fork-v0.52.0-20261217.1`. Let bb transfer data before removing any predecessor. Verify the selected sidebar, ACP agents and settings, search and composer actions, and bookmarks. `todo` remains an optional independent plugin in this collection (`plugins/todo`); after upgrading to a bb release that no longer bundles `builtin:todo`, install `todo` from this collection to keep existing stored todo data in place. Use the built-in preview menu for file downloads. The optional ACP icon plugin now only supplies icons. Private DSH Auto Review is retired.

Once bb has taken over, verify that every active source resolves and each capability is registered once. Disable any remaining obsolete file opener after checking native downloads. Update this checkout only when no live installation or rollback still depends on the removed directories. Keep stored data intact. Old source revisions remain in Git history.

## Moving standalone third-party installations

For an existing standalone `team` or `acp-profile-icons` installation, build the destination plugin first. Run `node scripts/migrate-installed.mjs team acp-profile-icons` with only the names installed on the target. The script uses the current bb CLI target and keeps private recovery records under `~/.cache/bb-plugin-migration/`. Check enabled state, configuration and source after migration. Use the [collection manifest](../.bb/plugins.json) for new installations.
