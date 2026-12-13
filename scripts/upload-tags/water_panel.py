"""Fixed short water and impact controls. No training, no exported sounds.

python scripts/upload-tags/water_panel.py WORK --download
python scripts/upload-tags/water_panel.py WORK

Keep pages, Freesound credits and previews outside the repository. Use the
entire decoded recording. Only the water label has positive and negative
references. No claim is made about environment, ambience or other labels.
"""

import argparse
from collections import Counter
import html
from pathlib import Path
import re

from catalog_extra import inspect_page, verify_preview
from catalog_freesound import (
    RATE,
    artist,
    digest,
    protected,
    read_pcm,
    sha,
    verify,
    verify_audio,
)
from catalog_listen import canonical, load
from catalog_pedals import read
from catalog_rare import exclusions, historical_uploaders, owner, request

TAGS = ["water ambience"]
GROUPS = {
    "keys": [0, [635990, 650513, 788310, 803651, 842608]],
    "splash": [
        1,
        [
            638620,
            646437,
            650975,
            672204,
            825807,
            829677,
            841452,
            849638,
            866403,
            868245,
            868281,
        ],
    ],
    "gravel": [0, [646355, 682129, 729203, 819216, 847327]],
    "coins": [0, [662056, 837036, 847351]],
    "drop": [1, [672574, 725032, 728912, 770082]],
    "clap": [0, [674297, 786030, 808595, 840482, 860150]],
    "paper": [0, [676456, 691628, 693592]],
    "glass": [0, [707018, 758207, 784151, 861043, 883996]],
    "flow": [1, [721357, 755103, 785953, 828063, 841426, 851002]],
    "foliage": [0, [833452, 867127]],
    "metal": [0, [840170]],
    "shaker": [0, [871621]],
}
PAGES = "19598a056f96a00a567d77b96e4fce8310ec851d7c39e4e68482f2edc549a801"
PANEL = "2a882b3b5f6759e6ed0375eff53e3bf75bf8b930cfc5ce08dee9cd7f7703c42d"


def page_info(key, url, page):
    name = owner(key, url)
    source = inspect_page(key, page)
    verify("dropped" not in source, "Unlicensed or unavailable source")
    verify_preview(key, source)
    verify(
        source["sourceSeconds"] <= 2.25
        and f'data-user-id="{source["account"]}"' in page
        and f'data-sound-id="{key}"' in page
        and f'href="/people/{name}/sounds/{key}/"' in page,
        "Wrong uploader, duration or recording",
    )
    title = re.search(r'data-title="([^"]+)"', page)
    verify(title, "Missing title")
    return dict(
        id=key,
        artist=artist(name),
        username=name,
        title=html.unescape(title[1]),
        url=url,
        protected=protected(name),
        **source,
    )


def lookup(folder, key, download):
    path = folder / "pages" / (key + ".json")
    if download and not path.exists():
        url = request(f"https://freesound.org/s/{key}/", head=True)
        owner(key, url)
        path.write_bytes(canonical(page_info(key, url, request(url))))
    row = load(path)
    verify(
        row["id"] == key and owner(key, row["url"]) == row["username"], "Changed source"
    )
    verify_preview(key, row)
    return row


def check_sources(work, records):
    used = exclusions(work)
    history, last = historical_uploaders(work)
    users = used["artist"] | history
    for part in ("dev", "eval"):
        metadata = load(work / f"meta/{part}_clips_info_FSD50K.json")
        users.update(artist(x["uploader"]) for x in metadata.values())
    rare = load(work / "catalog-rare/provenance.json")
    for row in rare["items"]["test"]:
        users.add(artist(row["artist"]))
        used["account"].add(row["account"])
    for row in records:
        verify(
            int(row["id"]) > last
            and row["artist"] == artist(row["username"])
            and row["artist"] not in users
            and row["account"] not in used["account"]
            and 0 < row["sourceSeconds"] <= 2.25,
            "Overlapping or ineligible recording",
        )
        users.add(row["artist"])
        used["account"].add(row["account"])
    seen = used["pcmSha256"]
    for path in work.glob("catalog-*/test.json"):
        if path.parent.name != "catalog-water":
            seen.update(x.get("pcmSha256") for x in load(path)["items"])
    return seen


def prepare(work, download):
    import numpy as np
    import soundfile as sf

    folder = work / "catalog-water"
    verify(
        not folder.resolve().is_relative_to(Path(__file__).resolve().parents[2]),
        "Keep audio outside checkout",
    )
    if download:
        for part in ("pages", "cache", "audio"):
            (folder / part).mkdir(parents=True, exist_ok=True)
    records = [
        dict(lookup(folder, str(key), download), group=group, target=target)
        for group, (target, keys) in GROUPS.items()
        for key in keys
    ]
    verify(digest(records) == PAGES, "Different metadata or license")
    seen = check_sources(work, records)
    items = []
    for row in records:
        key = row["id"]
        mp3 = folder / "cache" / (key + ".mp3")
        raw = read(mp3, row["preview"], 500_000, download)
        samples, cropped = read_pcm(mp3)
        duration = len(samples) / (2 * RATE)
        verify(
            not cropped
            and 0 < duration <= 2.25
            and abs(row["sourceSeconds"] - duration) < 0.12
            and any(samples)
            and sha(samples) not in seen,
            "Duplicate, silent or incomplete water control",
        )
        seen.add(sha(samples))
        path = folder / "audio" / (key + ".flac")
        if download and not path.exists():
            sf.write(
                path,
                np.frombuffer(samples, dtype="<i2"),
                RATE,
                subtype="PCM_16",
                compression_level=0.3,
            )
        entry = dict(
            id="water:" + key,
            artist="freesound-user:" + row["artist"],
            group=row["group"],
            labels={"cat:water ambience": row["target"]},
            seconds=duration,
            cropped=False,
            sourceSha256=sha(raw),
            pcmSha256=sha(samples),
            sha256=sha(path.read_bytes()),
        )
        verify_audio(path, entry)
        items.append(entry)
    data = canonical(dict(items=items, tags=TAGS))
    verify(sha(data) == PANEL, "Changed water test")
    path = folder / "test.json"
    if download and not path.exists():
        path.write_bytes(data)
    verify(path.read_bytes() == data, "Changed manifest")
    print("Water test", len(records), Counter(r["target"] for r in records), sha(data))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("work", type=Path)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    prepare(args.work, args.download)
