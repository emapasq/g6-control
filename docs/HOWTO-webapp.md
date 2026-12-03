# How to: use the web app

A step-by-step guide for first-time users. You do not need to know Docker, MIDI or programming.
For the full feature list see [`webapp/README.md`](../webapp/README.md).

**Time needed:** about 10 minutes, or 2 with the quick way below.

> **Quick way (nothing to install):** connect the G6 (step 1), then open **<https://emapasq.github.io/zoom-g6-control/>** in Chrome or Edge, click
> **Connect** and allow access to MIDI devices when the browser asks. Steps 2 and 3 are only for running the page on
> your own computer instead (for example to use it offline or to change the code).

## What you need

- A Zoom G6 with **firmware 2.00** (the only version tested), and a USB cable that carries data (some charging-only
  cables do not).
- A Mac or PC with **Google Chrome** (or Microsoft Edge). Safari does not support Web MIDI.
- Nothing else is required. Docker is optional (see step 3).

## 1. Connect the G6

1. Plug the G6 into the computer with the USB cable and switch it on.
2. Close Zoom Guitar Lab if it is open (on a Mac it can stay open, but for a first test it is easier without it).
3. **On Windows** (not tested yet): if Windows does not see the G6, install the *G6 ASIO Driver* from the G6 support
   page on zoomcorp.com. Windows usually lets **only one program at a time** use a MIDI port: Guitar Lab must be closed, and
   the web app and the MCP server cannot be connected at the same time.

## 2. Download the project

Either:

- on the GitHub page, click **Code → Download ZIP** and unzip it (you get a folder called `zoom-g6-control-main`), or
- in a terminal: `git clone https://github.com/emapasq/zoom-g6-control.git`

The commands below assume you are in the project folder. On a Mac: open **Terminal**, type `cd ` (with a space),
drag the project folder into the Terminal window, and press Enter.

## 3. Start the page

The web app is a set of static files that must be served from `localhost` (Chrome only allows MIDI on
`localhost` or HTTPS pages; opening `index.html` directly with a double click does **not** work).
Choose **one** option.

### Option A — Python (no install on most Macs)

```bash
cd webapp/public
python3 -m http.server 8616 --bind 127.0.0.1
```

Leave this Terminal window open while you use the page; press `Ctrl+C` to stop it.
If macOS asks to install the *command line developer tools*, accept and run the command again.
On Windows, use `py -m http.server 8616 --bind 127.0.0.1` (install Python from python.org if needed).

### Option B — Docker

If you already use Docker (Docker Desktop must be running):

```bash
cd webapp
docker compose up -d
```

It keeps running in the background and restarts with Docker. Stop it with `docker compose down`.

## 4. Open the page and connect

1. In Chrome, open <http://localhost:8616>.
2. Click **Connect**.
3. Chrome asks whether the page may *control and reprogram your MIDI devices*: click **Allow**.
   (This permission is needed for SysEx, the messages the G6 understands.)
4. The status changes to **Connected** and the active patch name appears.

From now on the page connects by itself when you open it.

## 5. First test

- Press **→** (or the next-patch button): the G6 changes patch, and the boxes under the name show its effects.
- Click an effect box: the effect switches off (outlined box) or on (filled box, lit dot), as on the G6. The page
  never saves the patch.
- Click **✎ Edit** next to the patch name to change the chain: drag boxes, add or replace effects, then *Save to
  slot*. A slot that already holds a patch is replaced only if you tick *overwrite*, and its backup `.zptc` is
  downloaded first.
- Click **✎** on an effect box: its parameters open below. Move a slider and release it: the G6 changes the value.
  The first time the G6 shows *PC Mode* for a few seconds while the page reads the effect list.
- In **Rhythm**, type a BPM, press Enter, then **Start**: the drum machine plays. **Stop** stops it.
- **Load patch list** reads the 240 patch names. The G6 shows *PC Mode* for a few seconds: this is normal.

The page cannot read whether the drum machine is playing, so it shows the playback state as *unknown*.

## Troubleshooting

| Problem | What to do |
|---|---|
| The page is blank or nothing happens on **Connect** | Make sure the address is `http://localhost:8616` and not a `file://…` path. Use Chrome or Edge. |
| *G6 not found* | Is the G6 switched on? Try another USB cable or port. Unplug and replug, then click **Connect** again. On Windows, install the Zoom G6 driver from zoom.co.jp if the device does not appear. |
| No permission prompt, or you clicked **Block** | Click the icon left of the address bar → **Site settings** → **MIDI devices** → **Allow**, then reload. |
| *Address already in use* when starting | Another program uses port 8616. Use another number (e.g. `8617`) in the command and in the address. |
| Docker: *Cannot connect to the Docker daemon* | Start Docker Desktop and run the command again, or use Option A. |
| Commands seem to go to the wrong place | Avoid sending from Guitar Lab, the MCP server and the page at the same moment. |

Before using the Looper and WAV loading, read the safety notes in [`webapp/README.md`](../webapp/README.md#features):
those actions ask for explicit confirmations on purpose.
