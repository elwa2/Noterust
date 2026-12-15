#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""NoteRust — إصدار جديد كامل + بناء على GitHub Actions + تنزيل الـ exe.

الأمر الافتراضي بيعمل دورة إصدار كاملة، ودي اللي بتخلّي التحديث الذاتي يشتغل:
  1) يزوّد رقم الإصدار في src-tauri/tauri.conf.json (1.1.2 → 1.1.3).
     رقم tauri.conf.json هو اللي التطبيق بيقارن بيه نسخته (مش Cargo.toml).
  2) يعمل commit لكل التعديلات ويعمل push.
  3) يعمل tag v<version> ويرفعه → يشغّل workflow «Release» اللي بينشر
     GitHub Release + ملف latest.json الموقَّع اللي التطبيق بيقرأه.
  4) يتابع البناء، ويتأكد إن latest.json بقى بيعلن الإصدار الجديد فعلاً.
  5) ينزّل ملفات Windows (المثبّت + النسخة المحمولة) ويفكّها في مجلد dist.

أمثلة:
  python build-release.py                      # إصدار جديد + Release + تحديث ذاتي
  python build-release.py -m "إصلاح فتح سريع"
  python build-release.py --version 1.2.0      # رقم إصدار صريح
  python build-release.py --no-bump            # نفس الإصدار الحالي (مش هيعمل تحديث للمستخدمين)
  python build-release.py --no-release         # بناء للتحقق بس (workflow_dispatch، بدون Release)
  python build-release.py --watch-only         # راقب أحدث تشغيل ونزّل نتيجته
  python build-release.py --dry-run            # اطبع الخطة بس من غير أي تنفيذ

بيانات الدخول: بيستخدم توكن Git Credential Manager الموجود أصلًا للـ push
(أو GITHUB_TOKEN / GH_TOKEN لو متسجّلين). مفيش أي dependency خارجية.
"""

from __future__ import annotations

import argparse
import http.client
import io
import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path

API = "https://api.github.com"
WORKFLOW_FILE = "release.yml"
ARTIFACT_HINT = "windows"
TOKEN_FILE = Path.home() / ".noterust" / "github_token.txt"

try:  # Arabic output on Windows consoles.
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:  # pragma: no cover - old consoles
    pass


# ---------------------------------------------------------------------------
# Small terminal helpers
# ---------------------------------------------------------------------------

def say(message: str = "") -> None:
    print(message, flush=True)


def step(message: str) -> None:
    say(f"\n== {message}")


def ok(message: str) -> None:
    say(f"   ✔ {message}")


def warn(message: str) -> None:
    say(f"   ! {message}")


def die(message: str, code: int = 1) -> "NoReturn":  # type: ignore[name-defined]
    say(f"\n✖ {message}")
    raise SystemExit(code)


def clock() -> str:
    return time.strftime("%H:%M:%S")


def human_size(size: int) -> str:
    value = float(size)
    for unit in ("بايت", "ك.ب", "م.ب", "ج.ب"):
        if value < 1024 or unit == "ج.ب":
            return f"{value:.0f} {unit}" if unit == "بايت" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} ج.ب"


def duration(seconds: float) -> str:
    total = int(seconds)
    return f"{total // 60:02d}:{total % 60:02d}"


# ---------------------------------------------------------------------------
# Git
# ---------------------------------------------------------------------------

ROOT = Path(__file__).resolve().parent


def git(*args: str, check: bool = True, capture: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        capture_output=capture,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if check and result.returncode != 0:
        output = (result.stdout or "") + (result.stderr or "")
        die(f"فشل git {' '.join(args)}:\n{output.strip()}")
    return result


def repo_slug() -> tuple[str, str]:
    url = git("remote", "get-url", "origin").stdout.strip()
    match = re.search(r"github\.com[:/](?P<owner>[^/]+)/(?P<repo>[^/\s]+?)(?:\.git)?$", url)
    if not match:
        die(f"مش قادر أستخرج اسم المستودع من الريموت: {url}")
    return match.group("owner"), match.group("repo")


def current_branch() -> str:
    branch = git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    if branch == "HEAD":
        die("إنت في detached HEAD — اتنقل لفرع قبل ما تشغّله.")
    return branch


def has_staged_changes() -> bool:
    return git("diff", "--cached", "--quiet", check=False).returncode != 0


def uncommitted_files() -> list[str]:
    out = git("status", "--porcelain").stdout.strip()
    return [line for line in out.splitlines() if line.strip()]


def head_sha() -> str:
    return git("rev-parse", "HEAD").stdout.strip()


def app_version() -> str:
    conf = ROOT / "src-tauri" / "tauri.conf.json"
    try:
        data = json.loads(conf.read_text(encoding="utf-8"))
        return str(data.get("version") or "0.0.0")
    except Exception:
        return "0.0.0"


def bump_patch(version: str) -> str:
    parts = re.findall(r"\d+", version)
    while len(parts) < 3:
        parts.append("0")
    major, minor, patch = (int(part) for part in parts[:3])
    return f"{major}.{minor}.{patch + 1}"


def version_tuple(version: str) -> tuple[int, int, int]:
    parts = re.findall(r"\d+", version)[:3]
    while len(parts) < 3:
        parts.append("0")
    major, minor, patch = (int(part) for part in parts[:3])
    return major, minor, patch


def app_config_path() -> Path:
    return ROOT / "src-tauri" / "tauri.conf.json"


def set_app_version(new_version: str) -> None:
    """Writes the version into tauri.conf.json, keeping its CRLF and formatting."""
    path = app_config_path()
    with path.open("r", encoding="utf-8", newline="") as handle:
        text = handle.read()
    match = re.search(r'("version"\s*:\s*")([^"]+)(")', text)
    if not match:
        die('مفيش حقل "version" في src-tauri/tauri.conf.json')
    updated = text[: match.start(2)] + new_version + text[match.end(2) :]
    with path.open("w", encoding="utf-8", newline="") as handle:
        handle.write(updated)


def update_endpoint() -> str | None:
    """The manifest URL the installed app polls (taken from tauri.conf.json)."""
    try:
        data = json.loads(app_config_path().read_text(encoding="utf-8"))
    except Exception:
        return None
    endpoints = ((data.get("plugins") or {}).get("updater") or {}).get("endpoints") or []
    return endpoints[0] if endpoints else None


def fetch_manifest(url: str) -> dict | None:
    request = urllib.request.Request(url, headers={"User-Agent": "noterust-build-release"})
    try:
        with _OPENER.open(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))
    except Exception:
        return None


def verify_update_feed(expected: str, timeout: float = 90.0) -> bool:
    """Proves the app's own update URL now advertises `expected`."""
    url = update_endpoint()
    if not url:
        warn("مفيش endpoints للتحديث في tauri.conf.json — مش هتحقق من التحديث الذاتي")
        return False
    deadline = time.time() + timeout
    seen: dict | None = None
    while True:
        manifest = fetch_manifest(url)
        if manifest:
            seen = manifest
            if str(manifest.get("version") or "").lstrip("v") == expected:
                if not (manifest.get("platforms") or {}).get("windows-x86_64"):
                    warn("latest.json مفيهوش منصة windows-x86_64 — التحديث مش هيوصل لويندوز")
                    return False
                ok(f"latest.json بيعلن {expected} وفيه حزمة ويندوز موقّعة")
                return True
        if time.time() > deadline:
            break
        time.sleep(6)
    warn(f"رابط التحديث لسه بيعلن {seen.get('version') if seen else 'لا شيء'} بدل {expected}")
    warn(f"   {url}")
    return False


# ---------------------------------------------------------------------------
# GitHub API
# ---------------------------------------------------------------------------

_TOKEN: str | None = None


def resolve_token() -> str | None:
    """Token from flag/env/credential manager/token file, in that order."""
    global _TOKEN
    if _TOKEN is not None:
        return _TOKEN

    candidate = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if candidate:
        ok("بستخدم التوكن من متغيّر البيئة")
        _TOKEN = candidate.strip()
        return _TOKEN

    # Git Credential Manager usually already holds the push credential.
    try:
        result = subprocess.run(
            ["git", "credential", "fill"],
            input="protocol=https\nhost=github.com\n\n",
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=ROOT,
            timeout=25,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
        )
        for line in (result.stdout or "").splitlines():
            if line.startswith("password="):
                token = line.split("=", 1)[1].strip()
                if token:
                    ok("بستخدم التوكن المحفوظ في Git Credential Manager")
                    _TOKEN = token
                    return _TOKEN
    except Exception:
        pass

    if TOKEN_FILE.exists():
        token = TOKEN_FILE.read_text(encoding="utf-8").strip()
        if token:
            ok(f"بستخدم التوكن من {TOKEN_FILE}")
            _TOKEN = token
            return _TOKEN

    say("\nمحتاج GitHub token صلاحيته repo + workflow (مرة واحدة بس).")
    say("اعمله من: https://github.com/settings/tokens")
    try:
        import getpass

        token = getpass.getpass("الصق التوكن هنا: ").strip()
    except Exception:
        token = input("الصق التوكن هنا: ").strip()
    if not token:
        die("مفيش توكن — مش هقدر أشغّل البناء أو أنزّل النواتج.")
    try:
        TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
        TOKEN_FILE.write_text(token, encoding="utf-8")
        ok(f"اتحفظ في {TOKEN_FILE} (خارج المشروع، مش هيتعمل commit)")
    except Exception:
        warn("مش قادر أحفظ التوكن، هيتسأل تاني المرة الجاية")
    _TOKEN = token
    return _TOKEN


class _NoAuthRedirect(urllib.request.HTTPRedirectHandler):
    """Signed storage URLs reject a second Authorization header."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: N802
        new_request = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new_request is not None:
            new_request.remove_header("Authorization")
            new_request.remove_header("authorization")
        return new_request


_OPENER = urllib.request.build_opener(_NoAuthRedirect)


def api(
    path: str,
    method: str = "GET",
    payload: dict | None = None,
    anonymous: bool = False,
    soft_404: bool = False,
):
    url = path if path.startswith("http") else f"{API}{path}"
    data = None
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "noterust-build-release",
    }
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    token = None if anonymous else resolve_token()
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    transient_http = {429, 500, 502, 503, 504}
    attempts = 8
    for attempt in range(1, attempts + 1):
        try:
            with _OPENER.open(request, timeout=60) as response:
                body = response.read()
                if not body:
                    return None
                return json.loads(body.decode("utf-8"))
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:400]
            if soft_404 and error.code == 404:
                return None
            if error.code in transient_http and attempt < attempts:
                delay = min(20, 2 * attempt)
                say(f"\r   ! GitHub {error.code} — إعادة المحاولة بعد {delay} ث …    ", flush=True)
                time.sleep(delay)
                continue
            if error.code in (401, 403, 404):
                die(
                    f"GitHub رفض الطلب ({error.code}) على {path}.\n"
                    f"غالبًا التوكن بلا صلاحية كافية (محتاج repo + workflow).\n{detail}"
                )
            die(f"خطأ من GitHub ({error.code}) على {path}:\n{detail}")
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            ssl.SSLError,
            TimeoutError,
            ConnectionError,
            OSError,
        ) as error:
            reason = getattr(error, "reason", error)
            if attempt < attempts:
                delay = min(20, 2 * attempt)
                say(
                    f"\r   ! انقطاع الاتصال ({reason}) — إعادة المحاولة {attempt}/{attempts - 1} بعد {delay} ث …    ",
                    flush=True,
                )
                time.sleep(delay)
                continue
            die(f"مش قادر أوصل لـ GitHub: {reason}")
        except json.JSONDecodeError:
            if attempt < attempts:
                time.sleep(3)
                continue
            die(f"رد غير مفهوم من GitHub على {path}.")


def download(url: str, destination: Path, with_auth: bool = True) -> Path:
    headers = {"User-Agent": "noterust-build-release"}
    token = resolve_token() if with_auth else None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, headers=headers)
    destination.parent.mkdir(parents=True, exist_ok=True)
    show_progress = sys.stdout.isatty()
    attempts = 6
    for attempt in range(1, attempts + 1):
        try:
            with _OPENER.open(request, timeout=300) as response, destination.open("wb") as handle:
                total = int(response.headers.get("Content-Length") or 0)
                done = 0
                while True:
                    chunk = response.read(256 * 1024)
                    if not chunk:
                        break
                    handle.write(chunk)
                    done += len(chunk)
                    if total and show_progress:
                        percent = done * 100 // total
                        sys.stdout.write(
                            f"\r   ⬇ {destination.name} — {percent}% من {human_size(total)}   "
                        )
                        sys.stdout.flush()
                if total and done < total:
                    raise ConnectionError(f"اكتمل {done} من {total} بايت")
                if total and show_progress:
                    sys.stdout.write("\r" + " " * 70 + "\r")
                    sys.stdout.flush()
            return destination
        except urllib.error.HTTPError as error:
            detail = error.read().decode("utf-8", "replace")[:200]
            if error.code in (429, 500, 502, 503, 504) and attempt < attempts:
                time.sleep(min(20, 3 * attempt))
                continue
            die(f"فشل تنزيل {destination.name} ({error.code}). {detail}")
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            ssl.SSLError,
            TimeoutError,
            ConnectionError,
            OSError,
        ) as error:
            if attempt < attempts:
                delay = min(20, 3 * attempt)
                say(
                    f"\r   ! انقطاع أثناء تنزيل {destination.name} — إعادة المحاولة {attempt}/{attempts - 1} بعد {delay} ث …    ",
                    flush=True,
                )
                time.sleep(delay)
                continue
            die(f"فشل تنزيل {destination.name}: {getattr(error, 'reason', error)}")
    return destination


# ---------------------------------------------------------------------------
# Workflow control
# ---------------------------------------------------------------------------

def find_run(
    slug: tuple[str, str],
    sha: str,
    event: str,
    not_before: float,
    wait_seconds: int = 180,
    ref: str | None = None,
) -> dict:
    owner, repo = slug
    deadline = time.time() + wait_seconds
    while True:
        runs = api(f"/repos/{owner}/{repo}/actions/workflows/{WORKFLOW_FILE}/runs?event={event}&per_page=20")
        for run in (runs or {}).get("workflow_runs", []):
            created = run.get("created_at") or ""
            created_ts = 0.0
            try:
                created_ts = datetime.strptime(created, "%Y-%m-%dT%H:%M:%SZ").replace(
                    tzinfo=timezone.utc
                ).timestamp()
            except Exception:
                pass
            if ref:
                matches = run.get("head_branch") == ref or run.get("head_sha") == sha
            else:
                matches = run.get("head_sha") == sha
            if matches and created_ts >= not_before - 120:
                return run
        if time.time() >= deadline:
            die(
                "اتشغّل الأمر بس مفيش run ظهر. افتح صفحة الأكشنز وشوف:\n"
                f"https://github.com/{owner}/{repo}/actions"
            )
        time.sleep(6)


def watch_run(slug: tuple[str, str], run_id: int, deadline: float | None = None) -> dict:
    owner, repo = slug
    started = time.time()
    last_line = ""
    while True:
        run = api(f"/repos/{owner}/{repo}/actions/runs/{run_id}")
        status = run.get("status")
        elapsed = duration(time.time() - started)
        line = f"[{clock()}] {status} · {elapsed}"
        jobs_line = ""
        if status != "completed":
            jobs = api(f"/repos/{owner}/{repo}/actions/runs/{run_id}/jobs?per_page=20") or {}
            parts = []
            for job in jobs.get("jobs", []):
                if job.get("name") and job.get("status") != "completed":
                    parts.append(f"{job['name']} [{job['status']}]")
            jobs_line = " · ".join(parts)
        if line != last_line or jobs_line:
            print(f"\r{line}{(' — ' + jobs_line) if jobs_line else ''}    ", flush=True)
            last_line = line
        if status == "completed":
            say()
            return run
        if deadline is not None and time.time() > deadline:
            say()
            raise TimeoutError
        time.sleep(8)


def download_artifacts(slug: tuple[str, str], run_id: int, target: Path) -> list[Path]:
    owner, repo = slug
    data = api(f"/repos/{owner}/{repo}/actions/runs/{run_id}/artifacts") or {}
    artifacts = data.get("artifacts") or []
    if not artifacts:
        die("التشغيل خلص بنجاح بس مفيش artifacts — بص على صفحة الـ run.")
    chosen = [item for item in artifacts if ARTIFACT_HINT in (item.get("name") or "").lower()]
    if not chosen:
        chosen = artifacts

    saved: list[Path] = []
    for artifact in chosen:
        url = artifact.get("archive_download_url")
        if not url:
            continue
        archive = target / f"{artifact['name']}.zip"
        say(f"   ⬇ {artifact['name']} ({human_size(artifact.get('size_in_bytes') or 0)})")
        download(url, archive)
        extract_flat(archive, target)
        archive.unlink(missing_ok=True)
        saved.append(target)
    return saved


def extract_flat(archive: Path, target: Path) -> None:
    """Unzips and pulls every file up into `target` so nothing is buried."""
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(target)
    for path in sorted(target.rglob("*")):
        if path.is_file() and path.parent != target:
            destination = target / path.name
            if destination.exists() and destination.stat().st_size == path.stat().st_size:
                continue
            shutil.move(str(path), str(destination))
    for path in sorted(target.rglob("*"), reverse=True):
        if path.is_dir() and path != target and not any(path.iterdir()):
            path.rmdir()


def get_release(slug: tuple[str, str], tag: str, attempts: int = 15, delay: float = 6.0) -> dict | None:
    """The publish job runs last, so the release can appear seconds after the run ends."""
    owner, repo = slug
    release = None
    for _ in range(attempts):
        release = api(f"/repos/{owner}/{repo}/releases/tags/{tag}", anonymous=True, soft_404=True)
        if release and release.get("assets"):
            return release
        time.sleep(delay)
    return release


def download_release_assets(slug: tuple[str, str], tag: str, target: Path) -> list[Path]:
    # Release assets of a public repo need no token; keep the anonymous path so
    # a missing token can never block the download step.
    release = get_release(slug, tag)
    if not release:
        warn(f"التاج {tag} لسه مفيش له Release — هجرّب الـ artifacts.")
        return []
    assets = release.get("assets") or []
    wanted = [asset for asset in assets if asset["name"].lower().endswith((".exe", ".msi", ".zip", ".json"))]
    if not wanted:
        warn("الـ Release مفيش فيه ملفات Windows — هجرّب الـ artifacts.")
        return []
    paths: list[Path] = []
    for asset in wanted:
        say(f"   ⬇ {asset['name']} ({human_size(asset.get('size') or 0)})")
        paths.append(download(asset["browser_download_url"], target / asset["name"], with_auth=False))
    return paths


def show_result(target: Path) -> None:
    windows = [path for path in target.iterdir() if path.is_file()]
    if not windows:
        warn("مفيش ملفات نزلت.")
        return
    say("")
    for path in sorted(windows, key=lambda item: item.name.lower()):
        say(f"   • {path.name}  ({human_size(path.stat().st_size)})")
    installers = [p for p in windows if p.suffix.lower() in (".exe", ".msi")]
    portables = [p for p in windows if p.suffix.lower() == ".zip"]
    say("")
    if portables:
        ok(f"النسخة المحمولة: {portables[0]}")
    if installers:
        ok(f"المثبّت: {installers[0]}")
    ok(f"المجلد: {target}")


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------

def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="إصدار جديد + push + Release + بناء على GitHub Actions + تنزيل exe",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument("-m", "--message", help="رسالة الـ commit (افتراضيًا: تحديث سريع + التاريخ)")
    parser.add_argument("--version", help="رقم إصدار صريح (افتراضيًا يزوّد آخر رقم: 1.1.2 → 1.1.3)")
    parser.add_argument("--no-bump", action="store_true", help="متغيّرش رقم الإصدار (إعادة بناء نفس النسخة)")
    parser.add_argument("--no-release", action="store_true", help="ابنِ للتحقق فقط (workflow_dispatch) من غير Release")
    parser.add_argument("--tag", action="store_true", help="متوافق مع الاستخدام القديم — الـ Release بقى الافتراضي")
    parser.add_argument("--no-commit", action="store_true", help="متسوّش commit، استخدم اللي متعمول")
    parser.add_argument("--no-push", action="store_true", help="متعملش push")
    parser.add_argument("--no-download", action="store_true", help="راقب البناء بس من غير تنزيل")
    parser.add_argument("--watch-only", action="store_true", help="راقب أحدث تشغيل ونزّل نتيجته من غير push")
    parser.add_argument("--run-id", type=int, help="اتمسّك بتشغيل موجود بالـ id")
    parser.add_argument("--out", default="dist", help="مجلد النواتج (افتراضيًا dist)")
    parser.add_argument("--timeout", type=int, default=60, help="أقصى مدة انتظار بالدقايق (افتراضيًا 60)")
    parser.add_argument("--token", help="GitHub token لو مش عايز تستخدم المحفوظ")
    parser.add_argument("--dry-run", action="store_true", help="اطبع الخطة من غير أي تنفيذ")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.token:
        global _TOKEN
        _TOKEN = args.token.strip()

    slug = repo_slug()
    owner, repo = slug
    if not (ROOT / ".github" / "workflows" / WORKFLOW_FILE).exists():
        die(f"مفيش {WORKFLOW_FILE} في .github/workflows — لازم الـ workflow الأول.")

    say(f"NoteRust · {owner}/{repo}")
    say(f"المجلد: {ROOT}")

    branch = current_branch()
    dirty = uncommitted_files()
    current = app_version()
    release_mode = (not args.no_release) or args.tag
    if args.version:
        version = args.version.strip().lstrip("v")
    elif release_mode and not args.no_bump:
        version = bump_patch(current)
    else:
        version = current
    tag = f"v{version}" if release_mode else None
    version_changes = version != current

    if args.dry_run:
        step("الخطة (dry run)")
        say(f"   الفرع: {branch}")
        say(f"   الإصدار الحالي في tauri.conf: {current}")
        say(f"   الإصدار الجديد: {version}" + ("" if version_changes else " (بدون تغيير)"))
        say(f"   تعديلات غير ملتزمة: {len(dirty)} ملف")
        for line in dirty[:15]:
            say(f"      {line}")
        if tag:
            say(f"   النشر: وسم {tag} → GitHub Release + latest.json (تحديث ذاتي للمستخدمين)")
        else:
            say(f"   النشر: بدون Release — workflow_dispatch على {branch} (بناء للتحقق فقط)")
        say(f"   النواتج في: {args.out}")
        return 0

    if tag:
        if version_changes and version_tuple(version) <= version_tuple(current):
            die(
                f"الإصدار {version} لازم يكون أعلى من {current}، "
                "وإلا التطبيقات المثبّتة مش هتلاقي تحديث."
            )
        if version_changes and (args.no_commit or args.no_push):
            die("تغيير الإصدار محتاج commit وpush قبل التاج — شيل --no-commit/--no-push.")
        exists = git("tag", "-l", tag).stdout.strip()
        remote_tags = git("ls-remote", "--tags", "origin", f"refs/tags/{tag}").stdout.strip()
        if exists or remote_tags:
            die(
                f"التاج {tag} موجود بالفعل. جرّب إصدار أعلى:\n"
                f"   python build-release.py --version {bump_patch(version)}"
            )

    target = (ROOT / args.out).resolve()

    if args.watch_only or args.run_id:
        step("مراقبة تشغيل موجود")
        if args.run_id:
            run = api(f"/repos/{owner}/{repo}/actions/runs/{args.run_id}")
        else:
            runs = api(f"/repos/{owner}/{repo}/actions/workflows/{WORKFLOW_FILE}/runs?per_page=1")
            listed = (runs or {}).get("workflow_runs") or []
            if not listed:
                die("مفيش أي تشغيل للـ workflow لسه.")
            run = listed[0]
        say(f"   run {run['id']} · {run.get('display_title') or run.get('head_branch')} · {run.get('status')}")
        if run.get("status") != "completed":
            run = watch_run(slug, int(run["id"]))
        if run.get("conclusion") != "success":
            say(f"\n✖ البناء فشل ({run.get('conclusion')}).")
            say(f"   https://github.com/{owner}/{repo}/actions/runs/{run['id']}")
            say("   الـ workflow بيفتح Issue فيه آخر اللوج عند أي فشل.")
            return 1
        target.mkdir(parents=True, exist_ok=True)
        download_artifacts(slug, int(run["id"]), target)
        show_result(target)
        return 0

    # 1) Bump the app version, then commit and push.
    step("1/4 · تجهيز الكود")
    if version_changes:
        set_app_version(version)
        ok(f"الإصدار في tauri.conf.json بقى {version}")
    if args.no_commit:
        warn("متخطّي الـ commit (--no-commit)")
    else:
        git("add", "-A")
        if has_staged_changes():
            stamp = time.strftime("%Y-%m-%d %H:%M")
            message = args.message or (
                f"الإصدار {version} — تحديث سريع {stamp}"
                if version_changes
                else f"تحديث سريع {stamp}"
            )
            git("commit", "-m", message)
            ok(f"commit: {message}")
        else:
            ok("مفيش تغييرات جديدة — مفيش commit")

    if args.no_push:
        warn("متخطّي الـ push (--no-push) — البناء هياخد آخر commit مرفوع")
    else:
        say(f"   ارفع إلى origin/{branch} …")
        git("push", "origin", branch)
        ok(f"push إلى {branch}")

    sha = head_sha()
    ok(f"HEAD: {sha[:7]}")

    # 2) Trigger the workflow.
    step("2/4 · تشغيل البناء على GitHub")
    started = time.time()
    if tag:
        event = "push"
        git("tag", "-a", tag, "-m", f"NoteRust {version}")
        git("push", "origin", tag)
        ok(f"اترفع التاج {tag} → بناء + GitHub Release + latest.json")
    else:
        event = "workflow_dispatch"
        api(
            f"/repos/{owner}/{repo}/actions/workflows/{WORKFLOW_FILE}/dispatches",
            method="POST",
            payload={"ref": branch},
        )
        ok(f"اتشغّل workflow_dispatch على {branch} (بدون Release)")

    run = find_run(slug, sha, event, started, ref=tag)
    run_url = f"https://github.com/{owner}/{repo}/actions/runs/{run['id']}"
    ok(f"run {run['id']} — {run_url}")

    # 3) Watch.
    step("3/4 · متابعة البناء")
    say("   (سيبه شغال — Windows بياخد عادة 6 إلى 15 دقيقة)")
    try:
        run = watch_run(slug, int(run["id"]), deadline=time.time() + args.timeout * 60)
    except TimeoutError:
        say(f"\n⌛ عدّيت المدة ({args.timeout} دقيقة) — البناء لسه شغال.")
        say(f"   {run_url}")
        say(f"   لما يخلص: python build-release.py --watch-only --run-id {run['id']}")
        return 2

    if run.get("conclusion") != "success":
        say(f"\n✖ البناء فشل ({run.get('conclusion')}).")
        say(f"   {run_url}")
        jobs = api(f"/repos/{owner}/{repo}/actions/runs/{run['id']}/jobs?per_page=20") or {}
        for job in jobs.get("jobs", []):
            if job.get("conclusion") == "failure":
                say(f"   - {job['name']} فشل")
                for job_step in job.get("steps", []):
                    if job_step.get("conclusion") == "failure":
                        say(f"       الخطوة: {job_step['name']}")
        say("   الـ workflow بيفتح Issue فيه آخر 300 سطر من اللوج تلقائيًا.")
        return 1
    ok(f"البناء نجح في {duration(time.time() - started)}")

    # 4) Download.
    step("4/4 · تنزيل النواتج")
    if args.no_download:
        say(f"   متخطّي التنزيل (--no-download). النواتج جاهزة هنا:\n   {run_url}")
        return 0
    target.mkdir(parents=True, exist_ok=True)
    files: list[Path] = []
    if tag:
        files = download_release_assets(slug, tag, target)
    if not files:
        download_artifacts(slug, int(run["id"]), target)
    show_result(target)

    if tag:
        step("التحديث الذاتي")
        say(f"   الإصدار الجديد: {version}")
        say(f"   رابط الفحص: {update_endpoint()}")
        if verify_update_feed(version):
            say("   التطبيق المثبَّت هيلاقي التحديث أول ما يفتح (فحص بعد ~6 ثواني).")
        else:
            say("   ✖ التطبيقات المثبَّتة مش هتشوف التحديث ده. الأسباب الشائعة:")
            say("      • الـ secret TAURI_SIGNING_PRIVATE_KEY مش متسجّل → مفيش .sig ولا latest.json.")
            say("      • الـ Release اتعمل draft أو prerelease → /releases/latest مش بيشوفه.")

    say("\nتم ✔ — الملفات جاهزة في مجلد النواتج.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        say("\n\nاتوقفت. البناء (لو بدأ) بيكمل على GitHub لوحده.")
        raise SystemExit(130)
