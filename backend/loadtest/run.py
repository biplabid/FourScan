"""Load test for the FourScan API.

Simulates people using the app at the same time: each virtual user signs in, then keeps
browsing, saving scans, analysing and asking questions with pauses in between, like a person.

Run it only against a server started with LOADTEST_MODE=true (fake Google sign-in, fake AI,
so it costs nothing), never against production. See backend/DEPLOY.md, "Load test".

    python loadtest/run.py --base-url http://127.0.0.1:8000 --users 500 --duration 120
"""

import argparse
import asyncio
import random
import statistics
import time
from collections import defaultdict

import httpx

TEXT = "AIRTEL POSTPAID BILL\nBill date 05 Mar 2026\nAmount due Rs 1,249.00\nPay by 20 Mar 2026\n" * 8

# (action, weight): roughly what a person does in the app.
ACTIONS = [
    ("list", 40),
    ("index", 20),
    ("get", 15),
    ("analyze", 10),
    ("usage", 8),
    ("ask", 7),
]


class Stats:
    def __init__(self):
        self.latency: dict[str, list[float]] = defaultdict(list)
        self.status: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
        self.errors: dict[str, int] = defaultdict(int)
        self.client_errors: dict[str, int] = defaultdict(int)  # 4xx details, to explain them

    def record(self, name: str, seconds: float, status: int | None):
        self.latency[name].append(seconds)
        if status is None:
            self.errors[name] += 1
        else:
            self.status[name][status] += 1


class Session:
    """One virtual user's headers on the shared HTTP client."""

    def __init__(self, client: httpx.AsyncClient, headers: dict[str, str]):
        self.client = client
        self.headers = headers

    async def request(self, method: str, url: str, **kw):
        return await self.client.request(method, url, headers=self.headers, **kw)


async def call(stats: Stats, name: str, client: Session, method: str, url: str, **kw):
    start = time.perf_counter()
    try:
        res = await client.request(method, url, **kw)
        stats.record(name, time.perf_counter() - start, res.status_code)
        if 400 <= res.status_code < 500 and res.status_code != 429:
            stats.client_errors[f"{res.status_code} {res.text[:90]}"] += 1
        return res
    except httpx.HTTPError:
        stats.record(name, time.perf_counter() - start, None)
        return None


async def user(n: int, http: httpx.AsyncClient, args, stats: Stats, stop_at: float):
    headers = {"X-FourScan-Country": random.choice(["IN", "US", "DE", "BR", "ID", "GB"])}
    c = Session(http, headers)
    if True:  # keeps the body indented as one block
        await asyncio.sleep(random.uniform(0, args.ramp))  # people do not all arrive at once
        res = await call(stats, "sign_in", c, "POST", "/api/auth/google", json={"id_token": f"loadtest:{n}"})
        if res is None or res.status_code != 200:
            return
        headers["Authorization"] = f"Bearer {res.json()['token']}"
        await call(stats, "me", c, "GET", "/api/me")
        await call(stats, "settings", c, "PATCH", "/api/me/settings", json={"ai_enabled": True})

        docs: list[str] = []
        names, weights = zip(*ACTIONS)
        while time.monotonic() < stop_at:
            action = random.choices(names, weights)[0]
            if action == "list":
                await call(stats, "list", c, "GET", "/api/documents", params={"limit": 50})
            elif action == "index":
                body = {
                    "drive_file_id": f"lt-{n}-{len(docs)}",
                    "kind": "pdf",
                    "title": f"Bill {len(docs)}",
                    "category": "bill",
                    "pages": 2,
                    "size": 250_000,
                    "summary": ["A bill."],
                    "ocr_pages": [TEXT, TEXT],
                }
                res = await call(stats, "index", c, "POST", "/api/documents", json=body)
                if res is not None and res.status_code == 201:
                    docs.append(res.json()["id"])
            elif action == "get" and docs:
                await call(stats, "get", c, "GET", f"/api/documents/{random.choice(docs)}")
            elif action == "analyze":
                pages = [f"{TEXT} {random.random()}"]  # new text each time: no cache hits
                await call(stats, "analyze", c, "POST", "/api/ai/analyze", json={"pages": pages})
            elif action == "usage":
                await call(stats, "usage", c, "GET", "/api/ai/usage")
            elif action == "ask" and docs:
                await call(
                    stats, "ask", c, "POST", f"/api/documents/{random.choice(docs)}/ask",
                    json={"question": "How much do I owe?"},
                )
            await asyncio.sleep(random.uniform(args.think_min, args.think_max))


def pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(p / 100 * len(ordered)))]


def report(stats: Stats, elapsed: float):
    total = sum(len(v) for v in stats.latency.values())
    print(f"\n{total} requests in {elapsed:.0f} s = {total / elapsed:.1f} requests/s\n")
    print(f"{'endpoint':10} {'count':>7} {'p50 ms':>8} {'p95 ms':>8} {'p99 ms':>8} {'max ms':>8}  statuses")
    for name, values in sorted(stats.latency.items()):
        ms = [v * 1000 for v in values]
        statuses = dict(stats.status[name])
        if stats.errors[name]:
            statuses["conn-error"] = stats.errors[name]
        print(
            f"{name:10} {len(values):7} {pct(ms, 50):8.0f} {pct(ms, 95):8.0f} {pct(ms, 99):8.0f}"
            f" {max(ms):8.0f}  {statuses}"
        )
    bad = sum(
        n for codes in stats.status.values() for code, n in codes.items() if code >= 500
    ) + sum(stats.errors.values())
    print(f"\nserver errors + connection errors: {bad} ({bad / max(total, 1):.2%})")
    if stats.latency:
        all_ms = [v * 1000 for vs in stats.latency.values() for v in vs if vs is not None]
        print(f"overall median {statistics.median(all_ms):.0f} ms")


async def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    parser.add_argument("--users", type=int, default=200)
    parser.add_argument("--duration", type=int, default=60, help="seconds")
    parser.add_argument("--ramp", type=float, default=15, help="seconds over which users arrive")
    parser.add_argument("--think-min", type=float, default=1.0)
    parser.add_argument("--think-max", type=float, default=4.0)
    parser.add_argument("--id-offset", type=int, default=0, help="first virtual user number")
    parser.add_argument(
        "--connections", type=int, default=0, help="connection pool size (default: one per user)"
    )
    args = parser.parse_args()

    # One client and connection pool for all virtual users (like many phones behind one NAT).
    pool = args.connections or args.users
    limits = httpx.Limits(max_connections=pool, max_keepalive_connections=pool)
    async with httpx.AsyncClient(base_url=args.base_url, timeout=30, limits=limits) as http:
        (await http.get("/api/health")).raise_for_status()
        stats = Stats()
        start = time.monotonic()
        stop_at = start + args.duration
        await asyncio.gather(*(user(args.id_offset + n, http, args, stats, stop_at) for n in range(args.users)))
    report(stats, time.monotonic() - start)


if __name__ == "__main__":
    asyncio.run(main())
