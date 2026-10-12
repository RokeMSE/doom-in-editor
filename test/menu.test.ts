import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyForTerminalInput, menuLines } from '../src/menu.ts';
import { KEY } from '../src/keys.ts';

const plain = (lines: string[]) => lines.map((line) => line.replace(/\x1b\[[0-9;]*m/g, ''));

test('menuLines lists the items by name and marks the selected one', () => {
  const lines = plain(menuLines('1\n1:M_NGAME\n1:M_OPTION\n1:M_QUITG'));
  assert.deepEqual(lines, ['', '   New Game', ' > Options', '   Quit Game', '', ' arrows: move   Enter: select   Esc: back']);
});

test('menuLines skips spacer rows without losing track of the selection', () => {
  // The sound menu has a slider row (status -1) under each volume item.
  const lines = plain(menuLines('2\n2:M_SFXVOL\n-1:\n2:M_MUSVOL\n-1:'));
  assert.deepEqual(lines.slice(1, 3), ['   Sound Volume', ' > Music Volume']);
});

test('menuLines falls back to the raw name or a slot number for unknown items', () => {
  const lines = plain(menuLines('0\n1:M_WEIRD\n1:'));
  assert.deepEqual(lines.slice(1, 3), [' > M_WEIRD', '   Slot 2']);
});

test('menuLines shows a prompt as its text', () => {
  const lines = plain(menuLines('!are you sure you want to\nquit this great game?\n\n(press y to quit)'));
  assert.deepEqual(lines, ['', ' are you sure you want to', ' quit this great game?', ' ', ' (press y to quit)']);
});

test('keyForTerminalInput understands arrows, Enter, Esc and letters', () => {
  assert.equal(keyForTerminalInput('\x1b[A'), KEY.up);
  assert.equal(keyForTerminalInput('\x1b[B'), KEY.down);
  assert.equal(keyForTerminalInput('\x1b[C'), KEY.right);
  assert.equal(keyForTerminalInput('\x1b[D'), KEY.left);
  assert.equal(keyForTerminalInput('\r'), KEY.enter);
  assert.equal(keyForTerminalInput('\x1b'), KEY.escape);
  assert.equal(keyForTerminalInput('y'), 'y'.charCodeAt(0));
  assert.equal(keyForTerminalInput('\x1b[5~'), undefined);
});
