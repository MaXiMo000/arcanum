"""The picture the page draws while a fresh database opens: the seeded database's state, as the API sends it.

web/src/seed-state.json lets the page show the database at once, instead of a spinner, while the server starts a
session or, on the static site, while Python loads in the browser. It must match what the engine then sends:
ARCANUM_UPDATE_SEED_STATE=1 python -m pytest tests/test_seed_state.py rewrites it.
"""

import json
import os
from pathlib import Path

import pytest

pytest.importorskip("fastapi")
pytest.importorskip("httpx")

from fastapi.testclient import TestClient

from arcanum.server.app import Settings, create_app

SNAPSHOT = Path(__file__).parents[1] / "web" / "src" / "seed-state.json"
# Which pages the buffer pool holds, and how long the log is, vary between runs: each worker process hashes strings
# differently, which changes the order a few pages are read in. Everything else must match exactly.
VOLATILE = {"pager", "wal"}


def stable(state):
    return {key: value for key, value in state.items() if key not in VOLATILE}


def test_the_page_draws_the_seeded_database_while_it_opens(tmp_path):
    with TestClient(create_app(Settings(data_dir=str(tmp_path / "data"), web_dir=str(tmp_path / "no-web")))) as client:
        session = client.post("/sessions").json()["id"]
        state = client.get(f"/sessions/{session}/state").json()
    if os.environ.get("ARCANUM_UPDATE_SEED_STATE"):
        SNAPSHOT.write_text(json.dumps(state, indent=1) + "\n")
    saved = json.loads(SNAPSHOT.read_text())
    assert saved.keys() == state.keys() and stable(saved) == stable(state), (
        "web/src/seed-state.json no longer matches the engine; rewrite it with ARCANUM_UPDATE_SEED_STATE=1")
