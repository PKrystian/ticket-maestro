"""
Locust load test: USERS_TOTAL users register at the same moment.

What each simulated user does (exactly once):
  1. Waits at a barrier until all USERS_TOTAL users have started, so the
     requests are released together rather than trickling in.
  2. Obtains an ID token:
       - local:  creates a unique account on the local Firebase Auth emulator;
       - remote: takes a pre-issued token from TOKENS_FILE (one per line).
  3. POST /api/auth/profile, which creates the server-owned `users/{uid}` doc.

Safety (mirrors tests/performance/k6/lib.js and docs/PERFORMANCE_TESTING.md):
  - Default target is http://localhost:8080 and the emulator is localhost:9099.
  - A remote TARGET_URL is refused unless ALLOW_REMOTE_LOAD_TESTS=true AND
    TOKENS_FILE is given. Account creation against remote Google Auth is never
    performed by this script.
  - Never run this in CI.

Local run (1000 users, all at once):
  locust -f tests/performance/locust/locustfile.py --headless \
    -u 1000 -r 1000 --run-time 2m --csv tests/performance/results/register-local

Remote run (explicit opt-in, pre-issued tokens, one per line):
  ALLOW_REMOTE_LOAD_TESTS=true \
  TARGET_URL=https://ticket-maestro-latest.onrender.com \
  TOKENS_FILE=/absolute/path/tokens.txt USERS_TOTAL=1000 \
  locust -f tests/performance/locust/locustfile.py --headless \
    -u 1000 -r 1000 --run-time 2m --csv tests/performance/results/register-remote

Keep -u equal to USERS_TOTAL, otherwise the barrier waits for the timeout.
"""

import itertools
import os
import re
import threading
import uuid
from urllib.parse import urlparse

from gevent.event import Event
from locust import HttpUser, constant, events, task
from locust.exception import StopUser

# Default target is the live Render deployment, per the owner's explicit opt-in.
TARGET_URL = os.getenv("TARGET_URL", "https://ticket-maestro-latest.onrender.com").rstrip("/")
AUTH_EMULATOR_URL = os.getenv("AUTH_EMULATOR_URL", "http://localhost:9099").rstrip("/")
TOKENS_FILE = os.getenv("TOKENS_FILE")
# Public Firebase web API key (not a secret); required for remote sign-up without TOKENS_FILE.
FIREBASE_WEB_API_KEY = os.getenv("FIREBASE_WEB_API_KEY")
USERS_TOTAL = int(os.getenv("USERS_TOTAL", "1000"))
BARRIER_TIMEOUT = float(os.getenv("BARRIER_TIMEOUT", "120"))

LOCAL_HOST = re.compile(r"^(localhost|127\.0\.0\.1|::1)$")
IS_REMOTE = not LOCAL_HOST.match(urlparse(TARGET_URL).hostname or "")


def _guard_targets() -> None:
    if IS_REMOTE and not TOKENS_FILE and not FIREBASE_WEB_API_KEY:
        raise SystemExit("Remote runs need TOKENS_FILE or FIREBASE_WEB_API_KEY.")
    if not IS_REMOTE and not LOCAL_HOST.match(urlparse(AUTH_EMULATOR_URL).hostname or ""):
        raise SystemExit("Local runs must use a local Firebase Auth emulator.")


_guard_targets()

_remote_tokens: list[str] = []
if TOKENS_FILE:
    with open(TOKENS_FILE, encoding="utf-8") as handle:
        _remote_tokens = [line.strip() for line in handle if line.strip()]
    if len(_remote_tokens) < USERS_TOTAL:
        raise SystemExit(f"TOKENS_FILE has {len(_remote_tokens)} tokens; need {USERS_TOTAL}.")

_token_index = itertools.count()
_token_lock = threading.Lock()

_started = 0
_all_started = Event()


def _mark_started() -> None:
    global _started
    _started += 1
    if _started >= USERS_TOTAL:
        _all_started.set()


class RegistrationUser(HttpUser):
    """One registration per simulated user; all users are released together."""

    wait_time = constant(0)
    # Host is set by --host or TARGET_URL below; absolute URLs are used for the emulator.
    host = TARGET_URL

    def on_start(self) -> None:
        self.email = f"loadtest-{uuid.uuid4().hex[:16]}@example.test"
        self.password = uuid.uuid4().hex  # random per user, never stored or reused
        _mark_started()
        if not _all_started.wait(timeout=BARRIER_TIMEOUT):
            raise StopUser()

    def _next_remote_token(self) -> str | None:
        with _token_lock:
            index = next(_token_index)
        return _remote_tokens[index] if index < len(_remote_tokens) else None

    def _signup_token(self) -> str | None:
        if IS_REMOTE:
            url = f"https://identitytoolkit.googleapis.com/v1/accounts:signUp?key={FIREBASE_WEB_API_KEY}"
            name = "auth:signUp (remote Google Auth)"
        else:
            url = f"{AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key"
            name = "auth:signUp (emulator)"
        body = {"email": self.email, "password": self.password, "returnSecureToken": True}
        with self.client.post(url, json=body, name=name, catch_response=True) as response:
            if response.status_code != 200:
                response.failure(f"signUp returned {response.status_code}")
                return None
            return response.json().get("idToken")

    @task
    def register(self) -> None:
        token = self._next_remote_token() if TOKENS_FILE else self._signup_token()
        if not token:
            raise StopUser()

        with self.client.post(
            "/api/auth/profile",
            headers={"Authorization": f"Bearer {token}"},
            name="POST /api/auth/profile",
            catch_response=True,
        ) as response:
            if response.status_code != 200:
                response.failure(f"profile returned {response.status_code}")
            elif response.json().get("role") != "USER":
                response.failure("profile created without role USER")

        raise StopUser()


@events.test_start.add_listener
def _announce(environment, **_kwargs) -> None:
    if TOKENS_FILE:
        mode = "pre-issued tokens"
    else:
        mode = "remote Google Auth sign-up" if IS_REMOTE else "local emulator"
    print(f"Target {TARGET_URL} | mode: {mode} | barrier: {USERS_TOTAL} users")
