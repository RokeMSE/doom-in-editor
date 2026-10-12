# DOOM in Editor

A VS Code extension that plays DOOM inside whatever text file you have open. The game is drawn as coloured braille characters written into a block of lines in the file itself, and DOOM's status bar and menu appear in a terminal tab.

Your code is cached before the game starts and put back when it ends. See [Your file is safe, with these exceptions](#your-file-is-safe-with-these-exceptions).

This is an experimental novelty project. It has been run on Windows 11 with VS Code 1.138 only.

## How it works

- **Engine:** [doomgeneric](https://github.com/ozkl/doomgeneric) compiled to WebAssembly with Emscripten, running inside the extension host. There is no webview.
- **Game view:** each 320x200 frame is split in two. The top 168 rows (the 3D view) are scaled down, converted to braille (2x4 dots per character) and written over a block of lines in the active file. Brightness becomes dot density; colour is applied per character with decorations from a 16-colour palette.
- **Status bar:** the bottom 32 rows of the frame are drawn in a terminal tab named "DOOM" using 24-bit colour half-block characters.
- **Menu:** DOOM's menu lettering is unreadable as braille, so the open menu is also printed as text under the status bar in the terminal.
- **Input:** the editor reports that a key was typed but never that it was released, so the extension turns typing and key auto-repeat into press and release pairs.

## Requirements

- VS Code 1.80 or later
- Node.js and npm
- git
- The [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html), to compile the engine (about 2 GB installed)

## Build

1. Install the JavaScript dependencies:

   ```
   npm install
   ```

2. Get the engine source:

   ```
   git clone --depth 1 https://github.com/ozkl/doomgeneric.git engine/doomgeneric
   ```

3. Get game data. Download `freedoom-0.13.0.zip` from the [Freedoom releases](https://github.com/freedoom/freedoom/releases) and unpack it so that this file exists:

   ```
   engine/wad/freedoom-0.13.0/freedoom1.wad
   ```

4. Install the Emscripten SDK. The build looks for it in the folder named by the `EMSDK` environment variable, or in `emsdk` in your home folder.

5. Compile the engine and bundle the extension:

   ```
   npm run build:engine
   npm run build
   ```

   The engine build writes `doom.js`, `doom.wasm` and a copy of the game data to `engine/out`. If that folder is missing, the extension shows a moving test pattern.

## Run

Start a VS Code window with the extension loaded:

```
code --extensionDevelopmentPath=<path to this folder>
```

Open any text file, then run **DOOM: Play in This File** from the Command Palette. The game takes over the lines starting at the top of the visible part of the file.

To stop, press Esc or run **DOOM: Stop and Restore File**. Switching to another editor tab or closing the file also stops the game.

## Controls

| Key | Action |
|---|---|
| W / S, or Up / Down | Move forward / back |
| A / D | Strafe left / right |
| Left / Right | Turn |
| Space or F | Fire |
| E | Use / open doors |
| 1–7 | Change weapon |
| M | Open or close DOOM's menu |
| Enter | Select in menus |
| Y / N | Answer prompts |
| Esc | Stop the game and restore the file |

While the game runs, clickable controls appear in the editor's title bar and in the status bar: turn, move, fire, use and menu. Each click is a short tap of that key.

The same keys work when the DOOM terminal tab has focus. There, Esc goes back in DOOM's menu and does not stop the game.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `doomInEditor.style` | `braille` | How the view is drawn. `blocks` uses solid quadrant characters with two colours per cell; it is experimental, runs at well under half the speed, and looks wrong if the editor font lacks those characters |
| `doomInEditor.rows` | 40 | How many lines of the file the game view covers |
| `doomInEditor.columns` | 127 | Maximum width of the game view in characters |
| `doomInEditor.wadPath` | empty | Path to your own game data file, such as `doom1.wad`. Empty uses the bundled Freedoom |
| `doomInEditor.tapMs` | 250 | How long one key press or button click holds the key, in milliseconds |
| `doomInEditor.repeatMs` | 120 | While a key is held, how long after the last auto-repeat it is released, in milliseconds |

## Your file is safe, with these exceptions

The game writes real text into the document, so the extension protects the original in several ways:

- **Cache and restore:** the block's original lines are cached when the game starts and written back when it stops. If the file was unmodified beforehand and is still the active tab, it is unmodified afterwards.
- **Checked writes:** the game never writes by line number alone. Before every frame it checks that the block still holds exactly what it last wrote. If anything else changed those lines or moved them (another extension, a formatter, an edit that slipped through), the game stops, finds its picture by content and puts the code back there. If the picture cannot be found intact, nothing is written and you are asked whether to restore the whole file or open the original in a new tab.
- **Save guard:** before every save, the original lines are put back, so game frames are not written to disk. After the save, the game takes the saved text as the new original (format-on-save may have changed it) and carries on.
- **Unguarded saves:** a save that skips the guard, such as Save without Formatting, is detected afterwards; the code is put back and the file saved again. The frame is on disk for a moment in between.
- **Save As and rename:** if the game's content ends up in another document, the picture is removed from that copy as well.
- **Crash recovery:** the cached lines are also kept in the extension's storage (in plain text) while a game runs. If a game ends without restoring, the next start detects the leftover picture and restores the code. The cached lines are only deleted once the file is known to be clean.
- **Blocked editing:** typing, paste, cut, undo, delete and similar shortcuts are intercepted while the game runs.

The exceptions:

- **Reload, quit or crash mid-game.** VS Code gives extensions no chance to edit files while shutting down, so closing or reloading the window during a game leaves the picture in the unsaved buffer, exactly like a crash. The code is restored the next time the window starts. With auto-save on, VS Code can write the leftover picture to disk before that happens. Stop the game with Esc before closing the window.
- **Tools that act on save.** If something rewrites the file based on its content during a save (for example an "organise imports on save" action), it may see the picture instead of your code. Avoid playing in files that another tool watches, formats aggressively or deploys on save.
- **Undo history.** Frames go through the editor's undo stack. After a game in a file that already had unsaved changes, Undo can bring a frame back; Redo or reverting the file removes it.

## Limitations

- **Coarse picture:** about 254x160 dots with one colour per character. Scenes are recognisable; fine detail is not.
- **Movement feel:** a tap moves you for `tapMs`, and holding a key stutters briefly before auto-repeat starts.
- **No sound and no mouse.**
- **Saved games are lost** when the game stops; the engine's file system lives in memory.
- **Esc does not pause.** It ends the game, and playing again starts from the title screen.
- **Short files:** the view is capped at the number of lines in the file.
- **Typing conflicts:** only one extension can intercept typing. With a Vim emulator installed, letter keys are unavailable; arrow keys and the buttons still work.
- **Text files only:** files that open in a non-text viewer, such as images, cannot be used.
- **No screen-melt transition:** it is compiled out because it would freeze the editor while it ran.
- **Language servers** re-parse the file on every frame, which costs CPU and can show error markers on the game block.

## Development

```
npm test           # unit tests (Node's built-in test runner; needs a Node version that runs TypeScript files directly; tested on Node 24)
npm run typecheck  # TypeScript check
npm run build      # bundle src/ into out/extension.js
```

There is also an end-to-end self-test that plays in a real file and checks that the file survives. It runs on activation when these environment variables are set, writes its results as JSON, then closes the window:

| Variable | Meaning |
|---|---|
| `DOOM_IN_EDITOR_SELFTEST` | Path of the file to play in. Use a copy, not a file you care about |
| `DOOM_IN_EDITOR_SELFTEST_OUT` | Where to write the results |
| `DOOM_IN_EDITOR_SOURCE` | Set to `pattern` to use the test pattern and run the file-safety checks (repeated saves, an outside edit, overlapping play and stop requests, a save that skips the guard, a simulated crash). Unset runs the real engine through the menu into a level |

### Layout

| Path | Purpose |
|---|---|
| `src/extension.ts` | Activation, commands, crash recovery on start |
| `src/session.ts` | One running game: the frame loop tying everything together |
| `src/engine.ts` | Loads the WebAssembly engine and exposes frames, keys and menu state |
| `src/frame.ts` | Frame splitting, scaling, braille and terminal conversion |
| `src/editorRenderer.ts` | Writes frames into the document; cache, restore and save guard |
| `src/hudTerminal.ts` | The DOOM terminal tab |
| `src/input.ts`, `src/keys.ts` | Keyboard capture, clickable controls, press/release emulation |
| `src/menu.ts` | Menu text for the terminal |
| `src/selftest.ts` | The end-to-end self-test |
| `engine/doomgeneric_vscode.c` | The engine's platform layer for the extension host |
| `engine/build.mjs` | Engine build script |
| `test/` | Unit tests |

## Licences

- This extension's code is GPL-2.0-or-later, to match the engine it links with.
- [doomgeneric](https://github.com/ozkl/doomgeneric) and the DOOM source it is based on are GPL-2.0.
- [Freedoom](https://freedoom.github.io/) is distributed under a BSD-style licence; see `COPYING.txt` in its archive.

The original DOOM game data is not included and is not free to redistribute.
