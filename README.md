# SillyTavern CYOA Buttons

Turns the choices at the end of the latest assistant reply into tappable buttons. The choices are read from the text already in the chat, so there is **no extra model call to make them**. Tapping one runs a single impersonation for `{{user}}`.

## What it reads

- A trailing `[CHOICES] ... [/CHOICES]` block (numbered, bulleted or one choice per line).
- A trailing numbered list (`1.` `2.` `3.`, `1)` or `1️⃣`), at least two items starting at 1. Emojis, guillemets and `***` dividers are fine.

A list with story text after it is ignored.

## Install

This repository is private, so the installer needs a token.

1. On GitHub, create a **fine-grained personal access token** for this repository only, with **Contents: Read-only**.
2. In SillyTavern: **Extensions** (stacked blocks icon) → **Install Extension**, and paste
   `https://x-access-token:YOUR_TOKEN@github.com/joaan-fushi/SillyTavern-CYOA-Buttons`
3. Reload the page.

The token is stored in the installed folder's `.git/config` on the SillyTavern server. Anyone with access to that server's files can read it, which is why it should be read-only and limited to this repository. Updates use the same token, so reinstall after it expires.

### TauriTavern

TauriTavern does not accept Git URLs that contain credentials, so it cannot install a private repository. Either:

- copy this folder to `data/default-user/extensions/SillyTavern-CYOA-Buttons/` (on desktop, then use LAN Sync or TT-Sync to get it to your phone), or
- make the repository public and install with the plain URL.

A copied folder does not auto-update.

## Settings

**Extensions → CYOA Buttons**

| Setting | Default | Meaning |
| --- | --- | --- |
| Enabled | on | |
| Auto-send | off | Off: the generated turn waits in the message box (one model call). On: it is sent, and the character replies as usual (impersonation + reply). |
| Hide raw block | on | Display only. The saved message is never changed. |
| Placement | inside reply | Inside the reply, a bar above the message box, or both. The bar sits outside the Quick Reply bar. |
| Impersonation directive | built in | `{{choice}}` is replaced by the tapped text. Sent along with your preset's impersonation prompt. |
| Run a Quick Reply instead | off | See below. |

## Presets (MLRPE and similar)

Your preset's narration and choice modules are also sent during impersonation. If your turn comes back empty, narrates as the character, or ends in another list:

1. **Exclude the modules from impersonation.** In the Chat Completion Prompt Manager, edit `module_4` (`ADVENTURE_BRANCHING`) and set **Triggers** to Normal, Continue, Swipe and Regenerate (leave Impersonate unselected). Do the same for `module_5` (`STRICT_NARRATION_MODULE`). This keeps them in `prompt_order` for normal replies.
2. **Override the impersonation prompt** (Utility Prompts → Impersonation prompt):

   > Write the next message as {{user}} only. Narration-only and choice-list rules do not apply to this message. Write {{user}}'s actions and dialogue in {{user}}'s established style. Do not write for {{char}} and do not list choices.

3. If `FORMAT_RULES` forces emoji prefixes or guillemets on every message and you don't want them on your turns, say so in the directive.
4. With Claude models, check that **Assistant impersonation prefill** doesn't contain narrator formatting.

**Double lists:** keep only one source of choices. If `module_4` prints the list, don't also ask for `[CHOICES]` in a character card, lorebook or author's note. If both appear, only the last block becomes buttons.

## Optional Quick Reply hook

1. Enable the Quick Reply extension and create a set, for example `CYOA`, with a reply labelled `go`:

   ```
   /impersonate await=true Act on this choice as {{user}}: {{arg::choice}}
   ```

2. In the settings, tick **Run a Quick Reply instead**, then enter the set and label.

`{{arg::directive}}` holds your full directive. Keep `await=true`, or the buttons unlock before the text exists. Auto-send only applies to text the script leaves in the message box.

## Troubleshooting

**See the console.** Every message starts with `[CYOA Buttons]`, and a working load logs `Loaded {...}`.

- Android Chrome: enable USB debugging, plug into a computer, open `chrome://inspect`.
- iPhone Safari: Settings → Safari → Advanced → Web Inspector, then Safari's Develop menu on a Mac.
- Without a computer: open the same server in a desktop browser.

| Symptom | Check |
| --- | --- |
| No buttons | Is the list the very end of the latest assistant reply? Is the extension enabled in Manage Extensions? |
| Buttons missing after a swipe or chat switch | They redraw when the reply finishes. Reload once; if they stay missing, check the console. |
| Raw list still showing | A translation or another extension that sets display text takes priority. |
| Tap does nothing | Is the API connected? Is another reply still generating? |
| "No text was generated" | Try `/impersonate` by hand. If that fails too, the problem is the preset or API. |
| Old version after updating | Manage Extensions → update, then reload the page. |

## Development

`parser.js` has no SillyTavern dependencies.

Tested on SillyTavern 1.20.2 with a mock model in a phone-sized Chromium window. TauriTavern 2.5.1 support was written against its source: the chat-virtualization hook was checked against its content and registration modules, but the app itself has not been run.
