// doomgeneric platform layer for the VS Code extension host.
// There is no window: JavaScript calls dg_tick(), reads the frame buffer and pushes key events.

#include <emscripten.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "doomgeneric.h"
#include "doomkeys.h"
#include "doomstat.h"
#include "doomtype.h"

#define KEYQUEUE_SIZE 64

static unsigned short s_KeyQueue[KEYQUEUE_SIZE];
static unsigned int s_KeyQueueWriteIndex = 0;
static unsigned int s_KeyQueueReadIndex = 0;

void DG_Init(void) {}

void DG_DrawFrame(void) {}

// The extension host is single-threaded, so the engine must never block it.
void DG_SleepMs(uint32_t ms) { (void)ms; }

uint32_t DG_GetTicksMs(void) { return (uint32_t)emscripten_get_now(); }

int DG_GetKey(int *pressed, unsigned char *key)
{
    if (s_KeyQueueReadIndex == s_KeyQueueWriteIndex)
        return 0;

    unsigned short keyData = s_KeyQueue[s_KeyQueueReadIndex];
    s_KeyQueueReadIndex = (s_KeyQueueReadIndex + 1) % KEYQUEUE_SIZE;
    *pressed = keyData >> 8;
    *key = keyData & 0xFF;
    return 1;
}

void DG_SetWindowTitle(const char *title) { (void)title; }

EMSCRIPTEN_KEEPALIVE
void dg_start(const char *iwad)
{
    static char *argv[3];
    argv[0] = "doom";
    argv[1] = "-iwad";
    argv[2] = strdup(iwad);
    doomgeneric_Create(3, argv);
}

EMSCRIPTEN_KEEPALIVE
void dg_tick(void)
{
    doomgeneric_Tick();
}

// The screen-melt transition runs as a blocking loop inside the engine, which would freeze the
// extension host for over a second. These replace f_wipe.c (left out of the build): the "wipe"
// reports that it finished at once, so the loop runs a single time and the new screen stays.
int wipe_StartScreen(int x, int y, int width, int height) { return 0; }
int wipe_EndScreen(int x, int y, int width, int height) { return 0; }
int wipe_ScreenWipe(int wipeno, int x, int y, int width, int height, int ticks) { return 1; }

EMSCRIPTEN_KEEPALIVE
void dg_push_key(int pressed, int key)
{
    unsigned int next = (s_KeyQueueWriteIndex + 1) % KEYQUEUE_SIZE;
    // Full: drop this event instead of wrapping, which would discard the whole queue.
    if (next == s_KeyQueueReadIndex)
        return;
    s_KeyQueue[s_KeyQueueWriteIndex] = (unsigned short)(((pressed ? 1 : 0) << 8) | (key & 0xFF));
    s_KeyQueueWriteIndex = next;
}

EMSCRIPTEN_KEEPALIVE
uint8_t *dg_screen(void) { return (uint8_t *)DG_ScreenBuffer; }

// The menu's data lives in m_menu.c and is not declared in any header, so mirror its layout here.
typedef struct
{
    short status;
    char name[10];
    void (*routine)(int choice);
    char alphaKey;
} dg_menuitem_t;

typedef struct dg_menu_s
{
    short numitems;
    struct dg_menu_s *prevMenu;
    dg_menuitem_t *menuitems;
    void (*routine)();
    short x;
    short y;
    short lastOn;
} dg_menu_t;

extern boolean menuactive;
extern short itemOn;
extern dg_menu_t *currentMenu;
extern int messageToPrint;
extern char *messageString;

// Describes the open menu as text so it can be printed in the terminal, or returns NULL when no
// menu is open. A prompt is "!<text>"; a menu is "<selected index>" then one "<status>:<name>"
// line per item, where name is the item's graphic lump (for example M_NGAME).
EMSCRIPTEN_KEEPALIVE
const char *dg_menu(void)
{
    static char buffer[1024];
    int length, i;

    if (!menuactive)
        return NULL;
    if (messageToPrint)
    {
        snprintf(buffer, sizeof(buffer), "!%s", messageString);
        return buffer;
    }
    length = snprintf(buffer, sizeof(buffer), "%d", itemOn);
    for (i = 0; i < currentMenu->numitems && length < (int)sizeof(buffer); i++)
        length += snprintf(buffer + length, sizeof(buffer) - length, "\n%d:%.10s",
                           currentMenu->menuitems[i].status, currentMenu->menuitems[i].name);
    return buffer;
}
