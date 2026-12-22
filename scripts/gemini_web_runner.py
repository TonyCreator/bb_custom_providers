#!/usr/bin/env python3
"""Hybrid Gemini Web runner: fast direct HTTP over cookies + warm CDP Chrome fallback."""

from __future__ import annotations

import argparse
import base64
import contextlib
import fcntl
import http.cookiejar
import json
import mimetypes
import os
import re
import socket
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any, Iterator


GEMINI_URL = "https://gemini.google.com/app"
CHROME_BIN = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
UPLOAD_URL = "https://content-push.googleapis.com/upload/"
STREAM_GENERATE_URL = "https://gemini.google.com/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


class NeedsCookieRefreshError(RuntimeError):
    """Raised when cached Gemini Web cookies are missing or expired."""


def cookies_cache_path(profile_dir: Path) -> Path:
    return profile_dir.parent / f"{profile_dir.name}-cookies.json"


def cdp_state_path(profile_dir: Path) -> Path:
    return profile_dir.parent / f"{profile_dir.name}-cdp.json"


def parse_proxy(proxy_url: str | None) -> dict[str, str] | None:
    if not proxy_url or not proxy_url.strip():
        return None
    raw = proxy_url.strip()
    if raw.lower() == "none":
        return None
    parsed = urllib.parse.urlparse(raw)
    if not parsed.scheme or not parsed.hostname:
        return {"server": raw}
    port_part = f":{parsed.port}" if parsed.port else ""
    cfg: dict[str, str] = {"server": f"{parsed.scheme}://{parsed.hostname}{port_part}"}
    if parsed.username is not None:
        cfg["username"] = urllib.parse.unquote(parsed.username)
    if parsed.password is not None:
        cfg["password"] = urllib.parse.unquote(parsed.password)
    return cfg


def detect_mime(data: bytes, fallback: str = "image/png") -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return fallback


def save_cookies_cache(cache_path: Path, cookies: list[dict[str, Any]]) -> None:
    google_cookies = [c for c in cookies if "google" in str(c.get("domain", ""))]
    has_session = any(
        c.get("name") in ("__Secure-1PSID", "__Secure-1PSIDTS", "SID")
        for c in google_cookies
    )
    if not google_cookies or not has_session:
        return
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache_path.with_suffix(f".tmp-{os.getpid()}")
    tmp.write_text(json.dumps(google_cookies), encoding="utf-8")
    os.chmod(tmp, 0o600)
    tmp.replace(cache_path)


def export_context_cookies(ctx: Any, profile_dir: Path) -> None:
    try:
        cookies = ctx.cookies(
            [
                "https://gemini.google.com",
                "https://google.com",
                "https://accounts.google.com",
                "https://lh3.googleusercontent.com",
            ]
        )
        save_cookies_cache(cookies_cache_path(profile_dir), cookies)
    except Exception:
        pass


def load_cookie_jar(cache_path: Path) -> http.cookiejar.CookieJar:
    if not cache_path.exists():
        raise NeedsCookieRefreshError("Gemini Web cookie cache not found")
    raw = json.loads(cache_path.read_text(encoding="utf-8"))
    if not isinstance(raw, list) or len(raw) == 0:
        raise NeedsCookieRefreshError("Gemini Web cookie cache is empty")
    jar = http.cookiejar.CookieJar()
    for c in raw:
        domain = str(c.get("domain", ""))
        if not domain:
            continue
        expires_raw = c.get("expires")
        expires = int(expires_raw) if isinstance(expires_raw, (int, float)) and expires_raw > 0 else None
        jar.set_cookie(
            http.cookiejar.Cookie(
                version=0,
                name=str(c.get("name", "")),
                value=str(c.get("value", "")),
                port=None,
                port_specified=False,
                domain=domain,
                domain_specified=True,
                domain_initial_dot=domain.startswith("."),
                path=str(c.get("path", "/")),
                path_specified=True,
                secure=bool(c.get("secure", False)),
                expires=expires,
                discard=False,
                comment=None,
                comment_url=None,
                rest={},
            )
        )
    return jar


def persist_jar_to_cache(jar: http.cookiejar.CookieJar, cache_path: Path) -> None:
    try:
        out: list[dict[str, Any]] = []
        for c in jar:
            out.append(
                {
                    "name": c.name,
                    "value": c.value,
                    "domain": c.domain,
                    "path": c.path,
                    "secure": c.secure,
                    "expires": c.expires,
                }
            )
        save_cookies_cache(cache_path, out)
    except Exception:
        pass


def build_http_opener(
    jar: http.cookiejar.CookieJar, proxy_url: str | None
) -> urllib.request.OpenerDirector:
    handlers: list[Any] = [urllib.request.HTTPCookieProcessor(jar)]
    raw_proxy = (proxy_url or "").strip()
    if raw_proxy and raw_proxy.lower() != "none":
        handlers.append(
            urllib.request.ProxyHandler({"http": raw_proxy, "https": raw_proxy})
        )
    opener = urllib.request.build_opener(*handlers)
    opener.addheaders = [("User-Agent", USER_AGENT)]
    return opener


def upload_file_http(opener: urllib.request.OpenerDirector, file_path: str) -> str:
    path_obj = Path(file_path)
    raw = path_obj.read_bytes()
    mime, _ = mimetypes.guess_type(path_obj.name)
    mime = mime or detect_mime(raw)
    boundary = "----WebKitFormBoundary" + uuid.uuid4().hex[:12]
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="{path_obj.name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode("utf-8") + raw + f"\r\n--{boundary}--\r\n".encode("utf-8")

    req = urllib.request.Request(
        UPLOAD_URL,
        data=body,
        method="POST",
        headers={
            "Push-ID": "feeds/mcudyrk2a4khkz",
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "Origin": "https://gemini.google.com",
            "Referer": "https://gemini.google.com/",
        },
    )
    resp_text = opener.open(req, timeout=30).read().decode("utf-8", errors="ignore").strip()
    if not resp_text.startswith("/"):
        raise RuntimeError(f"Unexpected upload response: {resp_text[:200]}")
    return resp_text


def extract_generated_urls_from_stream(raw_resp: str) -> list[str]:
    matches = re.findall(
        r"https://lh3\.googleusercontent\.com/gg(?:-dl)?/[A-Za-z0-9_=-]+",
        raw_resp,
    )
    seen: list[str] = []
    # Prefer /gg-dl/ URLs first, then /gg/
    ordered = sorted(matches, key=lambda u: 0 if "/gg-dl/" in u else 1)
    for url in ordered:
        if url not in seen:
            seen.append(url)
    return seen


def extract_notes_from_stream(raw_resp: str) -> str | None:
    lines = [line.strip() for line in raw_resp.splitlines() if line.strip().startswith("[[")]
    for line in reversed(lines):
        try:
            outer = json.loads(line)
            for entry in outer:
                if not isinstance(entry, list) or len(entry) < 3 or not isinstance(entry[2], str):
                    continue
                payload = json.loads(entry[2])
                if (
                    isinstance(payload, list)
                    and len(payload) > 4
                    and isinstance(payload[4], list)
                    and len(payload[4]) > 0
                    and isinstance(payload[4][0], list)
                    and len(payload[4][0]) > 1
                    and isinstance(payload[4][0][1], list)
                    and len(payload[4][0][1]) > 0
                    and isinstance(payload[4][0][1][0], str)
                ):
                    text = payload[4][0][1][0].strip()
                    if text:
                        text = re.sub(r"http://googleusercontent\.com/image_generation_content/\d+", "", text).strip()
                        if text:
                            return text[:500]
        except Exception:
            continue
    return None


def generate_via_http(
    profile_dir: Path,
    prompt_text: str,
    files_to_upload: list[str],
    output_path: Path,
    proxy_url: str | None,
    timeout_sec: int,
) -> dict[str, Any]:
    cache_path = cookies_cache_path(profile_dir)
    jar = load_cookie_jar(cache_path)
    opener = build_http_opener(jar, proxy_url)

    app_html = opener.open(GEMINI_URL, timeout=20).read().decode("utf-8", errors="ignore")
    sn_match = re.search(r'"SNlM0e":"([^"]+)"', app_html)
    bl_match = re.search(r'"cfb2h":"([^"]+)"', app_html)
    sid_match = re.search(r'"FdrFJe":"([^"]+)"', app_html)
    if not sn_match or not bl_match or not sid_match:
        raise NeedsCookieRefreshError("Missing Gemini session tokens (SNlM0e); refreshing via Chrome")

    file_entries: list[Any] | None = None
    if files_to_upload:
        file_entries = [
            [[upload_file_http(opener, fp)], Path(fp).name]
            for fp in files_to_upload
        ]

    inner = json.dumps(
        [
            [prompt_text, 0, None, file_entries, None, None, 0],
            ["en"],
            [None, None, None, None, None, []],
        ],
        ensure_ascii=False,
    )
    f_req = json.dumps([None, inner], ensure_ascii=False)
    body = urllib.parse.urlencode({"f.req": f_req, "at": sn_match.group(1)}).encode("utf-8")
    qs = urllib.parse.urlencode(
        {
            "bl": bl_match.group(1),
            "f.sid": sid_match.group(1),
            "hl": "en",
            "_reqid": str(int(time.time() * 1000) % 900000 + 100000),
            "rt": "c",
        }
    )
    req = urllib.request.Request(
        f"{STREAM_GENERATE_URL}?{qs}",
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            "Origin": "https://gemini.google.com",
            "Referer": "https://gemini.google.com/",
            "X-Same-Domain": "1",
        },
    )
    raw_resp = opener.open(req, timeout=max(30, timeout_sec)).read().decode("utf-8", errors="ignore")
    urls = extract_generated_urls_from_stream(raw_resp)
    if not urls:
        notes = extract_notes_from_stream(raw_resp)
        raise RuntimeError(
            "Gemini Web HTTP returned no image."
            + (f" Response: {notes}" if notes else "")
        )

    image_bytes: bytes | None = None
    last_dl_err: Exception | None = None
    for base_url in urls:
        candidates = [f"{base_url}=s0", base_url] if "=" not in base_url.rsplit("/", 1)[-1] else [base_url]
        for dl_url in candidates:
            try:
                dl_req = urllib.request.Request(
                    dl_url,
                    headers={"Referer": "https://gemini.google.com/"},
                )
                data = opener.open(dl_req, timeout=30).read()
                if len(data) > 1000:
                    image_bytes = data
                    break
            except Exception as exc:
                last_dl_err = exc
        if image_bytes:
            break

    if not image_bytes:
        raise RuntimeError(f"Failed to download generated image over HTTP: {last_dl_err}")

    persist_jar_to_cache(jar, cache_path)
    mime_type = detect_mime(image_bytes)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_bytes(image_bytes)
    return {
        "ok": True,
        "transport": "http",
        "mimeType": mime_type,
        "outputPath": str(output_path),
        "notes": extract_notes_from_stream(raw_resp),
    }


def _is_pid_running(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def _is_chrome_for_profile(pid: int, profile_dir: Path) -> bool:
    try:
        out = subprocess.check_output(
            ["ps", "-p", str(pid), "-o", "args="],
            text=True,
            timeout=2,
        )
        return str(profile_dir) in out or "Google Chrome" in out
    except Exception:
        return False


def cleanup_stale_singleton_lock(profile_dir: Path) -> None:
    """Remove stale Chrome Singleton* files when no live owner holds the profile."""
    lock_path = profile_dir / "SingletonLock"
    if not os.path.lexists(lock_path):
        return

    pid: int | None = None
    try:
        target = os.readlink(lock_path)
        _, _, suffix = target.rpartition("-")
        if suffix.isdigit():
            pid = int(suffix)
    except OSError:
        pid = None

    if pid is not None and _is_pid_running(pid) and _is_chrome_for_profile(pid, profile_dir):
        try:
            os.kill(pid, 15)
        except OSError:
            pass
        deadline = time.time() + 3.0
        while time.time() < deadline and _is_pid_running(pid):
            time.sleep(0.2)

    for name in ("SingletonLock", "SingletonSocket", "SingletonCookie"):
        candidate = profile_dir / name
        if os.path.lexists(candidate):
            try:
                candidate.unlink()
            except OSError:
                pass


@contextlib.contextmanager
def profile_process_lock(profile_dir: Path) -> Iterator[None]:
    """Serialize Chrome/CDP launches across processes for the same user-data-dir."""
    profile_dir.parent.mkdir(parents=True, exist_ok=True)
    lock_file = profile_dir.parent / f"{profile_dir.name}.lock"
    with open(lock_file, "a+", encoding="utf-8") as fh:
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


def _cdp_endpoint_alive(port: int) -> bool:
    try:
        data = urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1.5).read()
        return b"webSocketDebuggerUrl" in data
    except Exception:
        return False


def _pick_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def stop_cdp_daemon(profile_dir: Path) -> bool:
    state_file = cdp_state_path(profile_dir)
    if not state_file.exists():
        return False
    try:
        state = json.loads(state_file.read_text(encoding="utf-8"))
        pid = int(state.get("pid", 0))
        if pid > 0 and _is_pid_running(pid) and _is_chrome_for_profile(pid, profile_dir):
            os.kill(pid, 15)
            deadline = time.time() + 3.0
            while time.time() < deadline and _is_pid_running(pid):
                time.sleep(0.15)
        state_file.unlink(missing_ok=True)
        return True
    except Exception:
        state_file.unlink(missing_ok=True)
        return False


def run_cdp_daemon(
    profile_dir: Path, port: int, proxy_url: str | None, headed: bool
) -> int:
    import signal
    from playwright.sync_api import sync_playwright

    profile_dir.mkdir(parents=True, exist_ok=True)
    cleanup_stale_singleton_lock(profile_dir)
    proxy_cfg = parse_proxy(proxy_url)
    stop_requested = False

    def _handle_sig(_signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGTERM, _handle_sig)
    signal.signal(signal.SIGINT, _handle_sig)

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=str(profile_dir),
            channel="chrome",
            headless=not headed,
            proxy=proxy_cfg,
            args=[
                f"--remote-debugging-port={port}",
                "--disable-blink-features=AutomationControlled",
            ],
        )
        try:
            while not stop_requested:
                if len(ctx.pages) == 0:
                    break
                time.sleep(0.5)
        finally:
            export_context_cookies(ctx, profile_dir)
            try:
                ctx.close()
            except Exception:
                pass
    return 0


def ensure_cdp_port(profile_dir: Path, proxy_url: str | None, headed: bool) -> int:
    state_file = cdp_state_path(profile_dir)
    if state_file.exists():
        try:
            state = json.loads(state_file.read_text(encoding="utf-8"))
            port = int(state.get("port", 0))
            if port > 0 and _cdp_endpoint_alive(port):
                return port
        except Exception:
            pass

    cleanup_stale_singleton_lock(profile_dir)
    port = _pick_free_port()
    cmd = [
        sys.executable,
        str(Path(__file__).resolve()),
        "--profile-dir",
        str(profile_dir),
        "--cdp-daemon",
        "--cdp-port",
        str(port),
    ]
    if proxy_url:
        cmd.extend(["--proxy", proxy_url])
    if headed:
        cmd.append("--headed")

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )
    deadline = time.time() + 20.0
    while time.time() < deadline:
        if _cdp_endpoint_alive(port):
            state_file.parent.mkdir(parents=True, exist_ok=True)
            state_file.write_text(
                json.dumps({"pid": proc.pid, "port": port}),
                encoding="utf-8",
            )
            return port
        if proc.poll() is not None:
            break
        time.sleep(0.25)
    raise RuntimeError("Failed to start persistent Gemini Web Chrome CDP daemon")


def is_login_required(page: Any) -> bool:
    url = (page.url or "").lower()
    if "accounts.google.com" in url or "servicelogin" in url:
        return True
    try:
        guest_marker = page.locator(
            'a[href*="ServiceLogin"], a:has-text("Войти"), button:has-text("Войти"), a:has-text("Sign in"), button:has-text("Sign in"), img[src*="default-user"]'
        )
        if guest_marker.count() > 0 and guest_marker.first.is_visible():
            return True
    except Exception:
        pass
    return False


def wait_for_editor(page: Any, timeout_ms: int = 20000) -> Any:
    selectors = [
        'rich-textarea div[contenteditable="true"]',
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"]',
        "textarea",
    ]
    deadline = time.time() + (timeout_ms / 1000.0)
    while time.time() < deadline:
        if is_login_required(page):
            return None
        for sel in selectors:
            loc = page.locator(sel)
            if loc.count() > 0 and loc.first.is_visible():
                return loc.first
        time.sleep(0.4)
    return None


def _wait_for_upload_complete(page: Any, timeout_s: float = 15.0) -> None:
    time.sleep(1.0)
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            still_loading = page.evaluate(
                """() => {
                  const spinners = document.querySelectorAll(
                    'uploader-file-preview mat-progress-spinner, uploader-file-preview [role="progressbar"], .input-area mat-progress-spinner, [class*="preview"] [role="progressbar"]'
                  );
                  for (const el of spinners) {
                    if (el.offsetParent !== null) return true;
                  }
                  return false;
                }"""
            )
            if not still_loading:
                return
        except Exception:
            return
        time.sleep(0.4)


def upload_files(page: Any, file_paths: list[str]) -> None:
    if not file_paths:
        return

    image_input = page.locator('input[type="file"][accept*="image"]')
    deadline = time.time() + 8.0
    while time.time() < deadline:
        if image_input.count() > 0:
            image_input.first.set_input_files(file_paths)
            _wait_for_upload_complete(page)
            return
        time.sleep(0.3)

    for trigger_sel in (
        'button[data-test-id="hidden-local-image-upload-button"]',
        'button[aria-label="Загрузка и инструменты"]',
        'button[aria-label="Upload and tools"]',
        'button[aria-label="Открыть меню загрузки файлов"]',
        'button[aria-label*="Upload" i]',
        'button[aria-label*="Add files" i]',
        'button[aria-label*="Add image" i]',
        'button[aria-label*="Загрузить"]',
        'button[aria-label*="Добавить"]',
        'button[data-test-id*="upload" i]',
    ):
        btn = page.locator(trigger_sel)
        if btn.count() == 0:
            continue
        try:
            with page.expect_file_chooser(timeout=4000) as fc_info:
                btn.first.click(force=True)
            fc_info.value.set_files(file_paths)
            _wait_for_upload_complete(page)
            return
        except Exception:
            time.sleep(0.4)
            if image_input.count() > 0:
                image_input.first.set_input_files(file_paths)
                _wait_for_upload_complete(page)
                return
            for item_sel in (
                'button[data-test-id="local-images-files-uploader-button"]',
                '[role="menuitem"]:has-text("Upload")',
                '[role="menuitem"]:has-text("Загрузить")',
                'button:has-text("Upload files")',
                'button:has-text("Upload image")',
                'button:has-text("Загрузить файл")',
            ):
                item = page.locator(item_sel)
                if item.count() > 0:
                    try:
                        with page.expect_file_chooser(timeout=4000) as fc_info:
                            item.first.click(force=True)
                        fc_info.value.set_files(file_paths)
                        _wait_for_upload_complete(page)
                        return
                    except Exception:
                        continue

    any_input = page.locator('input[type="file"]')
    if any_input.count() > 0:
        any_input.first.set_input_files(file_paths)
        _wait_for_upload_complete(page)
        return

    raise RuntimeError("Could not locate file upload control on Gemini Web UI")


def submit_prompt(page: Any, editor: Any, prompt_text: str) -> None:
    editor.click()
    time.sleep(0.2)
    select_all = "Meta+A" if sys.platform == "darwin" else "Control+A"
    page.keyboard.press(select_all)
    page.keyboard.press("Backspace")
    time.sleep(0.1)
    page.keyboard.insert_text(prompt_text)
    time.sleep(0.5)

    for sel in (
        'button[aria-label="Отправить сообщение"]',
        'button[aria-label="Send message"]',
        'button[data-test-id="send-button"]',
        'button[aria-label*="Отправить"]',
        'button[aria-label*="Send" i]',
        "button.send-button",
    ):
        btn = page.locator(sel)
        if btn.count() > 0 and btn.first.is_visible() and not btn.first.is_disabled():
            btn.first.click()
            return
    page.keyboard.press("Enter")


def snapshot_img_srcs(page: Any) -> set[str]:
    try:
        srcs = page.evaluate(
            """() => Array.from(document.querySelectorAll('img')).map(i => i.currentSrc || i.src || '').filter(Boolean)"""
        )
        return set(srcs or [])
    except Exception:
        return set()


def find_new_generated_image(page: Any, initial_srcs: set[str]) -> dict[str, Any] | None:
    try:
        candidates = page.evaluate(
            """(known) => {
              const knownSet = new Set(known || []);
              const imgs = Array.from(document.querySelectorAll('img'));
              const out = [];
              for (const img of imgs) {
                const src = img.currentSrc || img.src || '';
                if (!src || knownSet.has(src)) continue;
                if (img.closest('user-query, .input-area, uploader-file-preview, [class*="input-area"], [class*="file-preview"]')) {
                  continue;
                }
                const w = img.naturalWidth || img.width || 0;
                const h = img.naturalHeight || img.height || 0;
                if (w < 200 || h < 200) continue;
                const inResponse = Boolean(
                  img.closest('model-response, message-content, .response-container, [data-message-author-role="model"]')
                );
                out.push({ src, w, h, area: w * h, inResponse });
              }
              out.sort((a, b) => (Number(b.inResponse) - Number(a.inResponse)) || (b.area - a.area));
              return out;
            }""",
            list(initial_srcs),
        )
        if candidates and len(candidates) > 0:
            return candidates[0]
    except Exception:
        pass
    return None


def download_image_bytes(page: Any, context: Any, src: str, captured: dict[str, bytes]) -> tuple[bytes, str]:
    if src in captured and len(captured[src]) > 0:
        data = captured[src]
        return data, detect_mime(data)

    if src.startswith("data:image/"):
        header, _, b64 = src.partition(",")
        mime = header.split(";")[0].replace("data:", "") or "image/png"
        data = base64.b64decode(b64)
        return data, detect_mime(data, mime)

    if src.startswith("blob:"):
        data_url = page.evaluate(
            """async (url) => {
              try {
                const res = await fetch(url);
                const buf = await res.arrayBuffer();
                const bytes = new Uint8Array(buf);
                let bin = '';
                for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
                return 'data:image/png;base64,' + btoa(bin);
              } catch {
                const imgs = Array.from(document.querySelectorAll('img'));
                const target = imgs.find(i => (i.currentSrc || i.src || '') === url);
                if (!target || !target.naturalWidth || !target.naturalHeight) {
                  throw new Error('Blob fetch failed and matching img element not found');
                }
                const canvas = document.createElement('canvas');
                canvas.width = target.naturalWidth;
                canvas.height = target.naturalHeight;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(target, 0, 0);
                return canvas.toDataURL('image/png');
              }
            }""",
            src,
        )
        header, _, b64 = str(data_url).partition(",")
        mime = header.split(";")[0].replace("data:", "") or "image/png"
        data = base64.b64decode(b64)
        return data, detect_mime(data, mime)

    resp = context.request.get(src, timeout=30000)
    if not resp.ok:
        raise RuntimeError(f"Failed to download generated image ({resp.status})")
    data = resp.body()
    ctype = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
    fallback = ctype if ctype.startswith("image/") else "image/png"
    return data, detect_mime(data, fallback)


def extract_latest_response_text(page: Any) -> str | None:
    try:
        text = page.evaluate(
            """() => {
              const nodes = document.querySelectorAll('model-response message-content, model-response .markdown, message-content');
              if (!nodes || nodes.length === 0) return null;
              const last = nodes[nodes.length - 1];
              const txt = (last.innerText || '').trim();
              return txt ? txt.slice(0, 500) : null;
            }"""
        )
        return text
    except Exception:
        return None


def goto_gemini_with_retry(page: Any, timeout_ms: int = 30000) -> None:
    last_err: Exception | None = None
    for attempt in range(3):
        try:
            page.goto(GEMINI_URL, wait_until="domcontentloaded", timeout=timeout_ms)
            return
        except Exception as exc:
            last_err = exc
            if attempt < 2:
                time.sleep(0.8)
    if last_err is not None:
        raise last_err


def generate_via_cdp(
    profile_dir: Path,
    prompt_text: str,
    files_to_upload: list[str],
    output_path: Path,
    proxy_url: str | None,
    timeout_sec: int,
    headed: bool,
) -> dict[str, Any]:
    from playwright.sync_api import sync_playwright

    captured_responses: dict[str, bytes] = {}
    with profile_process_lock(profile_dir):
        port = ensure_cdp_port(profile_dir, proxy_url, headed)
        with sync_playwright() as p:
            browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
            ctx = browser.contexts[0]
            page = ctx.new_page()
            try:
                def on_response(resp: Any) -> None:
                    try:
                        ctype = (resp.headers.get("content-type") or "").lower()
                        if ctype.startswith("image/") and resp.status == 200:
                            url = resp.url
                            if "googleusercontent.com" in url or "ggpht.com" in url:
                                body = resp.body()
                                if len(body) > 10_000:
                                    captured_responses[url] = body
                    except Exception:
                        pass

                page.on("response", on_response)
                goto_gemini_with_retry(page, timeout_ms=45000)

                editor = wait_for_editor(page, timeout_ms=25000)
                if editor is None:
                    if is_login_required(page):
                        return {
                            "ok": False,
                            "code": "needs_login",
                            "error": "Gemini Web session requires login. Run `bb custom-providers gemini-web login`.",
                        }
                    return {
                        "ok": False,
                        "code": "ui_error",
                        "error": f"Prompt input not found on {page.url}",
                    }

                export_context_cookies(ctx, profile_dir)
                if files_to_upload:
                    upload_files(page, files_to_upload)

                initial_srcs = snapshot_img_srcs(page)
                submit_prompt(page, editor, prompt_text)

                deadline = time.time() + max(30, timeout_sec)
                started_at = time.time()
                best: dict[str, Any] | None = None
                while time.time() < deadline:
                    best = find_new_generated_image(page, initial_srcs)
                    if best is not None:
                        time.sleep(1.5)
                        best2 = find_new_generated_image(page, initial_srcs)
                        if best2 is not None:
                            best = best2
                        break
                    if time.time() - started_at > 5.0:
                        notes = extract_latest_response_text(page)
                        if notes and (
                            "войдите в аккаунт" in notes.lower()
                            or "sign in" in notes.lower()
                            or "просто языковая модель" in notes.lower()
                            or "i'm just a language model" in notes.lower()
                        ):
                            return {
                                "ok": False,
                                "code": "needs_login" if ("войдите" in notes.lower() or "sign in" in notes.lower()) else "no_image",
                                "error": notes,
                            }
                    time.sleep(1.0)

                if best is None:
                    notes = extract_latest_response_text(page)
                    msg = (
                        f"Gemini Web did not return an image within {timeout_sec}s."
                        + (f" Response: {notes}" if notes else "")
                    )
                    return {"ok": False, "code": "no_image", "error": msg}

                image_bytes, mime_type = download_image_bytes(
                    page, ctx, best["src"], captured_responses
                )
                if not image_bytes:
                    return {
                        "ok": False,
                        "code": "empty_image",
                        "error": "Downloaded image from Gemini Web is empty",
                    }

                export_context_cookies(ctx, profile_dir)
                output_path.parent.mkdir(parents=True, exist_ok=True)
                output_path.write_bytes(image_bytes)
                return {
                    "ok": True,
                    "transport": "cdp",
                    "mimeType": mime_type,
                    "outputPath": str(output_path),
                    "notes": extract_latest_response_text(page),
                }
            finally:
                try:
                    page.close()
                except Exception:
                    pass


def run_check(profile_dir: Path, proxy_url: str | None) -> int:
    try:
        from playwright.sync_api import sync_playwright  # noqa: F401
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"Playwright unavailable: {exc}"}))
        return 1

    chrome_exists = Path(CHROME_BIN).exists()
    profile_exists = (
        profile_dir.exists() and any(profile_dir.iterdir())
        if profile_dir.exists()
        else False
    )
    cookies_exists = cookies_cache_path(profile_dir).exists()
    cdp_alive = False
    state_file = cdp_state_path(profile_dir)
    if state_file.exists():
        try:
            cdp_alive = _cdp_endpoint_alive(int(json.loads(state_file.read_text())["port"]))
        except Exception:
            cdp_alive = False

    print(
        json.dumps(
            {
                "ok": chrome_exists and (profile_exists or cookies_exists),
                "chromeExists": chrome_exists,
                "profileExists": profile_exists,
                "cookiesCached": cookies_exists,
                "cdpAlive": cdp_alive,
                "profileDir": str(profile_dir),
                "proxyConfigured": bool(parse_proxy(proxy_url)),
            }
        )
    )
    return 0


def run_login(profile_dir: Path, proxy_url: str | None, timeout_sec: int) -> int:
    from playwright.sync_api import sync_playwright

    profile_dir.mkdir(parents=True, exist_ok=True)
    proxy_cfg = parse_proxy(proxy_url)
    with profile_process_lock(profile_dir):
        stop_cdp_daemon(profile_dir)
        cleanup_stale_singleton_lock(profile_dir)
        with sync_playwright() as p:
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=str(profile_dir),
                channel="chrome",
                headless=False,
                proxy=proxy_cfg,
                args=["--disable-blink-features=AutomationControlled"],
            )
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            goto_gemini_with_retry(page, timeout_ms=45000)
            print(
                "Chrome opened at https://gemini.google.com/app. Sign in to your Google account and close the browser window when ready.",
                flush=True,
            )
            deadline = time.time() + max(60, timeout_sec)
            while time.time() < deadline:
                export_context_cookies(ctx, profile_dir)
                if len(ctx.pages) == 0:
                    break
                try:
                    _ = ctx.pages[0].url
                except Exception:
                    break
                time.sleep(0.5)
            export_context_cookies(ctx, profile_dir)
            try:
                ctx.close()
            except Exception:
                pass
    print(json.dumps({"ok": True, "profileDir": str(profile_dir)}))
    return 0


def run_generate(args: argparse.Namespace) -> int:
    profile_dir = Path(args.profile_dir)
    cookies_exists = cookies_cache_path(profile_dir).exists()
    profile_exists = profile_dir.exists() and any(profile_dir.iterdir())
    if not profile_exists and not cookies_exists:
        print(
            json.dumps(
                {
                    "ok": False,
                    "code": "needs_login",
                    "error": "Gemini Web profile is not initialized. Run `bb custom-providers gemini-web login` first.",
                }
            )
        )
        return 1

    prompt_text = args.prompt or ""
    if args.prompt_file:
        prompt_text = Path(args.prompt_file).read_text(encoding="utf-8")
    prompt_text = prompt_text.strip()
    if not prompt_text:
        print(json.dumps({"ok": False, "code": "invalid", "error": "Prompt is empty"}))
        return 1

    files_to_upload: list[str] = []
    if args.source_image:
        files_to_upload.append(args.source_image)
    if args.ref_image:
        files_to_upload.extend(args.ref_image)

    out_path = Path(args.output)
    transport = (args.transport or "auto").lower()

    if transport in ("auto", "http"):
        try:
            result = generate_via_http(
                profile_dir=profile_dir,
                prompt_text=prompt_text,
                files_to_upload=files_to_upload,
                output_path=out_path,
                proxy_url=args.proxy,
                timeout_sec=args.timeout,
            )
            print(json.dumps(result))
            return 0
        except NeedsCookieRefreshError:
            if transport == "http" and not profile_exists:
                print(
                    json.dumps(
                        {
                            "ok": False,
                            "code": "needs_login",
                            "error": "Gemini Web cookies expired. Run `bb custom-providers gemini-web login`.",
                        }
                    )
                )
                return 1
        except Exception as exc:
            if transport == "http":
                print(json.dumps({"ok": False, "code": "http_error", "error": str(exc)}))
                return 1

    res = generate_via_cdp(
        profile_dir=profile_dir,
        prompt_text=prompt_text,
        files_to_upload=files_to_upload,
        output_path=out_path,
        proxy_url=args.proxy,
        timeout_sec=args.timeout,
        headed=args.headed,
    )
    print(json.dumps(res))
    return 0 if res.get("ok") else 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Gemini Web image runner")
    parser.add_argument("--profile-dir", required=True)
    parser.add_argument("--proxy", default="")
    parser.add_argument("--transport", default="auto", choices=["auto", "http", "cdp"])
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--login", action="store_true")
    parser.add_argument("--cdp-daemon", action="store_true")
    parser.add_argument("--cdp-port", type=int, default=0)
    parser.add_argument("--stop-daemon", action="store_true")
    parser.add_argument("--prompt", default="")
    parser.add_argument("--prompt-file", default="")
    parser.add_argument("--source-image", default="")
    parser.add_argument("--ref-image", action="append", default=[])
    parser.add_argument("--output", default="")
    parser.add_argument("--timeout", type=int, default=180)
    parser.add_argument("--headed", action="store_true")
    args = parser.parse_args()

    profile_dir = Path(args.profile_dir)
    if args.cdp_daemon:
        return run_cdp_daemon(profile_dir, args.cdp_port, args.proxy, args.headed)
    if args.stop_daemon:
        stopped = stop_cdp_daemon(profile_dir)
        print(json.dumps({"ok": True, "stopped": stopped}))
        return 0
    if args.check:
        return run_check(profile_dir, args.proxy)
    if args.login:
        return run_login(profile_dir, args.proxy, max(300, args.timeout))
    if not args.output:
        print(json.dumps({"ok": False, "error": "--output is required"}))
        return 1
    return run_generate(args)


if __name__ == "__main__":
    raise SystemExit(main())
