"""Re-map ordered card art (encounters, perils, events, missions, shadow, corruption) to catalog ids by OCR.

extract-art.py maps these decks by vmod *order*, which is not the catalog order, so art and
text can disagree. This script OCRs each image (Windows OCR via `pip install winocr`),
matches it to the catalog card with the most similar name + effect text (one-to-one), and
rewrites those sections of assets/art-manifest.json. OCR text is cached in
scripts/.art-ocr-cache.json. Needs the locally extracted art in public/dev-assets/art.

Run after extract-art.py:  python scripts/match-art-ocr.py [--report]
"""
import asyncio, json, os, re, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ART = os.path.join(ROOT, "public", "dev-assets", "art")
MANIFEST = os.path.join(ROOT, "assets", "art-manifest.json")
CACHE = os.path.join(ROOT, "scripts", ".art-ocr-cache.json")


def load(name):
    return json.load(open(os.path.join(ROOT, "assets", name), encoding="utf-8"))


def words(s):
    return set(w for w in re.findall(r"[a-z]{4,}", (s or "").lower()))


def norm(s):
    return re.sub(r"[^a-z0-9]", "", (s or "").lower())


async def ocr_all(files):
    import winocr
    from PIL import Image
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    for f in files:
        if f in cache:
            continue
        im = Image.open(os.path.join(ART, f)).convert("RGB")
        if im.width > im.height:  # landscape cards: upscale for legibility
            im = im.resize((im.width * 2, im.height * 2))
        r = await winocr.recognize_pil(im, "en")
        cache[f] = r.text
    json.dump(cache, open(CACHE, "w"), indent=0)
    return cache


def score(text, name, body):
    t = text.lower()
    s = 0.0
    n = norm(name)
    if len(n) >= 4 and n in norm(text):
        s += 3.0
    bw, tw = words(body), words(text)
    if bw:
        s += len(bw & tw) / len(bw)
    nw = words(name)
    if nw:
        s += len(nw & tw) / len(nw)
    return s


def assign(files, cache, cards):
    """cards: list of (id, name, body). Greedy best-first one-to-one assignment."""
    pairs = []
    for f in files:
        for cid, name, body in cards:
            pairs.append((score(cache[f], name, body), f, cid))
    pairs.sort(reverse=True)
    out, used_f, used_c, low = {}, set(), set(), []
    for sc, f, cid in pairs:
        if f in used_f or cid in used_c:
            continue
        out[cid] = (f, sc)
        used_f.add(f); used_c.add(cid)
        if sc < 1.2:
            low.append((cid, f, round(sc, 2)))
    return out, low


def files_matching(pattern):
    return sorted(f for f in os.listdir(ART) if re.match(pattern, f))


def main():
    report = "--report" in sys.argv
    man = json.load(open(MANIFEST, encoding="utf-8"))
    enc = load("encounters.json")["cards"]
    per = load("peril.json")["cards"]
    ev_d = load("events.json")
    ev = ev_d.get("events") or ev_d.get("cards")
    ms = load("missions.json")
    sh = load("shadow.json")["cards"]
    co = load("corruption.json")["cards"]

    decks = {
        "encounters": (files_matching(r"en[A-H]\d+\.jpg$"), [(c["id"], c["name"], c.get("effect")) for c in enc]),
        "perils": (files_matching(r"peril\d+\.jpg$"), [(c["id"], c["name"], c.get("effect")) for c in per]),
        "events": (files_matching(r"event(I|II|III)\d+\.jpg$"), [(c["id"], c["name"], c.get("text")) for c in ev]),
        "shadow": (files_matching(r"shadow\d+\.jpg$"), [(c["id"], c["name"], c.get("effect")) for c in sh]),
        "corruption": (files_matching(r"corruption\d+\.jpg$"), [(c["id"], c["name"], c.get("ability")) for c in co]),
        "heroMissions": (files_matching(r"hero_mission\d+\.jpg$"), [(c["id"], c["name"], c.get("text")) for c in ms["heroMissions"]]),
        "sauronMissions": (files_matching(r"sauron_mission\d+\.jpg$"), [(c["id"], c["name"], c.get("text")) for c in ms["sauronMissions"]]),
    }
    allfiles = [f for fs, _ in decks.values() for f in fs]
    cache = asyncio.run(ocr_all(allfiles))
    base = man["_meta"]["urlBase"]
    for key, (fs, cards) in decks.items():
        res, low = assign(fs, cache, cards)
        old = man.get(key, {})
        changed = sum(1 for cid, (f, _) in res.items() if not old.get(cid, "").endswith("/" + f))
        print(f"{key}: {len(res)}/{len(cards)} matched, {changed} changed, {len(low)} low-confidence")
        for cid, f, sc in low:
            print("   LOW", cid, f, sc)
        if not report:
            man[key] = {cid: base + f for cid, (f, _) in res.items()}
    if not report:
        json.dump(man, open(MANIFEST, "w", encoding="utf-8"), indent=2, ensure_ascii=False)
        print("wrote", MANIFEST)


if __name__ == "__main__":
    main()
