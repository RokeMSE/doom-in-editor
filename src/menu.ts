// Turns the engine's description of its open menu (see dg_menu in engine/doomgeneric_vscode.c)
// into lines of text for the terminal. Pure, so it can be unit tested.
import { KEY, keyForText } from './keys.ts';

// DOOM's menu items are pictures; these are the words on them, keyed by picture name.
const LABELS: Record<string, string> = {
  M_NGAME: 'New Game',
  M_OPTION: 'Options',
  M_LOADG: 'Load Game',
  M_SAVEG: 'Save Game',
  M_RDTHIS: 'Read This!',
  M_QUITG: 'Quit Game',
  M_EPI1: 'Episode 1',
  M_EPI2: 'Episode 2',
  M_EPI3: 'Episode 3',
  M_EPI4: 'Episode 4',
  M_JKILL: "I'm too young to die",
  M_ROUGH: 'Hey, not too rough',
  M_HURT: 'Hurt me plenty',
  M_ULTRA: 'Ultra-Violence',
  M_NMARE: 'Nightmare!',
  M_ENDGAM: 'End Game',
  M_MESSG: 'Messages',
  M_DETAIL: 'Graphic Detail',
  M_SCRNSZ: 'Screen Size',
  M_MSENS: 'Mouse Sensitivity',
  M_SVOL: 'Sound Volume',
  M_SFXVOL: 'Sound Volume',
  M_MUSVOL: 'Music Volume',
};

const BOLD = '\x1b[1;33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/** Text lines for an open menu or prompt. */
export function menuLines(raw: string): string[] {
  if (raw.startsWith('!')) {
    return ['', ...raw.slice(1).split('\n').map((line) => ` ${line}`)];
  }
  const [selected, ...items] = raw.split('\n');
  const lines = [''];
  items.forEach((item, index) => {
    const separator = item.indexOf(':');
    const status = Number(item.slice(0, separator));
    // Status -1 marks the slider drawn under the item above it; it is not selectable.
    if (status < 0) return;
    const name = item.slice(separator + 1);
    const label = LABELS[name] ?? (name || `Slot ${index + 1}`);
    lines.push(index === Number(selected) ? `${BOLD} > ${label}${RESET}` : `   ${label}`);
  });
  lines.push('', `${DIM} arrows: move   Enter: select   Esc: back${RESET}`);
  return lines;
}

const TERMINAL_KEYS: Record<string, number> = {
  '\x1b[A': KEY.up,
  '\x1b[B': KEY.down,
  '\x1b[C': KEY.right,
  '\x1b[D': KEY.left,
  '\r': KEY.enter,
  '\x1b': KEY.escape,
};

/** Maps what the terminal sends for a key press to a game key. */
export function keyForTerminalInput(data: string): number | undefined {
  return TERMINAL_KEYS[data] ?? (data.length === 1 ? keyForText(data) : undefined);
}
