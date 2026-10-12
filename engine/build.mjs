// Compiles doomgeneric to WebAssembly for Node (the VS Code extension host) and copies the game data.
//
// Needs:
//   engine/doomgeneric       git clone https://github.com/ozkl/doomgeneric
//   engine/wad/.../*.wad     e.g. freedoom1.wad from https://github.com/freedoom/freedoom/releases
//   the Emscripten SDK       location from $EMSDK, else ~/emsdk
//
// Usage: node engine/build.mjs
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = join(here, 'doomgeneric', 'doomgeneric');
const out = join(here, 'out');
const emsdk = process.env.EMSDK ?? join(homedir(), 'emsdk');
const wad = join(here, 'wad', 'freedoom-0.13.0', 'freedoom1.wad');

// Same list as doomgeneric's Makefile.emscripten, minus its SDL window and sound files, and minus
// f_wipe (the blocking screen melt), which doomgeneric_vscode.c replaces.
const engine =
  'dummy am_map doomdef doomstat dstrings d_event d_items d_iwad d_loop d_main d_mode d_net f_finale g_game hu_lib hu_stuff info i_cdmus i_endoom i_joystick i_scale i_sound i_system i_timer memio m_argv m_bbox m_cheat m_config m_controls m_fixed m_menu m_misc m_random p_ceilng p_doors p_enemy p_floor p_inter p_lights p_map p_maputl p_mobj p_plats p_pspr p_saveg p_setup p_sight p_spec p_switch p_telept p_tick p_user r_bsp r_data r_draw r_main r_plane r_segs r_sky r_things sha1 sounds statdump st_lib st_stuff s_sound tables v_video wi_stuff w_checksum w_file w_main w_wad z_zone w_file_stdc i_input i_video doomgeneric mus2mid'
    .split(' ')
    .map((name) => `${name}.c`);

const args = [
  ...engine,
  join('..', '..', 'doomgeneric_vscode.c'),
  '-I.',
  '-O2',
  '-w',
  '-Wno-error=implicit-function-declaration',
  '-Wno-error=implicit-int',
  '-Wno-error=int-conversion',
  '-Wno-error=incompatible-pointer-types',
  // 320x200 is DOOM's native picture; the extension scales it down further anyway.
  '-DDOOMGENERIC_RESX=320',
  '-DDOOMGENERIC_RESY=200',
  '--no-entry',
  '-sMODULARIZE=1',
  '-sEXPORT_NAME=createDoom',
  '-sENVIRONMENT=node',
  '-sALLOW_MEMORY_GROWTH=1',
  '-sFORCE_FILESYSTEM=1',
  '-sEXIT_RUNTIME=0',
  '-sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,stringToNewUTF8,UTF8ToString',
  '-o',
  join(out, 'doom.js'),
];

mkdirSync(out, { recursive: true });
// Run the compiler straight from the SDK folder, with the SDK's own config and Python, so nothing
// has to be on PATH.
const windows = process.platform === 'win32';
const emcc = join(emsdk, 'upstream', 'emscripten', windows ? 'emcc.exe' : 'emcc');
const env = { ...process.env, EMSDK: emsdk, EM_CONFIG: join(emsdk, '.emscripten') };
const pythonRoot = join(emsdk, 'python');
if (windows && existsSync(pythonRoot)) {
  const [version] = readdirSync(pythonRoot);
  if (version) env.EMSDK_PYTHON = join(pythonRoot, version, 'python.exe');
}
const result = spawnSync(emcc, args, { cwd: source, env, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

if (existsSync(wad)) copyFileSync(wad, join(out, 'freedoom1.wad'));
else console.warn(`No game data at ${wad}; set doomInEditor.wadPath to your own WAD.`);
console.log(`Built ${join(out, 'doom.js')}`);
