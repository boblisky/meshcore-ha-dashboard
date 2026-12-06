// MeshCore message history card for the MeshCore dashboard (History tab).
// Searches every MeshCore message (text, sender, or repeaters on the route) Home Assistant has recorded, through
// shell_command.meshcore_history (packages/meshcore_history.yaml).
//
//   type: custom:meshcore-history-card
//   title: Message history          (optional)
//   channels: [Public, MyChannel]   (optional; channels seen in results are added)

const DAYS = [[1, "Last 24 hours"], [7, "Last 7 days"], [30, "Last 30 days"], [100, "Last 100 days"], [400, "Everything kept"]];
const LIMIT = 200;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function miles(a, b, c, d) {
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * 3958.8 * Math.asin(Math.sqrt(h));
}

class MeshCoreHistoryCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._channels = new Set(this._config.channels || []);
    try { JSON.parse(localStorage.getItem("meshcore-history-channels") || "[]").forEach((c) => this._channels.add(c)); } catch (e) { /* ignore */ }
    this._results = null;
    this._busy = false;
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._built) { this._build(); this._search(); }
  }

  getCardSize() { return 10; }

  _build() {
    this._built = true;
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        ha-card { padding: 12px 16px 16px; }
        .title { font-size: 1.3em; font-weight: 500; margin: 4px 0 10px; }
        .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 8px; }
        input, select, button { font: inherit; color: var(--primary-text-color); background: var(--card-background-color);
          border: 1px solid var(--divider-color); border-radius: 6px; padding: 6px 8px; }
        input { flex: 1 1 180px; min-width: 120px; }
        button { cursor: pointer; background: var(--primary-color); color: var(--text-primary-color, #fff); border: none; padding: 6px 14px; }
        button.sec { background: var(--secondary-background-color); color: var(--primary-text-color); }
        .info { color: var(--secondary-text-color); font-size: 0.85em; margin: 4px 0 8px; }
        .list { max-height: 70vh; overflow-y: auto; padding-right: 6px; }
        .m { border-top: 1px solid var(--divider-color); padding: 7px 0; }
        .h { font-size: 0.85em; color: var(--secondary-text-color); }
        .h b { color: var(--primary-text-color); }
        .ch { display: inline-block; padding: 0 6px; border-radius: 8px; background: var(--secondary-background-color); font-size: 0.9em; }
        .t { margin: 3px 0; white-space: pre-wrap; word-break: break-word; }
        .r { font-size: 0.8em; color: var(--secondary-text-color); }
        .r a { color: var(--primary-color); text-decoration: none; }
        mark { background: rgba(255, 200, 0, 0.35); color: inherit; border-radius: 2px; }
        .err { color: var(--error-color); }
      </style>
      <ha-card>
        <div class="title">${esc(this._config.title || "Message history")}</div>
        <div class="bar">
          <input id="q" placeholder="Search text, sender or repeater…" />
          <select id="ch"></select>
          <select id="days">${DAYS.map(([d, l]) => `<option value="${d}" ${d === 30 ? "selected" : ""}>${l}</option>`).join("")}</select>
          <button id="go">Search</button>
          <button id="clr" class="sec">Clear</button>
        </div>
        <div class="info" id="info"></div>
        <div class="list" id="list"></div>
      </ha-card>`;
    this._$ = (id) => root.getElementById(id);
    this._fillChannels();
    this._$("go").onclick = () => this._search();
    this._$("clr").onclick = () => { this._$("q").value = ""; this._$("ch").value = ""; this._search(); };
    this._$("q").onkeydown = (e) => { if (e.key === "Enter") this._search(); };
    this._$("ch").onchange = () => this._search();
    this._$("days").onchange = () => this._search();
  }

  _fillChannels() {
    const sel = this._$("ch");
    const cur = sel.value;
    const chans = [...this._channels].filter((c) => c && c !== "DM" && c !== "?").sort((a, b) => a.localeCompare(b));
    sel.innerHTML = `<option value="">All channels + DMs</option><option value="DM">🔒 Direct messages</option>` +
      chans.map((c) => `<option value="${esc(c)}">#${esc(c)}</option>`).join("");
    sel.value = cur;
  }

  async _search() {
    if (this._busy) return;
    this._busy = true;
    const q = this._$("q").value.trim();
    const ch = this._$("ch").value;
    const days = Number(this._$("days").value);
    this._$("info").textContent = "Searching…";
    // Repeaters whose name contains the search (or whose ID starts with it):
    // messages routed through them match too.
    const ql = q.toLowerCase();
    const vias = ql.length < 2 ? [] : this._nodes().filter((x) => x.n.toLowerCase().includes(ql) ||
      (/^[0-9a-f]{2,}$/.test(ql) && x.k.startsWith(ql)));
    this._vias = vias.length <= 100 ? vias : [];
    this._viaTooMany = vias.length > 100;
    try {
      const res = await this._hass.callWS({
        type: "call_service", domain: "shell_command", service: "meshcore_history",
        service_data: { text: q, channel: ch, days, limit: LIMIT, via: this._vias.map((x) => x.k).join(",") },
        return_response: true,
      });
      const r = res && res.response;
      if (!r || r.returncode !== 0) throw new Error((r && (r.stderr || `exit ${r.returncode}`)) || "no response");
      const d = JSON.parse(r.stdout);
      if (d.error) throw new Error(d.error);
      let added = false;
      for (const m of d.messages) if (!m.dm && m.ch && !this._channels.has(m.ch)) { this._channels.add(m.ch); added = true; }
      if (added) {
        localStorage.setItem("meshcore-history-channels", JSON.stringify([...this._channels]));
        this._fillChannels();
      }
      this._render(d, q);
    } catch (e) {
      this._$("info").innerHTML = `<span class="err">Search failed: ${esc(e.message || e)}</span>`;
    } finally {
      this._busy = false;
    }
  }

  // ---- hop IDs -> repeater names (same idea as meshcore.jinja: work back from
  // home, picking the matching repeater closest to the next hop).
  _nodes() {
    if (this._nodeCache && Date.now() - this._nodeCache.t < 60000) return this._nodeCache.l;
    const l = Object.values(this._hass.states).filter((s) => s.entity_id.startsWith("binary_sensor.") &&
      s.attributes.pubkey_prefix && ["Repeater", "Room Server"].includes(s.attributes.node_type_str))
      .map((s) => ({ k: String(s.attributes.pubkey_prefix).toLowerCase(), n: s.attributes.adv_name || String(s.attributes.pubkey_prefix).slice(0, 6),
        lat: Number(s.attributes.adv_lat) || 0, lon: Number(s.attributes.adv_lon) || 0 }));
    this._nodeCache = { t: Date.now(), l };
    return l;
  }

  _hops(path) {
    if (!path || !path.p) return [];
    const w = 2 * (path.hs || 1);
    const ids = [];
    for (let i = 0; i + w <= path.p.length; i += w) ids.push(path.p.slice(i, i + w).toLowerCase());
    const home = this._hass.states["zone.home"];
    let ref = home ? [home.attributes.latitude, home.attributes.longitude] : null;
    const out = [];
    for (const h of ids.reverse()) {
      const c = this._nodes().filter((x) => x.k.startsWith(h)).map((x) => ({
        ...x, d: ref && (x.lat || x.lon) ? miles(ref[0], ref[1], x.lat, x.lon) : 99999 }))
        .sort((a, b) => a.d - b.d);
      if (!c.length) { out.unshift({ h }); continue; }
      const best = c[0];
      const alt = best.d < 99999 ? c.slice(1).filter((x) => x.d < 99999 && x.d <= best.d * 1.6 + 10 && x.n !== best.n).slice(0, 3) : [];
      out.unshift({ h, best, alt });
      if (best.lat || best.lon) ref = [best.lat, best.lon];
    }
    return out;
  }

  _link(x) {
    return (x.lat || x.lon) ? `<a href="https://www.google.com/maps?q=${x.lat},${x.lon}" target="_blank" rel="noopener">${esc(x.n)}</a>` : esc(x.n);
  }

  _route(path, hit = []) {
    const hops = this._hops(path);
    if (!hops.length) return "";
    return hops.map((p) => {
      const s = !p.best ? `[${esc(p.h)}]`
        : this._link(p.best) + (p.alt.length ? `? <small>or ${p.alt.map((a) => this._link(a)).join(" / ")}</small>` : "");
      return hit.includes(p.h) ? `<mark>${s}</mark>` : s;
    }).join(" → ");
  }

  _render(d, q) {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hl = (s) => {
      let t = esc(s);
      for (const w of words) t = t.replace(new RegExp(esc(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), (m) => `<mark>${m}</mark>`);
      return t;
    };
    const span = DAYS.find(([x]) => x === d.days);
    this._$("info").textContent = d.total === 0 ? "No messages found."
      : `${d.total} message${d.total === 1 ? "" : "s"} found (${span ? span[1].toLowerCase() : d.days + " days"})` +
        (d.total > d.shown ? `, showing the newest ${d.shown}. Narrow the search to see older ones.` : ".") +
      (this._vias.length ? ` Includes messages via ${this._vias.length === 1 ? "repeater" : this._vias.length + " repeaters"}: ` +
        this._vias.slice(0, 5).map((x) => x.n).join(", ") + (this._vias.length > 5 ? ", …" : "") +
        " (highlighted on the route)." : "") +
      (this._viaTooMany ? " (Too many repeaters match to search routes; type more of the name.)" : "");
    this._$("list").innerHTML = d.messages.map((m) => {
      const when = new Date(m.t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
      const where = m.dm ? `🔒 ${m.out ? "to " + esc(m.to || "?") : "DM"}` : `<span class="ch">#${esc(m.ch)}</span>`;
      let route = "";
      if (m.out) {
        const hit = m.hit || [];
        const via = [...new Set((m.via || []).map((v) => { const h = this._hops(v); const l = h[h.length - 1]; if (!l) return null;
          const s = l.best ? this._link(l.best) : `[${esc(l.h)}]`; return hit.includes(l.h) ? `<mark>${s}</mark>` : s; }).filter(Boolean))];
        route = m.heard == null ? "" : `📡 relayed by ${m.heard} repeater${m.heard === 1 ? "" : "s"}${via.length ? " · heard via " + via.join(", ") : ""}`;
      } else {
        const r = this._route(m.path, m.hit || []);
        const bits = [];
        if (r) bits.push(`📍 ${r}`); else if (m.hc === 0) bits.push("📶 heard directly");
        if (m.hc != null) bits.push(`${m.hc} hop${m.hc === 1 ? "" : "s"}`);
        if (m.snr != null) bits.push(`SNR ${m.snr}`);
        route = bits.join(" · ");
      }
      return `<div class="m"><div class="h">${esc(when)} · ${where} · <b>${m.out ? "Me" : hl(m.from)}</b></div>
        <div class="t">${hl(m.text)}</div>${route ? `<div class="r">${route}</div>` : ""}</div>`;
    }).join("");
  }
}

customElements.define("meshcore-history-card", MeshCoreHistoryCard);
window.customCards = window.customCards || [];
window.customCards.push({ type: "meshcore-history-card", name: "MeshCore message history", description: "Search all recorded MeshCore messages" });
