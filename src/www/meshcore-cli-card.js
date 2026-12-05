// meshcore-cli-card v2: terminal + contacts + channels for MeshCore, through the
// HA integration (no need to disconnect it).
//  Terminal
//   - Companion target: meshcore.execute_command (meshcore_py API commands).
//   - Repeater target: `send_cmd <prefix> "<cli>"`; the reply arrives as a
//     meshcore_message DM from that repeater. Login button = send_login_sync.
//  Contacts: list from meshcore.get_contacts; Add = add_contact, Remove = remove_contact.
//  Channels: list from meshcore.get_channels; Add = set_channel <idx> <name> [key];
//            Remove = set_channel <idx> "" <16 zero bytes>.
// Transcript is kept in the browser (localStorage), last 200 lines.
const LS_KEY = "meshcore-cli-card-log";
const MAX_LOG = 200;
const REPLY_WAIT_MS = 30000;
const ZERO_KEY = "00".repeat(16);

const QUICK = {
  repeater: [
    ["ver", "ver"], ["clock", "clock"], ["get tx", "get tx"], ["get radio", "get radio"],
    ["get agc", "get agc.reset.interval"], ["get af", "get af"], ["get rxdelay", "get rxdelay"],
    ["get txdelay", "get txdelay"], ["get repeat", "get repeat"],
    ["advert int.", "get advert.interval"], ["flood advert int.", "get flood.advert.interval"],
    ["neighbors", "neighbors"], ["advert", "advert"], ["clock sync", "clock sync"],
  ],
  companion: [
    ["device info", "send_device_query"], ["battery", "get_bat"], ["time", "get_time"],
    ["radio stats", "get_stats_radio"], ["core stats", "get_stats_core"],
    ["packet stats", "get_stats_packets"], ["advert (flood)", "send_advert true"],
  ],
};

const HELP = {
  repeater:
    "Repeater CLI. Examples: get tx · set tx 8 · get radio · set agc.reset.interval 0 · " +
    "get af · set af 1 · neighbors · ver · clock sync · advert · reboot. " +
    "Replies arrive over the mesh (a few seconds). If commands get no reply after a repeater reboot, tap Login.",
  companion:
    "Companion API commands (meshcore_py). Examples: send_device_query · get_bat · " +
    "set_tx_power 22 · set_name MyNode · set_coords 40.71 -74.00 · get_stats_radio · " +
    "set_radio 910.525 62.5 7 5 (freq bw sf cr). Changes apply immediately.",
};

const TYPES = { 1: ["Companion", "💬"], 2: ["Repeater", "📡"], 3: ["Room", "🏠"], 4: ["Sensor", "🌡️"] };

const DANGER = /^(reboot|erase|factory|start ota|set (freq|bw|sf|cr|radio|password|guest\.password|prv\.key)\b|password\b)|^(reboot|set_radio|set_devicepin|export_private_key|remove_contact|set_channel)\b/i;

const q = (s) => '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

function ago(ts) {
  if (!ts) return "never";
  const s = Date.now() / 1000 - ts;
  if (s < 0 || s > 5 * 365 * 86400) return "?";
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
  if (s < 86400) return Math.round(s / 3600) + " h ago";
  return Math.round(s / 86400) + " d ago";
}

class MeshcoreCliCard extends HTMLElement {
  setConfig(config) {
    this._config = Object.assign(
      { companion_name: "Companion", repeaters: [], title: "MeshCore CLI" },
      config
    );
    this._targets = [
      { kind: "companion", name: this._config.companion_name, id: "companion" },
      ...this._config.repeaters.map((r) => ({
        kind: "repeater", name: r.name, prefix: String(r.prefix).toLowerCase(), id: "r:" + r.prefix,
      })),
    ];
    if (this._root) this._render();
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    if (!this._root) this._render();
    if (first) this._subscribe();
  }

  connectedCallback() {
    if (this._hass && !this._unsub) this._subscribe();
  }

  disconnectedCallback() {
    if (this._unsub) {
      this._unsub.then((u) => u && u()).catch(() => {});
      this._unsub = null;
    }
  }

  getCardSize() {
    return 8;
  }

  // ---------- helpers ----------
  async _svc(service, data, ret = true) {
    const res = await this._hass.callWS({
      type: "call_service", domain: "meshcore", service,
      service_data: Object.assign(this._config.entry_id ? { entry_id: this._config.entry_id } : {}, data || {}),
      return_response: ret,
    });
    return res && res.response;
  }
  async _exec(command, record = false) {
    // record=true logs the command + reply as a meshcore_cli_response event in HA
    // (never for logins, passwords or channel keys).
    const rec = record && !/send_login|password|set_channel|prv\.key/i.test(command);
    const r = await this._svc("execute_command", rec ? { command, record_to_console: true } : { command });
    const err = r == null ? "No response (command unknown or radio not connected)"
      : (typeof r === "object" && r.error) ? (r.detail || r.message || r.error) : null;
    return { r, err };
  }

  // ---------- transcript ----------
  _loadLog() {
    try { return JSON.parse(localStorage.getItem(LS_KEY)) || []; } catch (e) { return []; }
  }
  _saveLog() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(this._log.slice(-MAX_LOG))); } catch (e) {}
  }
  _push(kind, text, who) {
    this._log.push({ t: Date.now(), kind, text, who: who || "" });
    if (this._log.length > MAX_LOG) this._log = this._log.slice(-MAX_LOG);
    this._saveLog();
    this._drawLog();
  }
  get _target() {
    return this._targets.find((t) => t.id === this._sel.value) || this._targets[0];
  }

  // ---------- events ----------
  _subscribe() {
    if (!this._hass || this._unsub) return;
    this._unsub = this._hass.connection
      .subscribeEvents((ev) => this._onMessage(ev), "meshcore_message")
      .catch((e) => { this._unsub = null; console.warn("meshcore-cli-card subscribe failed", e); });
  }
  _onMessage(ev) {
    const d = ev.data || {};
    if (d.message_type !== "direct" || d.outgoing) return;
    const pk = String(d.pubkey_prefix || "").toLowerCase();
    const t = this._targets.find((x) => x.kind === "repeater" && pk && (pk.startsWith(x.prefix) || x.prefix.startsWith(pk)));
    if (!t) return;
    const pending = this._pending && this._pending[t.id];
    if (pending) {
      clearTimeout(pending.timer);
      delete this._pending[t.id];
      this._setBusy(false);
    }
    this._push("reply", String(d.message ?? ""), t.name);
  }

  // ---------- terminal ----------
  async _run(cmdText) {
    const cmd = (cmdText ?? this._in.value).trim();
    if (!cmd || this._busy) return;
    const t = this._target;
    if (DANGER.test(cmd) && !confirm(`Send "${cmd}" to ${t.name}?\n\nThis can reboot the node or change radio/security settings.`)) return;
    this._hist = [cmd, ...(this._hist || []).filter((h) => h !== cmd)].slice(0, 30);
    this._hi = -1;
    this._in.value = "";
    this._push("cmd", cmd, t.name);

    const command = t.kind === "repeater" ? `send_cmd ${t.prefix} ${q(cmd)}` : cmd;
    this._setBusy(true);
    try {
      const { r, err } = await this._exec(command, true);
      if (t.kind === "repeater") {
        if (err) { this._push("err", String(err), t.name); this._setBusy(false); return; }
        this._push("info", "sent — waiting for reply over the mesh…", t.name);
        this._pending = this._pending || {};
        this._pending[t.id] = {
          timer: setTimeout(() => {
            delete this._pending[t.id];
            this._setBusy(false);
            this._push("err", "no reply after 30 s (busy channel, out of range, or not logged in — try Login).", t.name);
          }, REPLY_WAIT_MS),
        };
      } else {
        if (err) this._push("err", String(err), t.name);
        else this._push("reply", this._fmt(r), t.name);
        this._setBusy(false);
      }
    } catch (e) {
      this._push("err", e && e.message ? e.message : String(e), t.name);
      this._setBusy(false);
    }
  }

  _pwKey(t) { return LS_KEY + "-pw-" + t.prefix; }

  _toggleLogin(show) {
    const t = this._target;
    this._loginRow.hidden = !show;
    if (show) {
      const saved = localStorage.getItem(this._pwKey(t));
      this._pw.value = saved || "";
      this._remember.checked = !!saved;
      this._pw.focus();
    }
  }

  async _login() {
    const t = this._target;
    if (t.kind !== "repeater" || this._busy) return;
    const pw = this._pw.value;
    if (this._remember.checked) localStorage.setItem(this._pwKey(t), pw);
    else localStorage.removeItem(this._pwKey(t));
    this._toggleLogin(false);
    this._push("cmd", "login (admin)", t.name);
    this._push("info", "logging in — waiting for the repeater (up to ~30 s)…", t.name);
    this._setBusy(true);
    try {
      const { r, err } = await this._exec(`send_login_sync ${t.prefix} ${q(pw)}`);
      if (err) {
        this._push("err", "login failed or no reply: " + err + ". Wrong password, or the reply was lost — try again.", t.name);
      } else {
        const p = (r && r.payload) || r || {};
        const admin = p.is_admin ?? (p.permissions != null ? (p.permissions & 3) === 3 : undefined);
        this._push("reply", "login OK" + (admin === true ? " (admin)" : admin === false ? " — but NOT admin (guest password?)" : ""), t.name);
      }
    } catch (e) {
      this._push("err", "login error: " + (e && e.message ? e.message : e), t.name);
    } finally {
      this._setBusy(false);
    }
  }

  _fmt(r) {
    if (r == null) return "(no data)";
    if (typeof r !== "object") return String(r);
    let v = r;
    if ("payload" in r && Object.keys(r).length <= 3) v = r.payload;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const keys = Object.keys(v);
      if (keys.length === 0) return "OK";
      const pad = Math.min(24, Math.max(...keys.map((k) => k.length)));
      return keys.map((k) => {
        const val = v[k];
        return `${k.padEnd(pad)}  ${val !== null && typeof val === "object" ? JSON.stringify(val) : val}`;
      }).join("\n");
    }
    return JSON.stringify(v, null, 2);
  }

  _setBusy(b) {
    this._busy = b;
    this._btn.disabled = b;
    this._loginBtn.disabled = b;
    this._btn.textContent = b ? "…" : "Run";
  }

  // ---------- contacts ----------
  async _loadContacts() {
    this._cStatus.textContent = "Loading…";
    try {
      const r = await this._svc("get_contacts");
      this._contacts = (r && r.contacts) || [];
      this._cStatus.textContent = "";
    } catch (e) {
      this._contacts = [];
      this._cStatus.textContent = "Failed: " + (e.message || e);
    }
    this._drawContacts();
  }

  _drawContacts() {
    const all = this._contacts || [];
    const mode = this._cMode || "discovered";
    const type = this._cType || "all";
    const s = (this._cSearch.value || "").trim().toLowerCase();
    const added = all.filter((c) => c.added_to_node).length;
    this._cCount.textContent = `${added} saved on the companion · ${all.length - added} heard but not saved`;
    let list = all.filter((c) => (mode === "added") === !!c.added_to_node);
    if (type !== "all") list = list.filter((c) => String(c.type) === type);
    if (s) list = list.filter((c) => (c.adv_name || "").toLowerCase().includes(s) || (c.public_key || "").toLowerCase().startsWith(s));
    list.sort((a, b) => (b.last_advert || 0) - (a.last_advert || 0));
    const shown = list.slice(0, 150);
    this._cList.innerHTML = shown.length
      ? shown.map((c) => {
          const [tn, ti] = TYPES[c.type] || ["?", "❔"];
          const pk = (c.public_key || c.pubkey_prefix || "").slice(0, 12);
          const gps = c.adv_lat || c.adv_lon ? " · 📍" : "";
          return `<div class="item">
            <span class="ic">${ti}</span>
            <span class="main"><b>${esc(c.adv_name || "(no name)")}</b>
              <small>${tn} · ${pk.slice(0, 6)} · heard ${ago(c.last_advert)}${gps}</small></span>
            <button class="${mode === "added" ? "danger" : ""}" data-pk="${esc(pk)}" data-name="${esc(c.adv_name || pk)}">
              ${mode === "added" ? "Remove" : "Add"}</button>
          </div>`;
        }).join("") + (list.length > shown.length ? `<div class="more">${list.length - shown.length} more — refine the search</div>` : "")
      : `<div class="more">Nothing matches.</div>`;
    this._cList.querySelectorAll("button[data-pk]").forEach((b) =>
      b.addEventListener("click", () => this._contactAction(mode === "added" ? "remove" : "add", b.dataset.pk, b.dataset.name, b)));
  }

  async _contactAction(action, pk, name, btn) {
    if (action === "remove" && !confirm(`Remove ${name} from the companion's contacts?`)) return;
    btn.disabled = true;
    btn.textContent = "…";
    const { err } = await this._exec(`${action}_contact ${pk}`).catch((e) => ({ err: e.message || String(e) }));
    if (err) {
      btn.textContent = "Failed";
      this._cStatus.textContent = `${action === "add" ? "Add" : "Remove"} ${name} failed: ${err}`;
    } else {
      this._cStatus.textContent = `${action === "add" ? "Added" : "Removed"} ${name}.`;
      const c = (this._contacts || []).find((x) => (x.public_key || "").startsWith(pk));
      if (c) c.added_to_node = action === "add";
      this._drawContacts();
    }
  }

  // ---------- channels ----------
  async _loadChannels() {
    this._chStatus.textContent = "Loading…";
    try {
      const r = await this._svc("get_channels");
      this._channels = (r && r.channels) || [];
      if (!this._maxCh) {
        const d = await this._exec("send_device_query").catch(() => ({}));
        const p = d.r && (d.r.payload || d.r);
        this._maxCh = (p && (p.max_channels || p.max_chan)) || 8;
      }
      this._chStatus.textContent = "";
    } catch (e) {
      this._chStatus.textContent = "Failed: " + (e.message || e);
    }
    this._drawChannels();
  }

  _drawChannels() {
    const ch = (this._channels || []).slice().sort((a, b) => a.channel_idx - b.channel_idx);
    const used = new Set(ch.map((c) => c.channel_idx));
    let free = -1;
    for (let i = 0; i < (this._maxCh || 8); i++) if (!used.has(i)) { free = i; break; }
    this._freeIdx = free;
    this._chCount.textContent = `${ch.length} of ${this._maxCh || "?"} slots used` + (free < 0 ? " — full, remove one first" : ` · next free slot: ${free}`);
    this._chList.innerHTML = ch.length
      ? ch.map((c) => `<div class="item">
          <span class="ic">#</span>
          <span class="main"><b>${esc(c.channel_name)}</b><small>slot ${c.channel_idx}${c.channel_name.startsWith("#") ? " · hashtag (key from name)" : c.channel_idx === 0 ? " · public" : " · private key"}</small></span>
          ${c.channel_idx === 0 ? "" : `<button class="danger" data-idx="${c.channel_idx}" data-name="${esc(c.channel_name)}">Remove</button>`}
        </div>`).join("")
      : `<div class="more">No channels.</div>`;
    this._chList.querySelectorAll("button[data-idx]").forEach((b) =>
      b.addEventListener("click", () => this._removeChannel(+b.dataset.idx, b.dataset.name)));
    this._chAdd.disabled = free < 0;
  }

  _chModeChanged() {
    const priv = this._chMode.value === "private";
    this._chKeyRow.hidden = !priv;
    this._chName.placeholder = priv ? "Channel name (e.g. Family)" : "#channel-name (e.g. #florida)";
    if (priv && !this._chKey.value) this._genKey();
  }

  _genKey() {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    this._chKey.value = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }

  async _addChannel() {
    const priv = this._chMode.value === "private";
    let name = this._chName.value.trim();
    if (!name) { this._chStatus.textContent = "Enter a channel name."; return; }
    if (!priv && !name.startsWith("#")) name = "#" + name;
    if (priv && name.startsWith("#")) { this._chStatus.textContent = "Private channel names shouldn't start with # (that makes a hashtag channel)."; return; }
    if (new TextEncoder().encode(name).length > 31) { this._chStatus.textContent = "Name too long (max 31 bytes)."; return; }
    const key = this._chKey.value.trim().toLowerCase().replace(/\s+/g, "");
    if (priv && !/^[0-9a-f]{32}$/.test(key)) { this._chStatus.textContent = "Key must be 32 hex characters (16 bytes)."; return; }
    if ((this._channels || []).some((c) => c.channel_name.toLowerCase() === name.toLowerCase())) {
      this._chStatus.textContent = `${name} is already on the companion.`; return;
    }
    const idx = this._freeIdx;
    if (idx < 0) return;
    this._chAdd.disabled = true;
    this._chStatus.textContent = `Adding ${name} in slot ${idx}…`;
    const cmd = `set_channel ${idx} ${q(name)}` + (priv ? ` ${key}` : "");
    const { err } = await this._exec(cmd).catch((e) => ({ err: e.message || String(e) }));
    if (err) this._chStatus.textContent = `Failed: ${err}`;
    else {
      this._chStatus.textContent = `Added ${name} in slot ${idx}.` + (priv ? " Share the key with the people who should join." : "");
      this._chName.value = "";
      if (priv) this._genKey();
    }
    await this._loadChannels();
    const s = this._chStatus.textContent;
    this._chStatus.textContent = s;
  }

  async _removeChannel(idx, name) {
    if (!confirm(`Remove channel ${name} (slot ${idx}) from the companion?\n\nYou'll stop seeing its messages. You can add it again later (private channels need the key).`)) return;
    this._chStatus.textContent = `Removing ${name}…`;
    const { err } = await this._exec(`set_channel ${idx} "" ${ZERO_KEY}`).catch((e) => ({ err: e.message || String(e) }));
    const msg = err ? `Remove failed: ${err}` : `Removed ${name}.`;
    await this._loadChannels();
    this._chStatus.textContent = msg;
  }

  // ---------- render ----------
  _render() {
    const c = this._config;
    if (!this._root) this._root = this.attachShadow({ mode: "open" });
    this._log = this._loadLog();
    this._root.innerHTML = `
      <style>
        ha-card { padding: 12px 16px 16px; }
        .hdr { display:flex; align-items:center; gap:10px; margin-bottom:8px; flex-wrap: wrap; }
        .title { flex:1; font-size:18px; font-weight:500; }
        .tabs { display:flex; gap:4px; margin-bottom:10px; border-bottom:1px solid var(--divider-color); }
        .tab { background:none; color: var(--secondary-text-color); border-radius: 8px 8px 0 0; padding: 6px 14px; }
        .tab.on { color: var(--primary-color); border-bottom: 2px solid var(--primary-color); }
        select, input {
          font: inherit; font-size: 15px; color: var(--primary-text-color);
          background: var(--input-fill-color, var(--secondary-background-color));
          border: 1px solid var(--divider-color); border-radius: 8px; padding: 7px 10px; min-width: 0;
        }
        .term {
          background: #0d1117; color: #c9d1d9; border-radius: 8px; padding: 8px 10px;
          font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px;
          line-height: 1.45; height: 45vh; min-height: 200px; overflow-y: auto;
          white-space: pre-wrap; word-break: break-word;
        }
        .ln { margin: 0 0 2px; }
        .ts { color: #6e7681; } .who { color: #8b949e; } .cmd { color: #58a6ff; }
        .reply { color: #e6edf3; } .info { color: #8b949e; font-style: italic; } .err { color: #ff7b72; }
        .row { display:flex; gap:8px; margin-top:8px; align-items:center; flex-wrap: wrap; }
        .row input.grow { flex:1; }
        .mono { font-family: ui-monospace, Menlo, Consolas, monospace; }
        button {
          font: inherit; font-weight: 500; border: none; border-radius: 18px; cursor: pointer;
          padding: 7px 16px; background: var(--primary-color); color: var(--text-primary-color, #fff);
        }
        button[disabled] { opacity: .5; cursor: default; }
        button.danger { background: var(--error-color, #db4437); }
        button.ghost, .chip {
          background: var(--secondary-background-color); color: var(--primary-text-color);
          border: 1px solid var(--divider-color); font-weight: 400;
        }
        .chips { display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; }
        .chip { padding: 4px 10px; font-size: 12.5px; border-radius: 14px; }
        .chip.on { background: var(--primary-color); color: var(--text-primary-color, #fff); border-color: var(--primary-color); }
        .help, .status, .count { font-size: 12px; color: var(--secondary-text-color); margin-top: 8px; }
        .status { color: var(--primary-text-color); min-height: 1em; }
        .clear { background: none; color: var(--secondary-text-color); padding: 4px 8px; font-size: 12px; }
        .list { max-height: 50vh; overflow-y: auto; margin-top: 8px; padding-right: 4px; }
        .item { display:flex; align-items:center; gap:10px; padding: 6px 0; border-bottom: 1px solid var(--divider-color); }
        .item .ic { width: 22px; text-align:center; }
        .item .main { flex:1; min-width:0; }
        .item .main small { display:block; color: var(--secondary-text-color); font-size: 12px; }
        .item button { padding: 5px 14px; font-size: 13px; }
        .more { font-size: 12px; color: var(--secondary-text-color); padding: 8px 0; }
        label { font-size: 13px; color: var(--secondary-text-color); display:flex; align-items:center; gap:4px; }
        [hidden] { display: none !important; }
      </style>
      <ha-card>
        <div class="hdr"><span class="title">${esc(c.title)}</span></div>
        <div class="tabs">
          <button class="tab on" data-tab="term">Terminal</button>
          <button class="tab" data-tab="contacts">Contacts</button>
          <button class="tab" data-tab="channels">Channels</button>
        </div>

        <section data-pane="term">
          <div class="row" style="margin-top:0">
            <select class="target">${this._targets.map((t) =>
              `<option value="${t.id}">${esc(t.name)}${t.kind === "companion" ? " (companion)" : " (repeater)"}</option>`).join("")}</select>
            <button class="ghost login">🔑 Login</button>
            <span style="flex:1"></span>
            <button class="clear" title="Clear transcript">Clear</button>
          </div>
          <div class="row loginrow" hidden>
            <input type="password" class="grow pw" placeholder="Repeater admin password" autocomplete="off">
            <label><input type="checkbox" class="remember"> remember on this device</label>
            <button class="dologin">Log in</button>
            <button class="ghost cancel">Cancel</button>
          </div>
          <div class="term" style="margin-top:8px"></div>
          <div class="row">
            <input type="text" class="grow mono cmdin" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
                   enterkeyhint="send" placeholder="command…">
            <button class="run">Run</button>
          </div>
          <div class="chips qc"></div>
          <div class="help"></div>
        </section>

        <section data-pane="contacts" hidden>
          <div class="row" style="margin-top:0">
            <input type="search" class="grow csearch" placeholder="Search name or key…">
            <button class="ghost crefresh">↻</button>
          </div>
          <div class="chips cmode">
            <button class="chip on" data-mode="discovered">Heard, not saved</button>
            <button class="chip" data-mode="added">Saved on companion</button>
          </div>
          <div class="chips ctype">
            <button class="chip on" data-type="all">All</button>
            <button class="chip" data-type="1">💬 Companions</button>
            <button class="chip" data-type="2">📡 Repeaters</button>
            <button class="chip" data-type="3">🏠 Rooms</button>
            <button class="chip" data-type="4">🌡️ Sensors</button>
          </div>
          <div class="count ccount"></div>
          <div class="status cstatus"></div>
          <div class="list clist"></div>
          <div class="help">“Heard” = nodes whose adverts the companion has received. Adding saves them on the companion so you can DM them, trace them, and log in to repeaters/rooms.</div>
        </section>

        <section data-pane="channels" hidden>
          <div class="count chcount"></div>
          <div class="list chlist"></div>
          <div class="row">
            <select class="chmode">
              <option value="hashtag">Hashtag channel (#name — anyone with the name can join)</option>
              <option value="private">Private channel (secret key)</option>
            </select>
          </div>
          <div class="row">
            <input type="text" class="grow chname" placeholder="#channel-name (e.g. #florida)" autocapitalize="off" spellcheck="false">
            <button class="chadd">Add channel</button>
          </div>
          <div class="row chkeyrow" hidden>
            <input type="text" class="grow mono chkey" placeholder="32 hex characters" autocapitalize="off" spellcheck="false">
            <button class="ghost chgen">New key</button>
          </div>
          <div class="status chstatus"></div>
          <div class="help">To join someone else's private channel, choose Private and paste their exact name and key. The companion holds a fixed number of channel slots; slot 0 (Public) can't be removed here.</div>
        </section>
      </ha-card>`;
    const $ = (s) => this._root.querySelector(s);
    // tabs
    this._root.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => this._showTab(b.dataset.tab)));
    // terminal
    this._sel = $(".target");
    this._term = $(".term");
    this._in = $(".cmdin");
    this._btn = $(".run");
    this._chips = $(".qc");
    this._help = $("section[data-pane=term] .help");
    this._loginBtn = $(".login");
    this._loginRow = $(".loginrow");
    this._pw = $(".pw");
    this._remember = $(".remember");
    const saved = localStorage.getItem(LS_KEY + "-target");
    if (saved && this._targets.some((t) => t.id === saved)) this._sel.value = saved;
    this._sel.addEventListener("change", () => {
      localStorage.setItem(LS_KEY + "-target", this._sel.value);
      this._toggleLogin(false);
      this._drawChips();
    });
    this._loginBtn.addEventListener("click", () => this._toggleLogin(this._loginRow.hidden));
    $(".dologin").addEventListener("click", () => this._login());
    $(".cancel").addEventListener("click", () => this._toggleLogin(false));
    this._pw.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this._login(); } });
    this._btn.addEventListener("click", () => this._run());
    $(".clear").addEventListener("click", () => { this._log = []; this._saveLog(); this._drawLog(); });
    this._in.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); this._run(); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        const h = this._hist || [];
        if (!h.length) return;
        e.preventDefault();
        this._hi = Math.max(-1, Math.min(h.length - 1, (this._hi ?? -1) + (e.key === "ArrowUp" ? 1 : -1)));
        this._in.value = this._hi < 0 ? "" : h[this._hi];
      }
    });
    // contacts
    this._cSearch = $(".csearch");
    this._cList = $(".clist");
    this._cCount = $(".ccount");
    this._cStatus = $(".cstatus");
    this._cSearch.addEventListener("input", () => this._drawContacts());
    $(".crefresh").addEventListener("click", () => this._loadContacts());
    this._root.querySelectorAll(".cmode .chip").forEach((b) => b.addEventListener("click", () => {
      this._cMode = b.dataset.mode;
      this._root.querySelectorAll(".cmode .chip").forEach((x) => x.classList.toggle("on", x === b));
      this._drawContacts();
    }));
    this._root.querySelectorAll(".ctype .chip").forEach((b) => b.addEventListener("click", () => {
      this._cType = b.dataset.type;
      this._root.querySelectorAll(".ctype .chip").forEach((x) => x.classList.toggle("on", x === b));
      this._drawContacts();
    }));
    // channels
    this._chList = $(".chlist");
    this._chCount = $(".chcount");
    this._chStatus = $(".chstatus");
    this._chMode = $(".chmode");
    this._chName = $(".chname");
    this._chKey = $(".chkey");
    this._chKeyRow = $(".chkeyrow");
    this._chAdd = $(".chadd");
    this._chMode.addEventListener("change", () => this._chModeChanged());
    $(".chgen").addEventListener("click", () => this._genKey());
    this._chAdd.addEventListener("click", () => this._addChannel());

    this._drawChips();
    this._drawLog();
  }

  _showTab(tab) {
    this._root.querySelectorAll(".tab").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
    this._root.querySelectorAll("section[data-pane]").forEach((s) => (s.hidden = s.dataset.pane !== tab));
    if (tab === "contacts") this._loadContacts();
    if (tab === "channels") this._loadChannels();
  }

  _drawChips() {
    const kind = this._target.kind;
    this._loginBtn.hidden = kind !== "repeater";
    this._chips.innerHTML = "";
    const extra = kind === "companion"
      ? this._targets.filter((x) => x.kind === "repeater").map((x) => [`📡 ${x.name} status`, `req_status_sync ${x.prefix}`])
      : [];
    for (const [label, cmd] of [...extra, ...QUICK[kind]]) {
      const b = document.createElement("button");
      b.className = "chip";
      b.textContent = label;
      b.title = cmd;
      b.addEventListener("click", () => this._run(cmd));
      this._chips.appendChild(b);
    }
    this._help.textContent = HELP[kind] + " Tap a chip to run it; ↑/↓ recalls history.";
  }

  _drawLog() {
    if (!this._term) return;
    const fmtT = (t) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    this._term.innerHTML = this._log.length
      ? this._log.map((l) => {
          const pre = `<span class="ts">${fmtT(l.t)}</span> <span class="who">${esc(l.who)}</span> `;
          if (l.kind === "cmd") return `<div class="ln">${pre}<span class="cmd">&gt; ${esc(l.text)}</span></div>`;
          return `<div class="ln">${pre}<span class="${l.kind}">${esc(l.text)}</span></div>`;
        }).join("")
      : `<div class="ln info">Pick a node, type a command, press Enter.</div>`;
    this._term.scrollTop = this._term.scrollHeight;
  }
}

customElements.define("meshcore-cli-card", MeshcoreCliCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "meshcore-cli-card",
  name: "MeshCore CLI",
  description: "Terminal, contacts and channels for MeshCore via the HA integration",
});
