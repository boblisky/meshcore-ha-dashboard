#!/usr/bin/env python3
"""Generate a personalised copy of the MeshCore HA dashboard.

Fills in your companion / repeater names and keys, notification target and
channels, then writes ready-to-copy files into ./output/:

  output/config/packages/meshcore_*.yaml      -> <HA config>/packages/
  output/config/custom_templates/meshcore.jinja -> <HA config>/custom_templates/
  output/config/www/meshcore-*.js             -> <HA config>/www/
  output/config/meshcore/meshcore_history.py  -> <HA config>/meshcore/
  output/dashboard.yaml                       -> paste into the dashboard's Raw configuration editor
  output/configuration_snippet.yaml           -> merge into configuration.yaml

Only uses the Python standard library (PyYAML is used for nicer dashboard
output if it happens to be installed). Run:  python3 setup.py
Re-run any time; answers are remembered in settings.json.
"""
import json
import os
import re
import shutil
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, "src")
OUT = os.path.join(HERE, "output")
SETTINGS = os.path.join(HERE, "settings.json")


def ha_slug(text):
    """Approximation of Home Assistant's slugify() used in entity IDs."""
    t = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "_", t.lower()).strip("_")


def chan_slug(name):
    """Same rule the notify automation uses for its per-channel switches."""
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_")


def ask(prompt, default="", check=None, optional=False):
    while True:
        shown = f" [{default}]" if default else (" (blank to skip)" if optional else "")
        val = input(f"{prompt}{shown}: ").strip() or default
        if not val and optional:
            return ""
        if not val:
            print("  required")
            continue
        if check and not check(val):
            continue
        return val


def hex_key(n):
    def chk(v):
        if re.fullmatch(r"[0-9a-fA-F]{%d,}" % n, v):
            return True
        print(f"  needs at least {n} hex characters (0-9, a-f)")
        return False
    return chk


def yes(v):
    return str(v).lower() in ("y", "yes", "true", "1")


def gather():
    s = {}
    if os.path.exists(SETTINGS):
        s = json.load(open(SETTINGS))
        print(f"Loaded previous answers from settings.json (press Enter to keep).\n")
    print("Companion = the radio Home Assistant connects to (TCP / USB / BLE).")
    print("Find its public key under Settings > Devices > (your companion) or in the MeshCore app.\n")
    s["companion_name"] = ask("Companion name (exactly as advertised)", s.get("companion_name", ""))
    s["companion_key"] = ask("Companion public key (first 12+ hex chars)", s.get("companion_key", ""), hex_key(12)).lower()
    print("\nRepeater = a repeater you added in the integration's repeater settings (optional).")
    s["repeater_name"] = ask("Repeater name", s.get("repeater_name", ""), optional=True)
    if s["repeater_name"]:
        s["repeater_key"] = ask("Repeater public key (first 12+ hex chars)", s.get("repeater_key", ""), hex_key(12)).lower()
    else:
        s["repeater_key"] = ""
    print("\nPhone notifications use a notify action such as mobile_app_my_iphone")
    print("(Developer tools > Actions, search 'notify.').")
    s["notify"] = ask("Notify action name, without 'notify.'", s.get("notify", ""), optional=True)
    s["notify"] = s["notify"].removeprefix("notify.")
    if s["notify"]:
        s["channels"] = ask("Channel names to offer notification switches for (comma separated)",
                            s.get("channels", "Public"))
    s["auto_entities"] = ask("Is the auto-entities card installed (HACS)? Used for the repeater map (y/n)",
                             s.get("auto_entities", "y"))
    s["entry_id"] = ask("Config entry ID (only if you have MORE than one MeshCore companion)",
                        s.get("entry_id", ""), optional=True)
    json.dump(s, open(SETTINGS, "w"), indent=2)
    return s


def subst(text, rep):
    for k, v in rep.items():
        text = text.replace(k, v)
    return text


def main():
    s = gather()
    has_rep = bool(s.get("repeater_name"))
    has_notify = bool(s.get("notify"))
    rep = {
        "%%C_KEY%%": s["companion_key"][:12],
        "%%C_ID%%": s["companion_key"][:6],
        "%%C_SLUG%%": ha_slug(s["companion_name"]),
        "%%C_NAME%%": s["companion_name"],
        "%%NOTIFY%%": s.get("notify", ""),
    }
    if has_rep:
        rep.update({
            "%%R_KEY%%": s["repeater_key"][:12],
            "%%R_ID%%": s["repeater_key"][:10],
            "%%R_SLUG%%": ha_slug(s["repeater_name"]),
            "%%R_NAME%%": s["repeater_name"],
        })
    channels = [c.strip() for c in s.get("channels", "").split(",") if c.strip()]

    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    cfg = os.path.join(OUT, "config")

    # ---- packages / templates / cards
    skip = set()
    if not has_notify:
        skip |= {"meshcore_notify.yaml", "meshcore_alerts.yaml"}
    if not has_rep:
        skip.add("meshcore_alerts.yaml")
    for sub in ("packages", "custom_templates", "www", "meshcore"):
        os.makedirs(os.path.join(cfg, sub), exist_ok=True)
        for name in sorted(os.listdir(os.path.join(SRC, sub))):
            if name in skip:
                continue
            text = open(os.path.join(SRC, sub, name), encoding="utf-8").read()
            if name == "meshcore_notify.yaml":
                block = "".join(
                    f"  meshcore_notify_ch_{chan_slug(c)}:\n    name: \"Channel: {c}\"\n    icon: mdi:pound\n"
                    for c in channels)
                text = text.replace("%%CHANNEL_BOOLEANS%%\n", block)
            if s.get("entry_id") and name.endswith(".yaml"):
                text = re.sub(r"(action: meshcore\.execute_command\n\s*data:\n)(\s*)",
                              lambda m: m.group(1) + m.group(2) + "entry_id: " + s["entry_id"] + "\n" + m.group(2), text)
            open(os.path.join(cfg, sub, name), "w", encoding="utf-8").write(subst(text, rep))

    # ---- dashboard
    dash = json.loads(open(os.path.join(SRC, "dashboard.template.json"), encoding="utf-8").read())

    def keep(card):
        blob = json.dumps(card)
        if not has_rep and card.get("type") == "custom:meshcore-cli-card":
            card["repeaters"] = []
            return True
        if not has_notify and card.get("title") == "Phone notifications":
            return False
        if card.get("type") in ("vertical-stack", "horizontal-stack"):
            card["cards"] = [c for c in card.get("cards", []) if keep(c)]
            return bool(card["cards"])
        return has_rep or "%%R_" not in blob

    for v in dash["views"]:
        v["cards"] = [c for c in v.get("cards", []) if keep(c)]
        for i, c in enumerate(v["cards"]):
            if c.get("type") == "map":
                if yes(s.get("auto_entities", "y")):
                    v["cards"][i] = {
                        "type": "custom:auto-entities",
                        "card": {k: val for k, val in c.items() if k != "entities"},
                        "filter": {"include": [{
                            "entity_id": "binary_sensor.meshcore_*_contact",
                            "attributes": {"node_type_str": "Repeater"},
                        }]},
                    }
                else:
                    c["entities"] = []
            if c.get("title") == "Phone notifications":
                ents = []
                for e in c["entities"]:
                    if e == "%%NOTIFY_CHANNELS%%":
                        ents += [{"entity": f"input_boolean.meshcore_notify_ch_{chan_slug(ch)}", "name": ch}
                                 for ch in channels]
                    else:
                        ents.append(e)
                c["entities"] = ents
            if s.get("entry_id") and c.get("type") in ("custom:meshcore-cli-card",):
                c["entry_id"] = s["entry_id"]
        v["cards"] = [c for c in v["cards"] if not (c.get("type") == "map" and not c.get("entities"))]
    if not has_rep:
        dash["views"] = [v for v in dash["views"] if v.get("path") != "repeater"]

    def fix(o):
        if isinstance(o, dict):
            if s.get("entry_id") and o.get("perform_action") == "meshcore.execute_command":
                o.setdefault("data", {})["entry_id"] = s["entry_id"]
            if s.get("entry_id") and o.get("type") == "custom:meshcore-compose-card":
                o["entry_id"] = s["entry_id"]
            for val in o.values():
                fix(val)
        elif isinstance(o, list):
            for val in o:
                fix(val)
    fix(dash)

    text = subst(json.dumps(dash, indent=2, ensure_ascii=False), rep)
    left = sorted(set(re.findall(r"%%[A-Z_]+%%", text)))
    if left:
        print("WARNING: unfilled placeholders in dashboard:", left)
    try:
        import yaml  # optional

        class D(yaml.SafeDumper):
            pass

        def _str(dumper, data):
            style = "|" if "\n" in data else None
            return dumper.represent_scalar("tag:yaml.org,2002:str", data, style=style)
        D.add_representer(str, _str)
        out = yaml.dump(json.loads(text), Dumper=D, sort_keys=False, allow_unicode=True, width=200)
    except ImportError:
        out = text  # JSON is valid YAML; the raw editor accepts it
    open(os.path.join(OUT, "dashboard.yaml"), "w", encoding="utf-8").write(out)

    # ---- configuration.yaml snippet
    open(os.path.join(OUT, "configuration_snippet.yaml"), "w").write(
        "# Merge into configuration.yaml (see README).\n"
        "homeassistant:\n"
        "  packages: !include_dir_named packages\n\n"
        "recorder:\n"
        "  exclude:\n"
        "    event_types:\n"
        "      - meshcore_raw_event   # very chatty, bloats the database\n"
        "      - call_service         # keeps CLI login passwords out of the database\n"
        "    entities:\n"
        "      - sensor.meshcore_message_log\n"
        "      - sensor.meshcore_advert_log\n"
        "      - sensor.meshcore_trace_targets\n")

    print("\nDone. Files are in ./output — see README.md 'Install' for where each goes.")
    print("Entity IDs were guessed from your node names:")
    print(f"  companion: sensor.meshcore_{rep['%%C_ID%%']}_battery_percentage_{rep['%%C_SLUG%%']}")
    if has_rep:
        print(f"  repeater:  binary_sensor.meshcore_{rep['%%R_ID%%']}_online_{rep['%%R_SLUG%%']}")
    print("Check they exist in Developer tools > States; if not, see README 'Troubleshooting'.")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(1)
