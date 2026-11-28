"""Tests for the vendor-neutral backend extension seam (KANBAN_GANTT_READ_ONLY + KANBAN_GANTT_ENRICHER)."""

from __future__ import annotations

import shutil
import sys
import types
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

PLUGIN_DIR = Path(__file__).resolve().parent.parent / "dashboard"
if str(PLUGIN_DIR) not in sys.path:
    sys.path.insert(0, str(PLUGIN_DIR))

from hermes_cli import kanban_db  # noqa: E402
try:
    from hermes_cli import kanban_db_boards as _board_registry  # noqa: E402
    _create_board = _board_registry.create_board
except ImportError:
    _create_board = kanban_db.create_board

try:
    from hermes_cli import kanban_db_connect as _kbc  # noqa: E402
    _connect_board = _kbc.connect
except ImportError:
    _connect_board = kanban_db.connect

import plugin_api  # noqa: E402

SEAM_SLUG = "kanban-gantt-seam-test"


@pytest.fixture()
def seam_board(tmp_path, monkeypatch):
    boards_root = tmp_path / "kanban" / "boards"
    monkeypatch.setenv("KANBAN_GANTT_BOARDS", str(boards_root))
    monkeypatch.setenv("HERMES_HOME", str(tmp_path))
    monkeypatch.setenv("HERMES_KANBAN_HOME", str(tmp_path))
    monkeypatch.delenv("KANBAN_GANTT_READ_ONLY", raising=False)
    monkeypatch.delenv("KANBAN_GANTT_ENRICHER", raising=False)

    _create_board(SEAM_SLUG)
    conn = _connect_board(board=SEAM_SLUG)
    spark = kanban_db.create_task(
        conn,
        title="[Auth Upgrade] Fix token rotation failure",
        body="WHY NOW\nNightly OAuth refresh failed.\n\nSCOPE\nShip unattended rotation.",
        priority=2,
        created_by="test",
    )
    child = kanban_db.create_task(
        conn,
        title="Implement refresh retry",
        body="SCOPE\nAdd retry backoff.",
        priority=2,
        created_by="test",
        parents=[spark],
    )
    conn.close()
    yield {"slug": SEAM_SLUG, "spark": spark, "child": child}
    shutil.rmtree(tmp_path, ignore_errors=True)


def test_default_lineage_and_initiatives_rollup(seam_board):
    http = TestClient(plugin_api.create_app(allow_cors=False))
    res = http.get(f"/gantt?board={seam_board['slug']}")
    assert res.status_code == 200
    data = res.json()
    assert data["read_only"] is False
    assert len(data["initiatives"]) == 1

    init = data["initiatives"][0]
    assert init["origin_id"] == seam_board["spark"]
    assert init["initiative"] == "Auth Upgrade"
    assert "Nightly OAuth refresh failed." in init["problem"]
    assert "Ship unattended rotation." in init["purpose"]
    assert init["total_cards"] == 2

    by_id = {t["id"]: t for t in data["tasks"]}
    assert by_id[seam_board["child"]]["origin_id"] == seam_board["spark"]
    assert by_id[seam_board["child"]]["lineage_parents"] == [seam_board["spark"]]

    detail_res = http.get(f"/tasks/{seam_board['child']}?board={seam_board['slug']}")
    assert detail_res.status_code == 200
    detail = detail_res.json()["task"]
    assert detail["origin_id"] == seam_board["spark"]
    assert [a["id"] for a in detail["ancestors"]] == [seam_board["spark"]]


def test_read_only_mode_blocks_writes_and_allows_reads(seam_board, monkeypatch):
    monkeypatch.setenv("KANBAN_GANTT_READ_ONLY", "1")
    http = TestClient(plugin_api.create_app(allow_cors=False))

    meta = http.get("/meta").json()
    assert meta["read_only"] is True
    assert meta["writes"] is False

    gantt = http.get(f"/gantt?board={seam_board['slug']}")
    assert gantt.status_code == 200
    assert gantt.json()["read_only"] is True

    post_res = http.post(f"/tasks?board={seam_board['slug']}", json={"title": "Blocked write"})
    assert post_res.status_code == 403

    patch_res = http.patch(
        f"/tasks/{seam_board['child']}/status?board={seam_board['slug']}",
        json={"action": "done"},
    )
    assert patch_res.status_code == 403


def test_custom_enricher_hook_and_fail_closed_error(seam_board, monkeypatch):
    mod = types.ModuleType("_custom_test_enricher")

    def custom_enrich(conn, slug, payload, kind="snapshot"):
        out = dict(payload)
        out["enriched_kind"] = kind
        out["enriched_board"] = slug
        return out

    mod.enrich = custom_enrich
    sys.modules["_custom_test_enricher"] = mod
    try:
        monkeypatch.setenv("KANBAN_GANTT_ENRICHER", "_custom_test_enricher:enrich")
        http = TestClient(plugin_api.create_app(allow_cors=False))

        snap = http.get(f"/gantt?board={seam_board['slug']}")
        assert snap.status_code == 200
        assert snap.json()["enriched_kind"] == "snapshot"
        assert snap.json()["enriched_board"] == seam_board["slug"]

        task_res = http.get(f"/tasks/{seam_board['spark']}?board={seam_board['slug']}")
        assert task_res.status_code == 200
        assert task_res.json()["task"]["enriched_kind"] == "task"

        # Fail-closed HTTP 503 if configured enricher is missing or raises
        monkeypatch.setenv("KANBAN_GANTT_ENRICHER", "_missing_enricher_module:enrich")
        broken = http.get(f"/gantt?board={seam_board['slug']}")
        assert broken.status_code == 503
    finally:
        sys.modules.pop("_custom_test_enricher", None)
