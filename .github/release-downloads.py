"""Sends to Matomo, as events, the downloads of each release's files since the
last run, read from GitHub's counters, which keep only a running total.

Environment: REPO (owner/name), GH_TOKEN, MATOMO_URL (its matomo.php),
MATOMO_SITE, MATOMO_TOKEN (a user's with write access to the site), STATE
(the JSON file of the last counts), IMPORT_ALL=1 to send the whole totals when
there is no state yet.
"""

import json
import os
import sys
import time
import urllib.parse
import urllib.request

REPO = os.environ["REPO"]
MATOMO_URL = os.environ["MATOMO_URL"]
MATOMO_SITE = os.environ["MATOMO_SITE"]
MATOMO_TOKEN = os.environ.get("MATOMO_TOKEN") or sys.exit("MATOMO_TOKEN is not set.")
STATE = os.environ["STATE"]
RELEASES_PAGE = f"https://github.com/{REPO}/releases"


def kind(name):
    if name.endswith(".app.tar.gz"):
        return ".app.tar.gz (Mac update)"
    if name == "latest.json":
        return "latest.json (update check)"
    if name.endswith(".AppImage"):
        return "AppImage"
    return os.path.splitext(name)[1] or name


def releases():
    page = 1
    while True:
        request = urllib.request.Request(
            f"https://api.github.com/repos/{REPO}/releases?per_page=100&page={page}",
            headers={"Accept": "application/vnd.github+json"},
        )
        if os.environ.get("GH_TOKEN"):
            request.add_header("Authorization", f"Bearer {os.environ['GH_TOKEN']}")
        with urllib.request.urlopen(request) as response:
            batch = json.load(response)
        if not batch:
            return
        yield from batch
        page += 1


def main():
    try:
        with open(STATE) as f:
            last = json.load(f)
    except FileNotFoundError:
        last = None
    # Without the last counts, the totals would be sent a second time: they
    # become the starting point, unless the first import is asked for.
    send_totals = last is None and os.environ.get("IMPORT_ALL") == "1"

    counts, events = {}, []
    for release in releases():
        if release["draft"]:
            continue
        version = release["tag_name"].removeprefix("v")
        for asset in release["assets"]:
            # Fetched by the updater with its package: they would count it twice.
            if asset["name"].endswith(".sig"):
                continue
            key, count = str(asset["id"]), asset["download_count"]
            counts[key] = count
            if last is None:
                before = 0 if send_totals else count
            else:
                # An asset uploaded again has a new id, so starts from 0.
                before = last.get(key, 0)
            if count > before:
                events.append((kind(asset["name"]), version, count - before))

    for action, version, value in events:
        print(f"{action}\t{version}\t+{value}")
    if events:
        send(events)
    else:
        print("No new download.")
    with open(STATE, "w") as f:
        json.dump(counts, f)


def send(events):
    # Matomo tells apart the conversions of a goal in one visit by 2 random
    # digits and the time to the second: one second apart, none is dropped.
    first = int(time.time()) - len(events)
    requests = [
        "?" + urllib.parse.urlencode({
            "idsite": MATOMO_SITE, "rec": 1, "apiv": 1, "send_image": 0,
            "url": RELEASES_PAGE, "ua": "samplz-releases/1",
            # GitHub's runners are on Azure, whose addresses Matomo's
            # TrackingSpamPrevention drops without a word: an address given
            # instead, which only an authenticated request may do.
            "cip": "127.0.0.1", "cdt": first + i,
            "e_c": "GitHub release", "e_a": action, "e_n": version, "e_v": value,
        })
        for i, (action, version, value) in enumerate(events)
    ]
    request = urllib.request.Request(
        MATOMO_URL,
        data=json.dumps({"requests": requests, "token_auth": MATOMO_TOKEN}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request) as response:
        answer = json.load(response)
    print(f"Matomo: {answer}")
    if answer.get("tracked") != len(requests) or answer.get("invalid"):
        sys.exit("Matomo did not take every event: nothing recorded, the next run sends them again.")


if __name__ == "__main__":
    main()
