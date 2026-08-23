# Releasing

How this extension gets from a green `main` to something people can install.
Written down because three of the steps below were found by trying, not by
reading — and because the order across four repositories matters.

## The dependency chain

The extension is the last link in it, and the whole chain moves together:

```
@emailens/engine ──▶ @emailens/cli
                 ├──▶ @emailens/mcp
                 └──▶ this extension (bundled, not a runtime dependency)
```

The engine has to be on npm before anything downstream can install, let alone
release. `bun install` here fails outright on an unpublished version — it does
not fall back the way a stale `node_modules` quietly does — so if the engine
version in `package.json` is ahead of npm, the first thing to do is publish the
engine or link a local checkout.

| Package | Where its version lives |
|---|---|
| `@emailens/engine` | its own `package.json`, published to npm |
| `@emailens/cli` | depends on `^engine`; regenerate `bun.lock` after an engine release |
| `@emailens/mcp` | same |
| this extension | depends on `^engine`; bundled at build time, so `dependencies` do not ship |

After an engine release, run `bun install` in **cli**, **mcp** and here, and run
each suite. A lockfile pinning an older engine is how three tests came to assert
facts the engine had already changed — 15 email clients when there were 21, and
an Outlook end-of-support date Microsoft had since moved.

## Before packaging

```bash
bun install
bun run typecheck
bun test src/__tests__          # the vscode-free core, and the real MJML
xvfb-run -a bun run test:integration   # a real VS Code; drop xvfb-run if you have a display
bun run build
```

The integration suite is not optional for a release. It is the only thing that
loads the actual bundle, and the first time it ran it failed everything because
the bundle threw on load — `css-tree`'s ESM build calls
`createRequire(import.meta.url)`, which is `undefined` once bundled to CommonJS.
The unit tests import the sources directly and never see the bundle, so nothing
else in the project can catch that class of failure. It would have shipped as
"the extension does nothing".

## Packaging

```bash
bun run package     # bunx @vscode/vsce package --no-dependencies
```

Expect a **~750 KB, 11-file** VSIX. If it is much larger, something in
`.vscodeignore` has stopped matching — `.vscode-test/` alone is 1.4 GB of
downloaded VS Code, and it is the entry that turns a publishable package into an
impossible one.

Check what went in before publishing anything:

```bash
unzip -l emailens-*.vsix
```

Three things the Marketplace enforces that are easy to trip over, all found by
running `vsce package` rather than by reading its documentation:

- **No SVGs in `README.md`.** The wordmark is `docs/wordmark-*.png` for this
  reason; the SVGs stay in the repo for the GitHub page and are excluded from
  the package. Regenerate the PNGs from the SVGs if the mark ever changes.
- **`--no-dependencies`** is required. The bundle inlines everything, so there
  is no runtime dependency tree to walk, and without the flag `vsce` tries to
  and objects to a workspace it does not understand.
- `vscode:prepublish` runs `build.mjs --minify` automatically. Do not hand-build
  first and assume that is what ships.

Install the VSIX locally and use it on a real email before publishing:

```bash
code --install-extension emailens-0.1.0.vsix
```

Tests prove the mechanics — that diagnostics land on the right characters, that
a lightbulb produces an edit that repairs the file. They cannot tell you whether
forty squiggles on a real campaign is useful or overwhelming, whether the
preview reads correctly at your window size, or whether the hover says something
worth reading.

[docs/MANUAL-TESTING.md](./docs/MANUAL-TESTING.md) is that pass, written down so
it is the same pass every time. Press <kbd>F5</kbd>, work through it, then use
the packaged extension on an email you actually care about.

## Publishing

Needs a Marketplace publisher named `emailens` and a personal access token from
the Azure DevOps organisation backing it. That paperwork is a long pole and is
worth starting before the code is ready, not after.

```bash
bunx @vscode/vsce login emailens
bun run publish:marketplace
```

Then [Open VSX](https://open-vsx.org), separately — it is what VSCodium,
Cursor, Gitpod and the other non-Microsoft builds install from, and it is a
different account and a different token:

```bash
bunx ovsx publish emailens-0.1.0.vsix -p <token>
```

Afterwards: tag the release, and check the Marketplace page renders — the
README is re-rendered there and the image paths resolve against the raw GitHub
URL, not the package.

## Version numbers

The convention across these repos: **patch for additive, minor when existing
output moves.** Engine 0.10.1 shipped a whole new analyzer as a patch because
nothing already reported changed; 0.10.0 was a minor because warning counts did.

For this extension, "output" means what appears in the Problems panel. A new
check is a patch. Changing which findings appear, or where they anchor, is a
minor — someone has CI counting them.

The Marketplace has no prerelease channel in the npm sense. `vsce publish
--pre-release` exists and is a separate track users opt into; a `0.x` version is
not automatically treated as one.
