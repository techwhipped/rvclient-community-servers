# rVclient Community & Private Servers

Host your own Rumbleverse server with rVclient, on **Windows** or **Linux**.

| | Private server | Community server |
|---|---|---|
| Who plays on it | You + your friends | Everyone in your region |
| Where it runs | Your own PC (or a server) | A VPS or dedicated server |
| How people join | Friends see it in their launcher (Tailscale or Radmin VPN on Windows) | Public matchmaking (after we approve it), tagged **Community** in the launcher |

## Get started
- **Windows:** download **`RVServer-Setup.zip`** from the [latest release](../../releases/latest), extract it anywhere, read `README.txt` inside, then double-click `Setup-RVServer.bat`. The same files are in the [`RVServer-Setup`](RVServer-Setup) folder of this repo.
- **Linux:** one command - see [Linux](#linux) below.

Using an AI agent (Claude Code, Codex, Cursor...)? Give it [`AI-AGENT-SETUP.md`](AI-AGENT-SETUP.md) - it checks your machine and walks you through setup.

On a home internet connection setup always makes a **private** server - public community servers need a VPS or dedicated server.

## Good to know
- You need **your own copy of Rumbleverse** - we never provide game files.
- You need the **rVclient launcher 1.7.48 or newer** to host; players need **1.7.82 or newer** to join during an attack.
- Your game is never changed - it keeps starting from the launcher, even while your server runs.
- Updates come by themselves; to remove a server, run `Uninstall-RVServer.bat` on Windows (or Remove in the launcher for a private server), or `rvmodes leave` on Linux.
- **Community servers:** open UDP **7777-7781** and **7877-7881** (warm spares) in your provider's firewall or router. Plan about **4 GB RAM per Battle Royale mode** on Windows (two servers each, about 2 GB per server with memory saving); on Linux each server needs about **2.7 GB** and a little CPU even when idle.
- **Protection:** every server is protected against flood attacks with no setup. If you want more, put your own
  [X4B](https://www.x4b.net) DDoS protection in front of your server, on Windows or Linux - see
  [Your own DDoS protection with X4B](#your-own-ddos-protection-with-x4b-windows-and-linux).

**Contents:** [Windows](#windows) · [Linux](#linux) · [Managing the server](#managing-the-server-on-linux) ·
[Memory sharing](#memory-sharing-between-modes-ksm) · [Ports](#ports) · [Removing a server](#removing-a-server) · [Problems](#problems) ·
[DDoS protection](#protection-against-flood-attacks)

---

## Windows

### What you need

- Windows 10/11 or Windows Server 2019+, 64-bit
- Your Rumbleverse game folder (setup finds the one your rVclient launcher uses) or the game zip
- RAM: about 3.5 to 4 GB for each mode you run (Playground alone is the lightest)
- Disk: about 15 GB if setup copies your game files, about 1 GB if it links them
- Private server: Tailscale or Radmin VPN on your PC and your friends' PCs, same network
- Community server: a VPS or dedicated server, with **UDP 7777-7781** open in your provider's firewall (and 7877-7881 if you choose the warm spare method)

### Steps

1. **Private server only:** in your rVclient launcher open **Server Status > My private servers >
   Set up a private server** and keep the code it shows (valid 30 minutes).
2. Download **`RVServer-Setup.zip`** from the [latest release](../../releases/latest) and extract it anywhere.
3. Double-click **`Setup-RVServer.bat`** and answer its questions:
   - which drive to put the server on (it suggests your game's drive)
   - your setup code (private) or your Discord name (community, so the admins can reach you)
   - copy or link your game files: **C** = copy (recommended), **L** = link (no extra space)
4. Accept the administrator prompt (firewall rules and optional auto-start).
5. Done.
   - **Private:** your server appears in your launcher under *My private servers*. Press **Join**.
     Friends on your Tailscale / Radmin network see it too. Use **Share...** to add friends by their rVclient name.
   - **Community:** it is registered and **waiting for approval**. Once approved it joins matchmaking by itself.

Optional: right-click **`Host-Check.ps1` > Run with PowerShell** first. It rates CPU, RAM, disk and network
and changes nothing.

Manage the server with the **rV Modes (server)** shortcut on your desktop:
- modes on/off, bots per match, barge countdown (gear button), restarts, review status and updates;
- **Custom matches** and **Servers per mode**: **Stop / Start / Restart** each custom-match server and each
  team-mode server. A server you stop stays stopped until you start it again;
- **DDoS protection**: the address players join (marked IN USE), every address on the machine (public,
  private network, Radmin VPN, Tailscale, IPv6) and the switch to your own X4B protection
  ([steps below](#your-own-ddos-protection-with-x4b-windows-and-linux)).

More details are in [`RVServer-Setup/README.txt`](RVServer-Setup/README.txt).

---

## Linux

Set `RV_WINE_SPLIT=on` when running the Linux installer or in the container service environment to give each game server its own Wine prefix. The default is `off`. Split prefixes use extra disk space, and servers use the shared prefix when an individual one is unavailable. Set the switch back to `off` and restart the container to return to shared Wine. With the switch off and the supervisor stopped, `rv wine-split clean` removes unused split prefixes.

The server runs in a container (Docker or Podman). The game server runs under Wine; the rVclient server
software inside it is the official one and updates itself exactly as on Windows. No Windows is needed.

Before every game start the container writes the engine config so the island loads once: the engine
starts on the small SheikEntry map with the battle royale mode, and Server.dll loads at 5 seconds
instead of 14. The game rewrites Engine.ini on exit, so the container writes the section again
before the next start. This also applies to the server pairs: each pair server has its own Wine
prefix, and the container writes the section in that prefix before every start of it.

### What you need

- A 64-bit (x86_64) Linux VPS or server
- **Podman** or **Docker** (see step 1)
- RAM: about 3 GB for one mode, about 2.5 GB for each further mode (1.8 GB with memory sharing)
- Disk: about 25 GB free
- A public IPv4 address; **UDP 7777-7781** reachable, or the ports you choose (see [Ports](#ports)), and the warm spare ports with the warm spare method (also in your provider's firewall, if it has one)
- Your Rumbleverse game zip (about 11 GB)

### Easiest way: from your own computer, onto a fresh VPS

[rvserver-oneclick](https://github.com/cmspam/rvserver-oneclick) sets up a whole VPS from your PC: a
Windows program (or a script for Linux, macOS and WSL) that installs Fedora CoreOS on a fresh Debian or
Ubuntu VPS, uploads your game zip and runs the installer below. You only need the VPS's root password or
SSH key, and your game zip. **It erases everything on the VPS.** It's MCha's tool, kept in his own repository.

### On a server you already have: the installer

The installer asks a few questions (each with a suggested answer you can accept with Enter), checks the
machine, and starts everything. Log in to your server and run these commands.

**1. Install Podman** (skip if you have Podman or Docker already):

```sh
# Debian / Ubuntu
sudo apt update && sudo apt install -y podman curl
# Fedora / RHEL / Rocky / Alma
sudo dnf install -y podman curl
```

**2. Put the game zip on the server.** From your own computer, for example:

```sh
scp Rumbleverse-client-z.zip root@YOUR-SERVER-IP:/root/
```

**3. Download and run the installer:**

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/techwhipped/rvclient-community-servers/main/linux/install.sh
sudo bash install.sh
```

It asks:

1. where your game zip is (it looks in the usual places first)
2. where to keep the server's files
3. **community or private** server
4. your **Discord name** (community) or your **setup code** (private, from the launcher:
   *Server Status > My private servers > Set up a private server*)
5. your **public IP** (detected for you, press Enter)
6. which **modes** to run (it suggests how many fit in your RAM)
7. which modes get **Zero Wait**, no waiting between matches, and which method it uses (see
   [Zero Wait](#zero-wait-no-waiting-between-matches-linux); about 2.5 GB more RAM per mode. The
   default method is server pairs; the warm spare method also needs the mode's spare port (by
   default the mode's port + 100) open to players. It suggests the modes that fit, empty for none,
   and both the method and the modes can be changed later on the web page)
8. whether to switch on **memory sharing** (recommended with more than one mode)
9. whether to turn on the **web admin page**

At the end it prints the web page address and the admin password. The server then unpacks the game,
registers itself and downloads the server kit. That usually takes **a few minutes** (longer on a slow
connection); it starts by itself afterwards. Run `sudo bash install.sh` again at any time to change these choices;
the server's registration and settings are kept.

### Without the installer: one command

Replace the zip path and the folder as needed, then paste:

```sh
sudo mkdir -p /srv/rvserver
sudo podman run -d --name rvserver --restart=unless-stopped --network host \
  -v /root/Rumbleverse-client-z.zip:/game.zip:ro,z \
  -v /srv/rvserver:/data:Z \
  ghcr.io/techwhipped/rvclient-community-servers:latest
sudo podman logs rvserver      # shows the admin password
```

(For Docker, write `docker` instead of `podman`. The `,z` and `:Z` let the container read the files on
SELinux systems such as Fedora or RHEL; elsewhere they are ignored.)

If your Linux kernel has ntsync, also add `--device /dev/ntsync` before the image name (see
[Faster thread synchronization](#faster-thread-synchronization-ntsync)).

Then open `http://YOUR-SERVER-IP:8080`, log in with that password, choose your own password, and fill in
the short setup form. It has the same questions as the installer.

To skip the form, add the answers to the command before the image name, for example
`-e RV_EDITION=community -e RV_CONTACT=your_discord_name -e RV_MODES=solo,playground`.

| Setting | Meaning |
|---|---|
| `RV_EDITION` | `community` or `private` |
| `RV_CONTACT` | community: your Discord name |
| `RV_SETUP_CODE` | private: setup code from the launcher |
| `RV_NAME` | server name |
| `RV_MODES` | any of `solo,playground,duos,trios,squads`, or `all` |
| `RV_COUNTS` | several servers of a mode, e.g. `solo=4` (solo-01 to solo-04, each on its own port; Linux; see [Ports](#ports)) |
| `RV_PORT_BASE` | first game port: every server gets the next one, in the order `solo,playground,duos,trios,squads` (Linux) |
| `RV_PORTS` | a port per mode or per server, e.g. `solo=8000,solo-02=8010`; wins over `RV_PORT_BASE` (Linux) |
| `RV_SPARE_OFFSET` | a warm spare is its server's port + this (100 by default; Linux) |
| `RV_SPARE_PORTS` | a warm spare port per mode or per server, e.g. `solo=9100` (Linux) |
| `RV_PUBLIC_IP` | address players connect to (detected if empty) |
| `RV_PUBLIC_IPS` | additional addresses players can connect to, comma separated (IPv4 or IPv6, up to 7 more) |
| `RV_REGION` | e.g. `ap-northeast-1` (measured by ping if empty) |
| `RV_KSM` | `on` = memory sharing between modes (see [Memory sharing](#memory-sharing-between-modes-ksm)) |
| `RV_WEBUI` | `off` = no web admin page (use the terminal menu) |
| `RV_WEBUI_PORT` | web page port (default `8080`) |
| `RV_WEBUI_BIND` | address of the web page (default `0.0.0.0`; `127.0.0.1` = only through an SSH tunnel) |
| `RV_KIT_AUTO_UPDATE` | `off` = do not install new server kits by itself (default `on`; see Updates below) |
| `RV_KIT_UPDATE_HOURS` | hours between server kit checks (default `0.25`, every 15 minutes) |
| `RV_IMAGE_AUTO_UPDATE` | `off` = do not check for a newer container image (default on) |
| `RV_IMAGE_UPDATE_HOURS` | hours between image checks (default `1`) |
| `RV_IMAGE_UPDATE_MAX_HOURS` | restart for a new image after this many hours even with players on (default `6`) |
| `RV_SWAP` | modes with Zero Wait at the first start, e.g. `solo,duos` (see [Zero Wait](#zero-wait-no-waiting-between-matches-linux)) |
| `RV_ZEROWAIT` | `pairs` (default) or `spare`: the Zero Wait method at the first start |
| `RV_ZEROWAIT_APPLY_MAX_MIN` | a method change waits this many minutes for every server to be empty (default `30`) |
| `RV_SWAP_UPLOAD_WAIT_SEC` | server pairs: wait this long after the last match report was queued for the upload confirmation (default `20`) |
| `RV_SWAP_ROUND_END_QUIET_SEC` | server pairs: swap this long after the round when no match reports are queued (default `6`) |
| `RV_BOOT_NICE` | `off` = game servers start at the normal CPU priority (default: lowest until joinable) |
| `RV_BOOT_WATCHDOG` | `off` = do not end a game server that froze or stopped making progress (default `on`) |
| `RV_BOOT_FROZEN_SEC` | a game server whose process is stopped this long is ended and started again (default `15`) |
| `RV_BOOT_STALL_SEC` | a start whose log gets no new lines for this long is ended and started again (default `150`) |
| `RV_RUN_STALL_SEC` | a joinable server whose game thread uses no CPU for this long is ended and started again (default `120`; `0` = off) |
| `RV_WARM_SPARE_MIN_FREE_MB` | free memory a Zero Wait spare needs to start (default 2500) |
| `RV_NODE_ID`, `RV_NODE_KEY` | move an existing registration to this machine |

### As a Podman Quadlet (starts at boot, updates itself)

The installer does this for you. To do it by hand, save this as `/etc/containers/systemd/rvserver.container`:

```ini
[Unit]
Description=Rumbleverse server
Wants=network-online.target
After=network-online.target

[Container]
ContainerName=rvserver
Image=ghcr.io/techwhipped/rvclient-community-servers:latest
Network=host
Volume=/root/Rumbleverse-client-z.zip:/game.zip:ro,z
Volume=/srv/rvserver:/data:Z
Pull=newer
# ntsync, if the kernel has it (see "Faster thread synchronization"):
#AddDevice=/dev/ntsync
# Memory sharing between modes (also switch KSM on, see "Memory sharing between modes"):
#AddCapability=SYS_RESOURCE
#Environment=RV_KSM=on
# Optional answers instead of the web setup form:
#Environment=RV_EDITION=community RV_CONTACT=your_discord_name RV_MODES=solo,playground

[Service]
Restart=always
TimeoutStartSec=900
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
```

Then:

```sh
sudo mkdir -p /srv/rvserver
sudo systemctl daemon-reload
sudo systemctl start rvserver
sudo journalctl -u rvserver | grep -A2 "admin password"  # the admin password
```

---

## Managing the server on Linux

### Web admin page

The same admin page as the rVclient team's, in a version for your own server:

- dashboard: your server as the rVclient backend sees it (review status, kit version, update / roll back),
  each mode with its state, players, uptime and memory, restart / stop / start
- per-mode settings - the server kit's own list with defaults, plus the other Server.dll switches
- **Ports & servers** (more servers per mode, each server's port), **Custom matches** (stop / start each
  custom-match server), **Team modes share one server**, Zero Wait (warm spares)
- **Addresses & DDoS protection**: the address players join (marked IN USE), IPv4 / IPv6, private network,
  and your own X4B protection (see below)
- team: a user name and password per person, roles, and an audit log of who changed what
- logs

The page listens **only inside your server** (127.0.0.1:8080) so nobody on the internet can reach it. Open it
through an SSH tunnel from your own computer:

```sh
ssh -L 8080:127.0.0.1:8080 root@YOUR-SERVER-IP
```

then visit `http://localhost:8080` (keep the SSH window open). First sign-in: `rvmodes owner-password` on the
server gives a one-time password; you then choose your own user name and password.
Locked out: `rvmodes reset-owner`.

### Terminal menu (over SSH)

Type **`rvmodes`** on the server: a coloured menu with your server's status that refreshes itself every few
seconds (`RV_REFRESH=10 rvmodes` changes that, `RV_REFRESH=0` turns it off; `NO_COLOR=1` for plain text).

Or single commands, `rvmodes <command>`:

**Status**

```sh
rvmodes status                       # modes, players, memory, supervisor, addresses
rvmodes watch [seconds]              # the same, refreshing itself (every 5 s) until a key is pressed
rvmodes node                         # your server as the backend sees it (review status, versions)
rvmodes ip                           # the address players join (IN USE), IPv4 / IPv6, private network
rvmodes logs solo 100                # last lines of a log: supervisor | setup | a mode | a server | ...-spare
```

**Modes and servers**

```sh
rvmodes mode duos on                 # switch a mode on or off
rvmodes restart solo                 # start / stop / restart a mode, or one server (solo-02, custom-01)
rvmodes restart-all                  # restart every running mode
rvmodes supervisor stop              # all game servers at once: start | stop | restart (stop keeps them down)
rvmodes settings solo                # a mode's settings (changed ones highlighted)
rvmodes set solo SpawnBot 40         # change one (--restart / --no-restart); empty servers restart at once
```

**Ports, custom matches, team modes, Zero Wait**

```sh
rvmodes ports                        # the servers and UDP ports this box uses
rvmodes ports servers solo 2 --now   # servers per mode (1-8); also: port <server> <port>, spare <server> <port>
rvmodes custom                       # custom matches on this box
rvmodes custom servers 2             # how many custom-match servers: 0-4 or auto
rvmodes custom stop custom-01        # stop | start | restart one custom-match server (stays stopped until start)
rvmodes custom hidden on             # also: allow name1,name2 | end <server>
rvmodes flex on                      # Duos / Trios / Squads share one server; flex stop | start | restart [server]
rvmodes swap status                  # Zero Wait: swap method pairs|spare, swap on|off <mode>, swap restart <mode>
```

**DDoS protection (your own X4B, see [below](#your-own-ddos-protection-with-x4b-windows-and-linux))**

```sh
rvmodes protect                      # status and the steps
rvmodes x4b-tunnel install ./tunnel.sh   # X4B's tunnel script: run now and at every boot (keep it private)
rvmodes x4b-tunnel status            # the tunnel interfaces and the last log lines; also: merge | remove
rvmodes protect x4b <protected IP>   # switch to X4B (waits until no server has a player; --now at once)
rvmodes protect off                  # back to your own address (--now at once)
```

**Updates, sign-in, leaving**

```sh
rvmodes update                       # install the newest server kit
rvmodes rollback                     # go back one server kit version
rvmodes owner-password               # the web page owner's one-time password (once)
rvmodes reset-owner                  # remove the owner's login, issue a new one-time password
rvmodes setup                        # first-time setup in the terminal
rvmodes leave                        # remove from the server list (before deleting)
rvmodes app                          # the rV Modes desktop app (on a machine with a desktop)
rvmodes help                         # every command
```

`NO_COLOR=1` plain text, `RV_ASCII=1` plain symbols, `RV_REFRESH=<seconds>` menu refresh (0 = off).

Every change made in the terminal shows up in the web page's audit log too.

### Everyday

```sh
sudo podman logs -f rvserver        # live log
sudo podman restart rvserver        # restart everything
sudo podman stop rvserver           # stop (the game servers shut down cleanly)
```

Settings: the web page and `rv settings` list the server kit's own settings (the ones the rVclient admin
panel and the Windows rV Modes app offer, with their labels, ranges and help), read from the kit itself, so
a setting a new kit adds shows up without an image update. Some more settings that Server.dll reads but the
kit does not list are offered too (end-of-match screen time, storm size, frame cap, replication options,
starting stats, held item fix, and the better bots' own switches below), and any other key already in a
`Config.<mode>.ini` section is shown with its raw name.

### Late joining and the new game modes

With Server.dll 2026.10.25.0, a match takes late joiners until it reaches storm ring 3 instead of
stopping at 10 real players. `JoinTakeoverMaxRing=3` sets that ring; 0 keeps joins open for the
whole match. A match can fill every living bot body, up to its player target. To force a
player-count limit, add `JoinTakeoverMaxPlayers=<n>` to the mode's `Config.<mode>.ini`; 0, the
default, means no count limit. `JoinTakeover=0` turns late joining off. The ring limit still
applies.

Deathmatch and Possession run on an ordinary Solos server:

- `Deathmatch=1` in the Solos config: a death respawns the player in the safe ring.
  `DeathmatchSeconds` is the match length, 30 to 7200 seconds.
- `Possession=1` in the Solos config: a death puts the player into a living bot's body, with the
  bot's items, health and moves; the player keeps their own outfit and name. The two flags are
  mutually exclusive.
- The instance must advertise the mode to the backend. Add `"matchConfig": "deathmatch-solo"` or
  `"matchConfig": "possession-solo"` to its entry in `ds-instances.json`, under
  `server/Rumbleverse/Binaries/Win64/RVSupervisor/`.
- The backend needs `RVCOZMO_DIRECT_MODES=1`.
- Players reach the mode through matchmaking. The stock game mode screen has no Deathmatch or
  Possession tile, and the in-game Servers tab and the launcher's server page do not queue these
  two configs yet, so the player-facing selection is still to be added. For a test server,
  `RequireMatchmadeJoin=false` in the mode's config allows a direct join with the game console.

The container's `rv status` and `rv mode` list the five standard modes. A custom instance added to
`ds-instances.json` is started by the kit supervisor but is not shown in that table.

Default settings: the container turns on **the better bots** (`SweatyBots`) and the **held item fix**
(`HeldItemFix`) in every mode's `Config.<mode>.ini` when it starts, but only where the setting is not in the
file yet. A value you set yourself, also `false`, is kept: `rv set solo SweatyBots false`. On kit
2026.10.14.1 and newer the old `BotNavigation` line is not read any more (the kit itself uses SweatyBots);
a line left in a config from before can be deleted by hand.

Updates: the container checks for a newer server kit (the game server software) 5 minutes after it
starts and then every 15 minutes, and installs it through the kit's own updater, the same as `rv update`.
Each mode restarts on the new kit only once it is empty (after 3 hours regardless), and the updater
rolls back by itself if a mode crashes twice in the first 10 minutes; the next check then tries the
newest kit again. Files are replaced so that a running mode keeps the old ones until it restarts
(Linux does not lock a loaded DLL the way Windows does, so overwriting it in place would freeze a
running match). `RV_KIT_AUTO_UPDATE=off` turns this off.

The container image (Wine and the tools around it) updates itself too, without cutting a match off: about
once an hour (`RV_IMAGE_UPDATE_HOURS`) the container asks the registry whether its tag points to a newer
build, and when it does, it waits until every server is empty (after 6 hours regardless,
`RV_IMAGE_UPDATE_MAX_HOURS`) and stops; the service starts it again and, with `Pull=newer` in the Quadlet
above, on the new image. Do not use `AutoUpdate=registry` / `podman-auto-update.timer` for this container:
it restarts the container as soon as a new image appears, in the middle of a match. With Docker, or without
`Pull=newer`, the container logs that it was not updated and does not try again for that build; then run
`sudo podman pull ghcr.io/techwhipped/rvclient-community-servers:latest` and re-create the container (or run the
installer again). `RV_IMAGE_AUTO_UPDATE=off` turns the check off. Your data stays in the data folder.

An existing Quadlet with `AutoUpdate=registry`: replace that line with `Pull=newer`, run
`sudo systemctl daemon-reload`, and restart the server once (or run the installer again, which writes the
Quadlet anew). The installer sets up Docker as a systemd service that pulls a newer image at each start
(`docker run --pull always`), so the same updates work there.

Data folder contents: `server/` (game and server kit), `state/` (registration and web login; keep it private),
`logs/`, `wine/`. To move the server to another machine, stop it and copy the whole folder.

---

## Memory sharing between modes (KSM)

Each mode is a separate game server, and the servers hold a lot of identical memory. The kernel can keep
identical memory only once (KSM, Kernel Samepage Merging). Measured with all five modes running:

| | Without | With memory sharing |
|---|---|---|
| First mode | about 3.9 GB | about 3.9 GB |
| Each further mode | about 3.9 GB | about 1.7 GB |
| All five modes | about 19 GB | about 11 GB |

The installer sets it up when you answer yes. By hand (Linux 6.4 or newer, container run as root):

```sh
# switch KSM on, now and after every reboot
printf 'w /sys/kernel/mm/ksm/run - - - - 1\nw /sys/kernel/mm/ksm/pages_to_scan - - - - 1000\nw /sys/kernel/mm/ksm/use_zero_pages - - - - 1\n' \
  | sudo tee /etc/tmpfiles.d/rvserver-ksm.conf
sudo systemd-tmpfiles --create /etc/tmpfiles.d/rvserver-ksm.conf
```

Then start the container with `--cap-add SYS_RESOURCE -e RV_KSM=on` (Quadlet: `AddCapability=SYS_RESOURCE`
and `Environment=RV_KSM=on`). See what it saves:

```sh
echo "$(( ( $(cat /sys/kernel/mm/ksm/pages_sharing) + $(cat /sys/kernel/mm/ksm/ksm_zero_pages) ) * 4 / 1024 )) MB saved"
```

After a match a server restarts and briefly needs its full memory again until it has been merged (2 to 3
minutes). Leave some room for that: free RAM, zram (compressed swap in RAM) or a swap file.

**Windows:** the same idea is called Page Combining. Check it in PowerShell with `Get-MMAgent`, and switch
it on with `Enable-MMAgent -PageCombining` (as administrator, then restart).

---

## Add-ons (Linux)

Your own DLLs, files and small binary patches can be added to every server and stay in place through
server kit updates. Put them in the `addons` folder inside the server's data folder (in the container:
`/data/addons`, or set `RV_ADDONS_DIR`), with a list called `addons.list`:

```
# a DLL for the mod loader: copied next to the game and listed in a free DList.ini slot,
# loaded <timer> seconds after the server starts (default 20)
dll   mymod.dll  timer=20
# any other file, copied next to the game (or to= a path inside the server folder)
file  mymod.ini
# change bytes in a game file, only when it is exactly the expected version (md5 before and after);
# offsets are file offsets, bytes are hex
patch Rumbleverse/Binaries/Win64/Server.dll  from=<md5 before> to=<md5 after>  0x26aad=00040000
```

The list is applied right before each game server starts, so a change takes effect at that mode's next
start; running servers are not touched. Taking a line out undoes it at the next start: the DLL leaves
`DList.ini`, copied files are deleted, and a patched file gets its original back (kept in
`addons/.orig/`). A file that is not the expected version, for example after a kit update, is left alone
and the server log says so. `RV_ADDONS=off` skips the add-ons.

Load DLLs at least about 20 seconds after the start: loading one while the map is still loading can crash
the server.

## Faster thread synchronization (ntsync)

**Linux:** since Linux 6.14 the kernel has ntsync, which does Windows-style thread synchronization for
Wine in the kernel instead of through the wineserver process. The image's Wine uses it when the
container has `/dev/ntsync`. The installer switches it on by itself when the kernel has it. By hand:

```sh
sudo modprobe ntsync                                               # load it now
echo ntsync | sudo tee /etc/modules-load.d/rvserver-ntsync.conf    # and after every reboot
ls -l /dev/ntsync                                                  # it should exist now
```

Then start the container with `--device /dev/ntsync` (Quadlet: `AddDevice=/dev/ntsync`). To check that
the server uses it, count the wineserver's ntsync handles (more than 0 means in use):

```sh
sudo ls -l /proc/$(pgrep -x wineserver | head -1)/fd | grep -c ntsync
```

Without ntsync the server works the same way, using Wine's older method.

## Zero Wait: no waiting between matches (Linux)

A server needs a minute or more to start its next match. With Zero Wait, players queue straight into
the next match instead: a second server of the mode keeps the next match ready.

There are two ways to do this. The whole server uses one method, chosen by its operator.

| Method | Ports | Who switches |
|---|---|---|
| **Server pairs** (default for this release) | the mode's own port | this container |
| **Warm spare** | the mode's port and its spare port (the mode's port + 100 by default) | the server kit and the backend |

**Server pairs** start two game servers of the mode on the mode's own port, each in its own network
namespace. Only one of them is connected to the backend at a time; the container forwards the public
UDP port to the active one. A few seconds after a round ends, once Server.dll confirms that the
match reports reached the backend (`[STATS] match reports posted`), the container switches the port
to the second server, and the first one restarts and waits. The backend sees one server per mode the
whole time. This method needs `Network=host`, the capabilities `NET_ADMIN SYS_ADMIN SYS_RESOURCE`,
`SecurityLabelDisable=true` on SELinux hosts and `apparmor=unconfined` on AppArmor hosts (the
installer adds both; the quadlet gets `PodmanArgs=--security-opt=apparmor=unconfined`, Docker:
`--cap-add NET_ADMIN --cap-add SYS_ADMIN --cap-add SYS_RESOURCE --security-opt label=disable
--security-opt apparmor=unconfined`), a default route, and IP
forwarding on the host (`net.ipv4.ip_forward=1`). The installer, run as root, sets all of this up.
If any of it is missing,
the container uses the warm spare when the kit has it, and says so in the log and on the web page.

**The warm spare** is the server kit's own method (kit 2026.10.10.1 and newer). Each battle royale
mode gets a second server, `<mode>-spare`, on the mode's spare port, by default the mode's port + 100
(Solos 7877, Duos 7879, Trios 7880, Squads 7881), with the same `Config.<mode>.ini`. Both are
ordinary game servers: each reports to the backend with its own port, and matchmaking sends players
to whichever one is in its lobby. Nothing is switched at the network level. The spare's port must be
open to players like the mode's own port (provider firewall, port forward); the installer opens the
spare ports of the modes with Zero Wait. A spare only starts with 2.5 GB of free memory
(`RV_WARM_SPARE_MIN_FREE_MB` changes this).

### Choosing the method

- On the web admin page, use the **Zero Wait method** selector; in a terminal use
  `rv swap method pairs|spare`.
- On a server's first start the method comes from `RV_ZEROWAIT=pairs|spare`. The default for this
  release is `pairs`; it can change to `spare` in a later release.
- A change applies when every game server is empty, or after 30 minutes at most
  (`RV_ZEROWAIT_APPLY_MAX_MIN`). The page and `rv swap status` show when a change is pending. The
  container restarts to apply it, so it needs a restart policy (`Restart=always`,
  `--restart=unless-stopped`).
- Per mode, the **Zero Wait** switch on the web page, or `rv swap on|off <mode>`, chooses which
  battle royale modes have it. Playground has no matches to wait between and is not offered.
- `rv swap status` shows the method and each mode's two servers. `rv logs <mode>-spare` shows a warm
  spare's log.

In the warm spare method, the kit's **Warm spare server** setting works as before and sets
`WarmSpare` in `Config.<mode>.ini`. In the server pairs method that setting is hidden, because the
pair controller owns the choice.

Every game server, spare or not, starts at the lowest CPU priority (nice 19) and gets the normal
priority once it is joinable, so that a server starting next to a match does not slow the match down.
This needs the `SYS_RESOURCE` capability (the installer always adds it); `RV_BOOT_NICE=off` turns it off.

Existing servers that ran warm spares switch to server pairs on the first start of this image and
keep the modes they had chosen. A server that asks for the warm spare on an older kit runs server
pairs until a kit update brings the warm spare.

## Better bots (SweatyBots)

Server kit **2026.10.14.1 and newer** ships SweatyBots, the new bot brain by MCha, and no longer has the old
`BotNavigation`. The bots stop being limited to flat ground: the walkable ground is built once for the play
area before the match instead of around every bot as it moves, and the bots loot, hunt, climb walls and
buildings, follow a player onto the roofs, use the springboards, and keep out of deep water and the storm.
A bot is only ever moved when no real player is within 50 m, so nobody sees one teleport.

It is on by default, and off (`SweatyBots=false`) gives the plain game bots. The web page and
`rv settings <mode>` offer five of its switches with the kit's own texts: `SweatyBots` (the whole thing),
`SweatyBotsFight`, `SweatyBotsHuntRangeM`, `SweatyBotsDodgeChance` and `SweatyBotsClimb`. This image adds
the rest of the feature switches, for turning one part off without turning the bots off:
`SweatyBotsSafety` (the water guard and the water rescue), `SweatyBotsRescue` (a stuck bot, or one left
outside the ring), `SweatyBotsErrands` (climbing to a rooftop's rare boxes when a bot has nothing to do),
`SweatyBotsLaunchAim` (the cannon aims each bot at loot), `SweatyBotsBouncers` (the springboards),
`SweatyBotsNavGeom`, `SweatyBotsNavGeomInstanced`, `SweatyBotsNavLinks` and `SweatyBotsNavNoWater`
(the walk mesh on buildings, rocks, roof edges and out of the water), `SweatyBotsOwnInvoker` (mesh
around a bot outside the ring), `SweatyBotsClimbStopPath` (the earlier climb behavior) and
`SweatyBotsProbe` (the bots' own evidence lines in the log). The two build-job counts,
`SweatyBotsNavJobs` and `SweatyBotsNavJobsBuild`, are there for a small VPS: a large value hitches a
2-core host.

## Ports

| Mode | Default port |
|---|---|
| Solos | 7777/udp |
| Playground | 7778/udp |
| Duos | 7779/udp |
| Trios | 7780/udp |
| Squads | 7781/udp |
| Zero Wait warm spare method (kit 2026.10.10.2+) | the mode's spare port, by default its port + 100: 7877, 7879, 7880, 7881/udp |
| Linux web admin page | 8080/tcp (only for you) |

Only the modes you run need their port (every server's port, for a mode with several), and a spare's port only with the warm spare method and Zero Wait on for that mode. Community servers must be reachable from the internet on these
ports; open them in your provider's firewall too.

### Changing the game ports and running more servers (Linux)

The Linux installer and container take the servers and their ports from the server kit's
`ds-instances.json`. Five environment variables change them; with none set, the file keeps what it
has (one server per mode on 7777-7781 on a new server). The server kit's own Windows setup takes
the same choices as flags (`--count`, `--port-base`, `--ports`, `--spare-offset`, `--spare-ports`).

- `RV_COUNTS=<mode>=<count>,...` runs several servers of a mode, for a mode with more players than
  one match holds. `RV_COUNTS=solo=4` runs solo-01, solo-02, solo-03 and solo-04. Each is its own
  server to matchmaking, on its own port and with its own warm spare, and all of them read the
  mode's `Config.<mode>.ini`, so a setting changed there applies to every one. A lower count
  removes the extra servers again.
- `RV_PORT_BASE=<first port>` gives every server the next port, in the order solo, playground,
  duos, trios, squads. For example, `RV_PORT_BASE=8000` gives 8000 to 8004 with one server each.
- `RV_PORTS=<mode or server>=<port>,...` names a port per mode (its first server) or per server id
  and wins over `RV_PORT_BASE`. For example, `RV_PORTS=solo=9000,solo-02=9001`.
- `RV_SPARE_OFFSET=<n>` places every warm spare at its server's port + n.
- `RV_SPARE_PORTS=<mode or server>=<port>,...` names a warm spare port per mode or server id and
  wins over the offset.

A server that is not named keeps the port it has, and an extra server of a mode takes the next free
port above the others, with room for its spare. They work with the installer (`sudo RV_COUNTS=solo=4
bash install.sh`, or the installer's own question) and as container variables (`-e RV_COUNTS=solo=4`),
and `rv ports` shows the result. They are checked before anything is installed or started: each
port must be 1-65535, and no two servers or spares may share a port or take one another instance in
the file uses. The container writes the result into `ds-instances.json` before the supervisor starts.

A moved server takes its warm spare along at the same distance; otherwise a spare is its server's
port + the file's `warmSparePortOffset` (100 by default). So `RV_PORT_BASE=8000` on a standard kit
gives spares 8100, 8102, 8103 and 8104; with the default ports they are 7877, 7879, 7880 and 7881.
Server pairs (the Zero Wait method that switches one port between two servers) are for a mode with
one server; a mode that runs several uses the warm spare method, which gives each server its own.

A server behind NAT must forward the same UDP ports to it, main ports and warm spare ports alike.
The installer, when run as root, opens the ports it will use in the local firewall (firewalld or
ufw), but the provider's firewall or NAT rules are outside its reach.

---

## Removing a server

**Windows:** private servers: launcher > *Server Status > My private servers > Remove*. Any server: run
`Uninstall-RVServer.bat` in the server's folder (for example `C:\RVServer`). It asks whether to keep the files.

**Linux:**

```sh
sudo podman exec rvserver rv leave   # removes it from the server list (private servers: or Remove in the launcher)
sudo systemctl stop rvserver; sudo rm -f /etc/containers/systemd/rvserver.container; sudo systemctl daemon-reload
sudo podman rm -f rvserver
sudo rm -rf /srv/rvserver          # deletes the server's files and registration
```

---

## Problems

- **Linux: the server does not appear / stays offline.** Check the log: `sudo podman logs rvserver`.
  Right after setup, the kit download takes a while. Check that the game ports (UDP 7777-7781 by
  default, or the ones you chose) are open in your provider's firewall.
- **"SETUP STOPPED"**: the reason is on the same line. Fix it and run the setup again (Windows:
  `Setup-RVServer.bat`; Linux: the installer or the web setup form).
- **Private server: setup code refused.** Codes are valid for 30 minutes; get a new one in the launcher.
- **Not enough memory.** Switch modes off (web page, `rv mode <mode> off`, or rV Modes on Windows), or use
  memory sharing on Linux.
- **A mode stays "starting" for minutes, or is up but nobody can join it.** The container watches
  every game server for its whole life: a process stopped for 15 s, or a start whose log gets no new
  lines for 150 s, is ended so the supervisor starts it again. After the kit reports the server
  joinable, the engine's game thread must keep using CPU; a crash that leaves the process and its
  keepalive heartbeat running is ended after 120 s without it. `RV_BOOT_FROZEN_SEC`,
  `RV_BOOT_STALL_SEC` and `RV_RUN_STALL_SEC` change the three times, `RV_BOOT_WATCHDOG=off` turns
  the watching off.

Questions? Ask in the rVclient Discord.

The Linux container support is a community contribution. It uses the official server software unchanged.

---

## Protection against flood attacks
Servers running rVclient are protected against flood attacks - junk traffic sent at a server to knock players out of their matches. The protection arrives with your server's automatic updates (server kit 2026.11.23.3 and newer):
- **Players in a match keep playing** - flood traffic is thrown away before the game sees it, and your server no longer answers it.
- **New players can still join during an attack** - they need the **rVclient launcher 1.7.82 or newer**.
- **No mass drops** - if many players go silent at the same moment, the server waits instead of removing them all.
- **Attacks show up for the rVclient team**, so we can see when and where they happen.

Nothing to set up - keep your server updating itself. Players may notice a short stutter for a few seconds when an attack starts; it settles on its own.

### Your own DDoS protection with X4B (Windows and Linux)
If you want your own protection service in front of your server, your server can use an
[X4B](https://www.x4b.net) service. Players then connect to X4B's protected address, your server's own address
stays private, and players keep their real address on your server. Needs server kit 2026.12.3.2 or newer
(it arrives with the automatic updates).

#### Windows
1. **In the X4B dashboard:** Tunnels > add a **GRE** tunnel to your server's address (with all of your service's
   locations). Ports > add a rule: your server's UDP range (shown in rV Modes > **DDoS protection**), backend
   method **Encapsulated (NAT)**, that tunnel, the generic UDP / Layer-4 filter.
2. **Tunnels > Action > Setup Tunnel > Microsoft Windows > Download Application.** Unzip it on your server, run
   `x4bwintunnel.exe` as Administrator, check it connects, then type `install` so it starts at every boot.
   Keep it private - it holds the tunnel key.
3. Your cloud provider's firewall must accept **GRE (IP protocol 47)** from X4B's filtering endpoints (the
   tunnel's Information page).
4. **Switch:** rV Modes > **DDoS protection** > enter X4B's protected IP, pick the tunnel address (10.16.x.x) and
   your range, then **Switch to X4B**. Every server restarts (about a minute). Switch back there any time.

#### Linux
1. **In the X4B dashboard:** add a **GRE** tunnel to your server's address (with all of your service's
   locations), and a port rule: your server's UDP range (`rvmodes ports` shows it), backend method
   **Encapsulated (NAT)**, that tunnel, the generic UDP / Layer-4 filter. Then download the tunnel's Linux
   script (Tunnels > Setup Tunnel > Linux) and copy it to your server. Keep it private - it holds the tunnel key.
2. **On your server:** `rvmodes x4b-tunnel install ./tunnel.sh` - it runs X4B's script now and at every boot,
   and lets your firewall (ufw) accept the tunnel. Your cloud provider's firewall must accept GRE (IP
   protocol 47) from X4B too.
3. **Switch:** `rvmodes protect x4b <your X4B protected IP>`, or **Addresses & DDoS protection** on the web
   page. It waits until no server has a player (add `--now` to switch at once). Game traffic that does not
   come through the tunnel is then dropped.

Back to your own address any time: `rvmodes protect off`. Check it: `rvmodes x4b-tunnel status`,
`rvmodes protect`.

## Credits
Fixes contributed by community server hosts - thank you!

| Who | What | In server |
|---|---|---|
| **MCha** (Asia community servers, Japan) | Found the regular server freezes on slower machines - the server searched all ~550,000 game objects every 30-60 s in a single frame (150-350 ms) - and wrote a fix that skips the objects that didn't change. Built into the server as **Fast object searches** (on by default, a setting in the admin panel). | 2026.10.8.2 |
| **MCha** (Asia community servers, Japan) | **Memory saving** (frees the graphics and sound data a server never uses - about 2 GB less RAM per server), **bots on teams** (a Duos / Trios / Squads match with only one real team plays instead of ending at launch), crash fixes for special-character names and broken configs, start-up map loading fixes, a spectate update cap, a log queue and more reliable backend calls. | 2026.10.10.2 |
| **MCha** (Asia community servers, Japan) | The **Linux server**: the container (Docker / Podman, game server under Wine), the installer, the web admin page and the `rv` terminal menu, Zero Wait on Linux, memory sharing (KSM), ntsync and add-ons - plus the one-click VPS installer ([rvserver-oneclick](https://github.com/cmspam/rvserver-oneclick)). | Linux |
| **rVclient** | Built on MCha's Linux server: the admin page in rVclient's own design (a login per person, roles, an audit log of every change), the `rvmodes` terminal menu with live status, ports & servers / custom matches / team modes on the page, warm spares on private servers, and optional protection through your own X4B service | Linux |

Found a problem and have a fix? Share it in the rVclient Discord - we test it, build it in and credit you here.

### Built on
| Part | Used for |
|---|---|
| **RVLoader** by **rVclient** | rVclient's own DLL loader (`dxgi.dll` + `DList.ini`): loads `Server.dll` and `CozmoKill.dll` into each game server, a set number of seconds after it starts |
| **rVclient server pak** by **rVclient** | `Rumbleverse-WindowsServer_P.pak`: built by rVclient from the game's own files with the server's settings |
| **Linux server** by **MCha** | The container, installer, web admin page and terminal menu the Linux setup is built on (see Credits above) |

Questions? Ask in the rVclient Discord.
