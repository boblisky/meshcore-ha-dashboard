// meshcore-compose-card: multi-line message box + Send for the MeshCore dashboard.
// Writes the text into text.meshcore_message, then calls meshcore.send_ui_message
// (which sends to whatever "Send to" / Channel / Contact is picked above).
// Enter = new line, Ctrl/Cmd+Enter = send. Clears the box after a successful send.
class MeshcoreComposeCard extends HTMLElement {
  setConfig(config) {
    this._config = Object.assign(
      { entity: "text.meshcore_message", max: 200, rows: 3, placeholder: "Type a message…" },
      config
    );
    if (this._root) this._render();
  }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) this._render();
  }

  getCardSize() {
    return 3;
  }

  _render() {
    const c = this._config;
    if (!this._root) this._root = this.attachShadow({ mode: "open" });
    this._root.innerHTML = `
      <style>
        ha-card { padding: 12px 16px 16px; }
        textarea {
          box-sizing: border-box; width: 100%; resize: vertical;
          min-height: ${c.rows * 1.5 + 1}em; max-height: 40vh;
          font: inherit; font-size: 16px; line-height: 1.5;
          padding: 8px 10px; border-radius: 8px;
          color: var(--primary-text-color);
          background: var(--input-fill-color, var(--secondary-background-color));
          border: 1px solid var(--divider-color);
        }
        textarea:focus { outline: none; border-color: var(--primary-color); }
        .row { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
        .count { flex: 1; font-size: 12px; color: var(--secondary-text-color); }
        .count.over { color: var(--error-color); font-weight: bold; }
        .status { font-size: 12px; color: var(--secondary-text-color); }
        .status.err { color: var(--error-color); }
        button {
          display: inline-flex; align-items: center; gap: 6px;
          padding: 8px 18px; border: none; border-radius: 18px; cursor: pointer;
          font: inherit; font-weight: 500;
          background: var(--primary-color); color: var(--text-primary-color, #fff);
        }
        button[disabled] { opacity: .5; cursor: default; }
        ha-icon { --mdc-icon-size: 18px; }
      </style>
      <ha-card>
        <textarea placeholder="${c.placeholder}" rows="${c.rows}"></textarea>
        <div class="row">
          <span class="count"></span>
          <span class="status"></span>
          <button><ha-icon icon="mdi:send"></ha-icon>Send</button>
        </div>
      </ha-card>`;
    this._ta = this._root.querySelector("textarea");
    this._btn = this._root.querySelector("button");
    this._cnt = this._root.querySelector(".count");
    this._st = this._root.querySelector(".status");
    this._ta.addEventListener("input", () => this._update());
    this._ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this._send();
      }
    });
    this._btn.addEventListener("click", () => this._send());
    this._update();
  }

  _bytes(s) {
    return new TextEncoder().encode(s).length;
  }

  _update() {
    const text = this._ta.value;
    const n = this._bytes(text);
    const max = this._config.max;
    this._cnt.textContent = `${n} / ${max} bytes`;
    this._cnt.classList.toggle("over", n > max);
    this._btn.disabled = this._busy || !text.trim() || n > max;
  }

  async _send() {
    const text = this._ta.value.replace(/\s+$/, "");
    if (!text.trim() || this._busy || this._bytes(text) > this._config.max) return;
    this._busy = true;
    this._update();
    this._st.className = "status";
    this._st.textContent = "Sending…";
    try {
      await this._hass.callService("text", "set_value", {
        entity_id: this._config.entity,
        value: text,
      });
      const data = {};
      if (this._config.entry_id) data.entry_id = this._config.entry_id;
      await this._hass.callService("meshcore", "send_ui_message", data);
      this._ta.value = "";
      this._st.textContent = "Sent ✓";
      setTimeout(() => {
        if (this._st.textContent === "Sent ✓") this._st.textContent = "";
      }, 4000);
    } catch (err) {
      this._st.className = "status err";
      this._st.textContent = "Failed: " + (err && err.message ? err.message : err);
    } finally {
      this._busy = false;
      this._update();
    }
  }
}

customElements.define("meshcore-compose-card", MeshcoreComposeCard);
window.customCards = window.customCards || [];
window.customCards.push({
  type: "custom:meshcore-compose-card",
  name: "MeshCore compose",
  description: "Multi-line MeshCore message box with Send button",
});
