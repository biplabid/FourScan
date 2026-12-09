"""Checks each configured AI provider once, with made-up text (no user data).

    .venv\\Scripts\\python scripts\\check_ai.py

Reads the keys from backend/.env like the server does. For each provider it runs one analysis
and one question and prints the answer, the time taken, or the error (for a wrong model name it
also lists the models the key can use).
"""

import asyncio
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.main import build_ai  # noqa: E402

PAGES = [
    "AIRTEL POSTPAID BILL\nCustomer: A. Kumar  Account 1-2345678\nBill date 05 Mar 2026\n"
    "Amount due Rs 1,249.00\nPay by 20 Mar 2026",
    "Itemised charges\nMonthly rental 499.00\nData add-on 600.00\nGST 18% 150.00\nTotal 1,249.00",
]


async def list_models(base_url: str, key: str) -> list[str]:
    async with httpx.AsyncClient(timeout=15) as c:
        res = await c.get(f"{base_url}/models", headers={"Authorization": f"Bearer {key}"})
        return sorted(m["id"] for m in res.json().get("data", [])) if res.status_code == 200 else []


async def main() -> None:
    settings = get_settings()
    chain = build_ai(settings)
    if chain is None:
        print("No AI keys are set in backend/.env.")
        return
    for provider in chain.providers:
        print(f"\n== {provider.name} ({getattr(provider, 'model', '')})")
        try:
            t = time.perf_counter()
            a = await provider.analyze(PAGES, "pdf")
            print(f"analyze {time.perf_counter() - t:.1f}s: {a.title!r} [{a.category}] {a.key_fields}")
            t = time.perf_counter()
            ans = await provider.chat(a.title, PAGES, [], "How much GST did I pay?")
            print(f"chat    {time.perf_counter() - t:.1f}s: {ans.text!r} pages {ans.pages}")
        except Exception as e:  # report and move on to the next provider
            print(f"FAILED: {e}")
            base = getattr(provider, "base_url", None)
            if base:
                key = getattr(settings, f"{provider.name}_api_key")
                models = await list_models(base, key)
                if models:
                    print("models this key can use:", ", ".join(models))


if __name__ == "__main__":
    asyncio.run(main())
