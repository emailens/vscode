# Manual testing

The tests prove the mechanics: that diagnostics land on the right characters,
that a lightbulb produces an edit that repairs the file, that the bundle loads
in a real editor. 146 unit and 44 integration tests, on every push.

None of them can tell you whether forty squiggles on a real campaign is useful
or overwhelming, whether the preview reads correctly at your window size, or
whether a hover says something worth reading. That is what this is for, and it
is the last thing between a green build and the Marketplace.

## Start

```bash
bun install
cd samples && bun install && cd ..   # MJML, for welcome.mjml
```

Press <kbd>F5</kbd> — **Run Extension**. A second window opens with `samples/`
as its folder and the extension loaded from source. Edits rebuild on save;
<kbd>Ctrl/Cmd+R</kbd> in that window reloads them.

`samples/README.md` says what each file is there to show.

## The pass

Not a script to execute — a list of things to look at and form an opinion
about. Anything that makes you hesitate is worth an issue.

### Linting

- [ ] Open `receipt.html`. Squiggles appear within a second of the window
      settling. **Is the volume useful or is it noise?** Twenty-two findings on
      one email is the honest count; whether it reads as help or as a wall is
      the question.
- [ ] Every underline sits on the characters that caused it — not on the whole
      `style="…"` attribute, not on the whole line.
- [ ] Type into a declaration. Findings follow as you type without the editor
      stuttering.
- [ ] Messages read like something a person wrote. Look for jargon that assumes
      you already know why Outlook is different.
- [ ] Click a rule code in the Problems panel. It opens that feature's caniemail
      page. Rules that are ours (`insecure-link`) have no link, and should not
      look broken for it.

### Preview

- [ ] `Emailens: Open Preview to the Side`. **Does it read correctly at your
      window size?** Split roughly in half is the normal case.
- [ ] Switch clients from the dropdown. Outlook Classic should look visibly
      different from Apple Mail — that difference is the product.
- [ ] Toggle the client's dark mode.
- [ ] Type in the editor. The preview keeps up and does not lose your scroll
      position.
- [ ] Images do not load, and the reason is discoverable rather than looking
      like a bug.

### Quick Fixes and ignoring

- [ ] Lightbulb on the `http://` link → **Use https://**. Apply it; the finding
      goes.
- [ ] `Emailens: Fix All Problems`. Several repairs land at once and nothing
      unrelated moves. Run it a second time — nothing should change.
- [ ] **Ignore … on this line** on any finding. The comment it writes is an
      HTML comment in the markup and a CSS comment inside `<style>`, and the
      finding is gone on the next lint.
- [ ] Delete the comment. The finding comes back.

### Split across files

- [ ] Open `campaign.html`, then `styles.css`. The stylesheet's findings are
      **in the stylesheet**, and each says which email pulled it in.
- [ ] Edit `styles.css`. The email re-lints.
- [ ] Open `partial.html`. No complaints about a missing `<head>`, a missing
      unsubscribe link, or a subject line — it is a fragment. The
      `border-radius` and the `http://` link are still reported.

### MJML

- [ ] Open `welcome.mjml`. It compiles and lints; MJML's own complaint about
      `1rem` is on the line the attribute is on.
- [ ] Hover a property, and use a lightbulb. Both work here, not just in HTML.
- [ ] `Emailens: Open Preview to the Side` renders the compiled output.
- [ ] Temporarily move `samples/node_modules/mjml` aside. One diagnostic names
      the package and the command for **your** package manager — not silence,
      and not a wall of findings against markup nobody compiled.

### Project config

- [ ] `samples/.emailensrc` promotes `insecure-link` to an error and switches
      `letter-spacing` off. Confirm both in the Problems panel, then edit the
      file and watch the panel follow.
- [ ] Break it — `"insecure-link": "eror"`. The Emailens output channel names
      the bad value, and the rule stays on.

### The unglamorous ones

- [ ] `Emailens: Show Full Report` — per-client scores, and a count of what the
      file suppressed.
- [ ] Status bar shows the worst-scoring client and opens the report.
- [ ] **Run Extension (no folder)** — a single loose file still lints. An
      `.mjml` file says it needs a folder rather than failing silently.
- [ ] Restricted Mode: reopen `samples/` untrusted. HTML lints; the MJML file
      says why it will not compile until you trust the folder.
- [ ] Close every editor. No diagnostics are left behind in the Problems panel.

## Then

Install the packaged extension and use it on an email you actually care about,
which is the only test that covers the question the whole thing exists to
answer.

```bash
bun run package
code --install-extension emailens-0.1.0.vsix
```
