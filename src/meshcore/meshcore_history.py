#!/usr/bin/env python3
"""MeshCore message history search for the MeshCore dashboard.

Reads meshcore_message events from Home Assistant's own SQLite database
(read-only) and prints matching messages as JSON. Called by
shell_command.meshcore_history; arguments are base64-encoded so any text is safe:

  meshcore_history.py t=<b64 text> c=<b64 channel> d=<days> n=<limit>

t (text)    : words that must all appear in the message or sender name (blank = any)
c (channel) : channel name, "DM" for direct messages, or blank for all
d (days)    : how far back to search (1-400)
n (limit)   : max messages returned, newest first (1-500)
"""
import ast
import base64
import json
import os
import sqlite3
import sys
import time

DB = os.environ.get("MESHCORE_HISTORY_DB", "/config/home-assistant_v2.db")


def b64(s):
    try:
        return base64.b64decode(s.encode()).decode("utf-8", "replace").strip()
    except Exception:
        return ""


def as_list(v):
    if isinstance(v, list):
        return v
    if isinstance(v, str) and v.startswith("["):
        try:
            return ast.literal_eval(v)
        except Exception:
            return []
    return []


def truthy(v):
    return v is True or str(v).lower() == "true" or v == 1


def path_of(r):
    return {"p": r.get("path") or "", "hs": int(r.get("path_hash_size") or 1),
            "snr": r.get("snr"), "rssi": r.get("rssi")}


def main():
    a = dict(x.split("=", 1) for x in sys.argv[1:] if "=" in x)
    words = [w for w in b64(a.get("t", "")).lower().split() if w]
    chan = b64(a.get("c", ""))
    days = min(max(int(a["d"]), 1), 400) if a.get("d", "").isdigit() else 30
    limit = min(max(int(a["n"]), 1), 500) if a.get("n", "").isdigit() else 200
    since = time.time() - days * 86400

    db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=10)
    types = dict(db.execute("select event_type, event_type_id from event_types "
                            "where event_type in ('meshcore_message','meshcore_delivery_update')"))
    q = ("select e.time_fired_ts, ed.shared_data from events e join event_data ed on e.data_id = ed.data_id "
         "where e.event_type_id = ? and e.time_fired_ts > ? order by e.time_fired_ts desc")

    out, total = [], 0
    for ts, raw in db.execute(q, (types.get("meshcore_message", -1), since)):
        d = json.loads(raw)
        dm = d.get("message_type") == "direct"
        ch = "DM" if dm else (d.get("channel") or "?")
        if chan and chan.lower() != ch.lower():
            continue
        text = str(d.get("message") or "")
        who = str(d.get("sender_name") or (d.get("pubkey_prefix") or "?")[:6])
        hay = (text + " " + who + " " + str(d.get("receiver_name") or "")).lower()
        if any(w not in hay for w in words):
            continue
        total += 1
        if len(out) >= limit:
            continue
        rx = [path_of(r) for r in as_list(d.get("rx_log_data"))]
        out.append({
            "t": d.get("timestamp") or ts, "ch": ch, "dm": dm, "out": truthy(d.get("outgoing")),
            "from": who, "to": d.get("receiver_name"), "text": text,
            "hc": d.get("hop_count"), "snr": d.get("snr"),
            "path": rx[0] if rx else None, "id": d.get("send_id"),
        })

    # Own messages: add how many repeaters relayed them and the paths they were heard on.
    ids = {m["id"]: m for m in out if m["out"] and m["id"]}
    if ids and "meshcore_delivery_update" in types:
        for ts, raw in db.execute(q, (types["meshcore_delivery_update"], since - 3600)):
            d = json.loads(raw)
            m = ids.get(d.get("send_id"))
            if m is None or "heard" in m:
                continue  # newest update first; keep it
            m["heard"] = int(d.get("repeater_count") or 0)
            m["via"] = [path_of(r) for r in as_list(d.get("rx_log_data"))]

    print(json.dumps({"total": total, "shown": len(out), "days": days, "messages": out},
                     ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # report instead of a bare non-zero exit
        print(json.dumps({"error": f"{type(e).__name__}: {e}"}))
