# MeshCore dashboard for Home Assistant

A full dashboard for the [MeshCore Home Assistant integration](https://github.com/meshcore-dev/meshcore-ha):
a message feed that shows every route, a searchable history of every message, phone notifications, a list of recently heard nodes,
repeater health, a path-trace tool, and a CLI for your companion and repeater. It all runs
through the integration, so you never have to disconnect Home Assistant to change settings.

It doesn't modify the integration. It's made of YAML packages, three small custom cards, a small search script, and a
dashboard config.

## Screenshots

Names, messages, routes and the map are blacked out.

| Messages | Network |
|---|---|
| ![Messages tab](docs/screenshots/1-messages.png) | ![Network tab](docs/screenshots/2-network.png) |
| **Repeater** | **Trace** |
| ![Repeater tab](docs/screenshots/3-repeater.png) | ![Trace tab](docs/screenshots/4-trace.png) |

<p align="center"><b>CLI</b><br><img src="docs/screenshots/5-cli.png" width="360" alt="CLI tab"></p>

## What you get

| Tab | What's on it |
|---|---|
| **Messages** | Multi-line compose box (byte counter, Ctrl/Cmd+Enter to send). One merged feed of channel messages and DMs (🔒). For each message: the hops it took (repeater names, linked to a map), its total distance, SNR, and for your own messages how many repeaters relayed it. A filter (All / Mentions of me / Direct messages / a channel / one person), and switches for phone notifications. |
| **History** | Search every message Home Assistant has recorded (as long as the recorder keeps events, `purge_keep_days`) by text, sender, a repeater on the route (by name or ID), channel or DMs, over the last day up to everything kept. Shows the route with repeater names, hops and SNR, and for your own messages how many repeaters relayed them. |
| **Network** | Advert buttons for the companion and the repeater. Status of the companion and repeater. Recently heard nodes with the path, distance and SNR of each advert. **Find a repeater**: search by name or ID, pick one, and a map zooms to it. A map of repeaters. |
| **Repeater** | Battery, noise floor (48 h and 30 days), SNR/RSSI, traffic rates, errors, firmware. |
| **Trace** | Trace to any repeater along a route you've already heard it on, or build a route hop by hop from a repeater dropdown. Results show each link's distance and SNR, with ✅ / ⚠️ weak / ❌. |
| **CLI** | A terminal for the companion (API commands such as `get_bat`, `set_tx_power 22`) and the repeater (`get tx`, `set tx 8`, `neighbors`…), with one-tap quick commands (including a status check of your repeater's packet counters) and a 🔑 Login button. A Contacts tab adds or removes nodes you've heard. A Channels tab adds hashtag or private channels (and can generate keys) or removes them. |

Plus automations:
- Phone notification when the repeater has been offline for 3 hours, another when it's back, and one when its battery drops below 25%.
- Message notifications, each one switchable from the dashboard: DMs from contacts, DMs from others, @mentions, and each channel.

## Requirements

- Home Assistant 2024.10 or newer.
- The **MeshCore** integration (tested with v3.0.6), set up with your companion radio. Optionally, add a repeater under the integration's repeater settings, with its admin password.
- From **HACS → Frontend**:
  - [card-mod](https://github.com/thomasloven/lovelace-card-mod), which makes the long lists scroll.
  - [apexcharts-card](https://github.com/RomRider/apexcharts-card), for the noise-floor charts on the Repeater tab.
  - [auto-entities](https://github.com/thomasloven/lovelace-auto-entities), optional, which fills the repeater map automatically.
- For the History tab: Home Assistant's default SQLite database (not MariaDB/PostgreSQL). The feed keeps the newest 60 Public messages and 300 others; History searches everything older.
- For notifications: the Home Assistant Companion app on your phone, which provides an action like `notify.mobile_app_your_phone`.

## Install

1. **Generate your files.** Run this on any computer with Python 3:
   ```
   python3 setup.py
   ```
   It asks for:
   - your companion's name and public key (and the repeater's, if you have one),
   - your phone's notify action,
   - which channels you want notification switches for.

   It writes everything to `output/`. Your answers are saved in `settings.json` for re-runs.
   > Find a node's public key in Settings → Devices & services → MeshCore → (device), or in the MeshCore phone app. The first 12 hex characters are enough.

2. **Copy the files** into your Home Assistant config folder, keeping the subfolders, using the File editor, Samba or Studio Code Server add-ons:
   ```
   output/config/packages/*          ->  /config/packages/
   output/config/custom_templates/*  ->  /config/custom_templates/
   output/config/www/*               ->  /config/www/
   output/config/meshcore/*          ->  /config/meshcore/
   ```

3. **Edit `configuration.yaml`.** Merge in `output/configuration_snippet.yaml`, which:
   - enables packages (if you don't already use them),
   - keeps the chatty MeshCore events and big log sensors out of the database.

   > ⚠️ Keep the `call_service` exclusion. Without it, Home Assistant stores every action call in its database, including the repeater password whenever you use the CLI's Login button.

4. **Restart Home Assistant.** This is a full restart, not a YAML reload, because new packages and `custom_templates` are only loaded at startup.

5. **Register the three cards** in Settings → Dashboards → ⋮ → Resources → Add resource, choosing *JavaScript module* for each:
   - `/local/meshcore-compose-card.js?v=1`
   - `/local/meshcore-cli-card.js?v=3`
   - `/local/meshcore-history-card.js?v=2`

   If you don't see Resources, turn on Advanced mode in your user profile.

6. **Create the dashboard** in Settings → Dashboards → Add dashboard → *New dashboard from scratch*:
   - Title: `MeshCore`
   - URL: `dashboard-meshcore`. Notifications link here, so keep this exact URL.

   Open it, then ⋮ → Edit → ⋮ → **Raw configuration editor**. Replace everything with the contents of `output/dashboard.yaml`, and save.

7. Refresh the browser or app. Logs start filling as messages and adverts arrive. They're empty right after installing.

## Using it

- **Sending:** pick channel or contact in "Send a message", type, then press Send.
- **CLI, repeater:** if commands get "no reply" after the repeater reboots, tap 🔑 Login. Replies come back over the mesh in a few seconds.
  - `clock sync` only moves the clock *forward*. "clock cannot go backwards" means the clock is already right or ahead.
  - The browser can remember the password (stored on that device only).
- **CLI, repeater status:** on the companion side, the 📡 *status* button asks the repeater for its counters. If `sent_flood` goes up after you send a message, the repeater relayed it, even when the feed shows 0 repeats (the repeat was just late or missed).
- **CLI, companion:** the companion has no text CLI. These are the integration's API commands, e.g.:
  - `send_device_query`
  - `get_bat`
  - `set_tx_power 22`
  - `set_radio 910.525 62.5 7 5` (freq, bw, sf, cr)
- **Trace:**
  - *Trace a route* reuses a path a repeater was actually heard on.
  - *Trace my own route* lets you chain repeaters by hand (Add / Undo / Clear). The return path is mirrored automatically.
  - Traces use 1-byte hop IDs, so two repeaters sharing an ID show with "?".
- **New channel:** if you add a channel and want notifications for it, add it to the channel list in `setup.py` and re-copy `packages/meshcore_notify.yaml`. Or add an `input_boolean` named `meshcore_notify_ch_<channel_name_lowercase_with_underscores>` yourself.

## Troubleshooting

- **Cards show "Configuration error / Unknown type":** the resource (step 5) is missing or the browser cached an old page. Refresh, or bump `?v=` in the resource URL.
- **Companion or repeater cards show "Entity not available":** `setup.py` guesses entity IDs from node names. This can be wrong for names with emoji or special characters, or if you renamed entities. Find the real IDs in Developer tools → States (search `meshcore_`), then fix them in the dashboard's raw editor and in `packages/meshcore_alerts.yaml`.
- **Hop names show `[ab]` instead of names:** that repeater isn't in your contacts or discovered list yet. Names appear once its advert has been heard.
- **More than one MeshCore companion:** enter the config entry ID when `setup.py` asks. Find it in the URL of the integration entry's page.

## Files

```
setup.py                     generator (stdlib only)
src/packages/                YAML packages (template sensors, scripts, automations, helpers)
  meshcore_dashboard.yaml    message log, advert log, message filter
  meshcore_trace.yaml        trace targets/results, trace scripts, route builder
  meshcore_notify.yaml       message notifications + switches
  meshcore_alerts.yaml       repeater offline / battery alerts
  meshcore_find.yaml         "Find a repeater" search + map pin
  meshcore_history.yaml      shell_command used by the History tab
src/custom_templates/meshcore.jinja   hop → repeater name/location resolver macros
src/www/meshcore-compose-card.js     multi-line send box
src/www/meshcore-cli-card.js         terminal / contacts / channels card
src/www/meshcore-history-card.js     message history search card
src/meshcore/meshcore_history.py     read-only history search (stdlib only)
src/dashboard.template.json          dashboard layout with %%PLACEHOLDERS%%
```

## License

MIT, see [LICENSE](LICENSE).
