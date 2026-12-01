#!/usr/bin/env python3
"""Tillämpar en favoritändring från ett GitHub-ärende på data/favorites.json.

Körs av .github/workflows/favorites.yml. Ärendets text innehåller ett
```json-block med {"op": "add"|"update"|"delete", ...}. Allt valideras strikt
eftersom vem som helst kan skapa ett ärende.

Skriver resultatet (ett kort meddelande på svenska) till filen i $RESULT_FILE
och avslutar med kod 0 vid lyckad ändring, 1 vid ogiltig förfrågan.
"""
import datetime
import json
import os
import re
import secrets
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAV = os.path.join(ROOT, "data", "favorites.json")

ACTIVITIES = {"bike": {"trekking", "fastbike", "safety", "shortest"}, "run": {"hiking-beta", "shortest"}}
LAT, LON = (55.0, 69.5), (10.0, 24.5)  # Sverige, ungefär
MAX_POINTS = 25
MAX_FAVS = 500


class Invalid(Exception):
    pass


def clean_text(v, maxlen, field, required=False):
    if v is None:
        v = ""
    if not isinstance(v, str):
        raise Invalid(f"{field} måste vara text")
    v = re.sub(r"[\x00-\x1f\x7f]", " ", v).strip()
    if required and not v:
        raise Invalid(f"{field} saknas")
    if len(v) > maxlen:
        raise Invalid(f"{field} är för lång (max {maxlen} tecken)")
    return v


def clean_number(v, lo, hi):
    if isinstance(v, bool) or not isinstance(v, (int, float)):
        return None
    if not (lo <= v <= hi):
        return None
    return round(float(v), 1)


def clean_favorite(f):
    if not isinstance(f, dict):
        raise Invalid("favorite saknas")
    activity = f.get("activity")
    if activity not in ACTIVITIES:
        raise Invalid("ogiltig aktivitet")
    profile = f.get("profile")
    if profile not in ACTIVITIES[activity]:
        raise Invalid("ogiltig profil")
    pts = f.get("points")
    if not isinstance(pts, list) or not (2 <= len(pts) <= MAX_POINTS):
        raise Invalid(f"rutten måste ha 2–{MAX_POINTS} punkter")
    points = []
    for p in pts:
        if not (isinstance(p, list) and len(p) == 2 and all(isinstance(x, (int, float)) and not isinstance(x, bool) for x in p)):
            raise Invalid("ogiltig punkt")
        lat, lon = p
        if not (LAT[0] <= lat <= LAT[1] and LON[0] <= lon <= LON[1]):
            raise Invalid("punkt utanför Sverige")
        points.append([round(lat, 6), round(lon, 6)])
    stats = {}
    s = f.get("stats") or {}
    if isinstance(s, dict):
        for k, lo, hi in (("dist", 0, 1e6), ("up", 0, 1e5), ("down", 0, 1e5), ("signals", 0, 1e4), ("time", 0, 1e6)):
            v = clean_number(s.get(k), lo, hi)
            if v is not None:
                stats[k] = v
    return {
        "name": clean_text(f.get("name"), 80, "Namn", required=True),
        "note": clean_text(f.get("note"), 500, "Anteckning"),
        "activity": activity,
        "profile": profile,
        "points": points,
        "stats": stats,
    }


def parse_request(body):
    m = re.search(r"```json\s*(\{.*?\})\s*```", body or "", re.S)
    if not m:
        raise Invalid("hittade inget ```json-block i ärendet")
    if len(m.group(1)) > 20000:
        raise Invalid("för stor förfrågan")
    try:
        return json.loads(m.group(1))
    except json.JSONDecodeError as e:
        raise Invalid(f"ogiltig JSON: {e}") from None


def md(name):
    """Namn i svarskommentaren: undvik @-omnämnanden och markdown."""
    return re.sub(r"([\\`*_\[\]<>#|])", r"\\\1", name).replace("@", "@\u200b")


def apply(req, db, user, now):
    op = req.get("op")
    favs = db["favorites"]
    if op == "add":
        if len(favs) >= MAX_FAVS:
            raise Invalid("max antal favoriter uppnått")
        fav = clean_favorite(req.get("favorite"))
        fav.update(id=secrets.token_hex(4), created=now, updated=now, created_by=user, updated_by=user)
        favs.append(fav)
        return f"Favoriten **{md(fav['name'])}** är sparad."
    fid = req.get("id")
    if not isinstance(fid, str) or not re.fullmatch(r"[0-9a-f]{8}", fid):
        raise Invalid("ogiltigt id")
    idx = next((i for i, f in enumerate(favs) if f["id"] == fid), None)
    if idx is None:
        raise Invalid("favoriten finns inte (redan borttagen?)")
    if op == "update":
        fav = clean_favorite(req.get("favorite"))
        old = favs[idx]
        fav.update(id=fid, created=old.get("created"), created_by=old.get("created_by"), updated=now, updated_by=user)
        favs[idx] = fav
        return f"Favoriten **{md(fav['name'])}** är uppdaterad."
    if op == "delete":
        name = favs.pop(idx)["name"]
        return f"Favoriten **{md(name)}** är borttagen."
    raise Invalid("okänd operation")


def main():
    event = json.load(open(os.environ["GITHUB_EVENT_PATH"]))
    issue = event["issue"]
    user = issue["user"]["login"]
    result_file = os.environ.get("RESULT_FILE", "/dev/stdout")
    now = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    try:
        db = json.load(open(FAV)) if os.path.exists(FAV) else {"favorites": []}
    except json.JSONDecodeError:
        db = {"favorites": []}
    try:
        msg = apply(parse_request(issue.get("body")), db, user, now)
    except Invalid as e:
        open(result_file, "w").write(f"❌ Ändringen kunde inte genomföras: {e}.")
        sys.exit(1)
    db["updated"] = now
    with open(FAV, "w") as f:
        json.dump(db, f, ensure_ascii=False, indent=1)
        f.write("\n")
    open(result_file, "w").write(f"✅ {msg} Det syns på sidan inom någon minut.")


if __name__ == "__main__":
    main()
