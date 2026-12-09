"""Post site updates only after the deployed report bundle is reachable."""

from base64 import b64decode, b64encode
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import socket
import time
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


KINDS = {"alert": "重要事件", "hotspot": "热点观察", "morning": "盘前", "close": "盘后", "evening": "晚报", "weekly": "周报"}
STATE_BRANCH = "pages-notification-state"
STATE_FILE = "report-notifications.json"
ID = re.compile(r"[a-f0-9]{24}\Z")
BEIJING = timezone(timedelta(hours=8))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


HTTP = build_opener(NoRedirect())


def request(url, payload=None, *, token=None, method=None, limit=1_000_000):
    body = json.dumps(payload, ensure_ascii=False).encode() if payload is not None else None
    req = Request(url, data=body, method=method)
    req.add_header("Cache-Control", "no-cache")
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
        req.add_header("Accept", "application/vnd.github+json")
    with HTTP.open(req, timeout=12) as response:
        data = response.read(limit + 1)
        if len(data) > limit:
            raise ValueError("response too large")
        return data


def reports_in(raw):
    data = json.loads(raw)
    if data.get("version") != 1 or not isinstance(data.get("reports"), list):
        raise ValueError("invalid deployment dataset")
    reports = {}
    for row in data["reports"]:
        if row.get("kind") == "test":
            continue
        if (row.get("kind") not in KINDS or not ID.fullmatch(row.get("id", "")) or row["id"] in reports
                or not isinstance(row.get("title"), str) or not row["title"].strip()):
            raise ValueError("invalid public report")
        timestamp = datetime.fromisoformat(row["created_at"])
        if timestamp.utcoffset() != timedelta(hours=8):
            raise ValueError("invalid public report time")
        reports[row["id"]] = row
    return reports


def verify_live(base, commit, expected):
    for attempt in range(18):
        try:
            index = request(base + "?deploy=" + commit)
            raw = request(base + "reports.json?deploy=" + commit, limit=25_000_000)
            if raw == expected and b'id="reports"' in index and b'src="app.js"' in index:
                app = request(base + "app.js?deploy=" + commit)
                if b"#report-" in app and b'reports.json' in app:
                    return
        except (OSError, ValueError):
            pass
        if attempt < 17:
            time.sleep(5)
    raise RuntimeError("deployed report bundle could not be verified")


class Ledger:
    def __init__(self, repo, token):
        self.base = "https://api.github.com/repos/" + repo
        self.token = token

    def api(self, path, payload=None, method=None):
        return json.loads(request(self.base + path, payload, token=self.token, method=method, limit=20_000_000))

    def get(self):
        try:
            doc = self.api("/contents/" + STATE_FILE + "?ref=" + STATE_BRANCH)
        except HTTPError as exc:
            if exc.code == 404:
                return None, None
            raise
        if doc.get("encoding") == "base64":
            text = b64decode(doc["content"])
        else:
            blob = self.api("/git/blobs/" + doc["sha"])
            text = b64decode(blob["content"])
        state = json.loads(text)
        if state.get("version") != 1 or not isinstance(state.get("reports"), dict):
            raise ValueError("invalid notification ledger")
        return state, doc["sha"]

    def initialize(self, state):
        tree = self.api("/git/trees", {"tree": [{"path": STATE_FILE, "mode": "100644", "type": "blob",
                                                "content": json.dumps(state, sort_keys=True) + "\n"}]})
        commit = self.api("/git/commits", {"message": "Initialize report notification ledger", "tree": tree["sha"], "parents": []})
        self.api("/git/refs", {"ref": "refs/heads/" + STATE_BRANCH, "sha": commit["sha"]})

    def save(self, state, sha):
        blob = b64encode((json.dumps(state, sort_keys=True) + "\n").encode()).decode()
        doc = self.api("/contents/" + STATE_FILE,
                       {"message": "Record report notification result", "sha": sha, "branch": STATE_BRANCH, "content": blob},
                       "PUT")
        return doc["content"]["sha"]


def message(base, row):
    title = " ".join(row["title"].split())
    timestamp = datetime.fromisoformat(row["created_at"]).astimezone(BEIJING).strftime("%Y-%m-%d %H:%M:%S")
    return (f'【投资情报中心｜报告更新】{title}\n类型：{KINDS[row["kind"]]}\n北京时间：{timestamp}\n'
            f'报告直达：{base}#report-{row["id"]}\n网站：{base}')


def webhook_valid(url):
    parts = urlsplit(url)
    query = parse_qs(parts.query)
    return (parts.scheme == "https" and parts.netloc == "qyapi.weixin.qq.com"
            and parts.path == "/cgi-bin/webhook/send" and not parts.fragment and set(query) == {"key"}
            and len(query["key"]) == 1 and bool(re.fullmatch(r"[a-zA-Z0-9-]{20,128}", query["key"][0])))


def notify(url, body):
    for attempt in range(3):
        try:
            reply = json.loads(request(url, {"msgtype": "text", "text": {"content": body}}, limit=8192))
            code = reply.get("errcode") if isinstance(reply, dict) else None
            if type(code) is not int:
                return "uncertain", "INVALID_RESPONSE"
            if code == 0:
                return "sent", "WECOM_0"
            reason = f"WECOM_{code}"
            if code not in {45009, 45033}:
                return "failed", reason
        except HTTPError as exc:
            reason = f"HTTP_{exc.code}"
            if exc.code != 429:
                return ("uncertain" if exc.code >= 500 else "failed"), reason
        except URLError as exc:
            if not isinstance(exc.reason, (socket.gaierror, ConnectionRefusedError)):
                return "uncertain", "NETWORK_UNCONFIRMED"
            reason = "CONNECT_FAILED"
        except (OSError, ValueError):
            return "uncertain", "RESPONSE_UNCONFIRMED"
        if attempt < 2:
            time.sleep(15 * (attempt + 1))
    return "failed", reason


def run(ledger, base, reports, webhook):
    state, sha = ledger.get()
    if state is None:
        ledger.initialize({"version": 1, "reports": {key: {"status": "baseline"} for key in reports}})
        print(f"Notification baseline recorded ({len(reports)} reports); no messages sent", flush=True)
        return
    entries = state["reports"]
    pending = [row for key, row in reports.items() if key not in entries]
    if not pending:
        print("No new formal report; no message sent", flush=True)
        return
    if not webhook_valid(webhook):
        raise ValueError("missing or invalid WeCom Actions secret")
    unsuccessful = False
    for row in reversed(pending):
        key = row["id"]
        entries[key] = {"status": "claimed"}
        sha = ledger.save(state, sha)
        status, reason = notify(webhook, message(base, row))
        entries[key] = {"status": status, "code": reason, "at": datetime.now(BEIJING).isoformat(timespec="seconds")}
        sha = ledger.save(state, sha)
        print(f"Report {key}: {status} ({reason})", flush=True)
        unsuccessful = unsuccessful or status != "sent"
    if unsuccessful:
        raise RuntimeError("one or more report notifications were unsuccessful")


def main():
    repo = os.environ["GITHUB_REPOSITORY"]
    commit = os.environ["GITHUB_SHA"]
    base = os.environ["PAGE_URL"].rstrip("/") + "/"
    if (not re.fullmatch(r"[A-Za-z0-9-]+/investment-intelligence", repo)
            or not re.fullmatch(r"[a-f0-9]{40}", commit)
            or base.casefold() != f"https://{repo.lower().split('/')[0]}.github.io/investment-intelligence/"):
        raise ValueError("unexpected Pages deployment")
    expected = Path("site/reports.json").read_bytes()
    reports = reports_in(expected)
    verify_live(base, commit, expected)
    print("Exact report bundle verified on public GitHub Pages", flush=True)
    run(Ledger(repo, os.environ["GITHUB_TOKEN"]), base, reports, os.environ.get("WECOM_WEBHOOK_URL", ""))


if __name__ == "__main__":
    try:
        main()
    except HTTPError as exc:
        raise SystemExit(f"Actions state request returned HTTP {exc.code}") from None
    except (OSError, KeyError, TypeError, ValueError, RuntimeError) as exc:
        raise SystemExit("Notification job stopped (" + type(exc).__name__ + "); see recorded status above") from None
