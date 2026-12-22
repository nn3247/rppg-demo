"""WebSocket and HTTP integration tests for /health and /ws/rppg."""

from __future__ import annotations

import time

import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.session import SessionConfig


def _build_batch(start_idx: int, count: int, bpm: float = 72.0, fps: float = 25.0) -> list[dict]:
    freq_hz = bpm / 60.0
    frames: list[dict] = []
    for i in range(start_idx, start_idx + count):
        t = i / fps
        p = float(np.sin(2.0 * np.pi * freq_hz * t))
        rgb = {
            "r": round(180.0 + 0.4 * p, 3),
            "g": round(140.0 + 2.2 * p, 3),
            "b": round(120.0 + 0.3 * p, 3),
        }
        frames.append(
            {
                "time": round(t, 4),
                "client_perf_ms": round(t * 1000.0, 2),
                "client_epoch_ms": round(1_765_937_960_000.0 + t * 1000.0, 2),
                "face_detected": True,
                "rppg": {
                    "leftCheek": rgb,
                    "rightCheek": rgb,
                    "bothCheeks": rgb,
                },
            }
        )
    return frames


def test_health_endpoint() -> None:
    app = create_app()
    client = TestClient(app)
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["warmup_sec"] == 10.0
    assert body["window_sec"] == 10.0
    assert body["buffer_max_sec"] == 20.0
    assert body["stride_sec"] == 1.0
    assert body["pause_timeout_sec"] == 300.0


def test_ws_origin_trailing_slash_normalized(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOWED_ORIGINS", "http://localhost:3000/")
    app = create_app()
    client = TestClient(app)
    with client.websocket_connect(
        "/ws/rppg", headers={"origin": "http://localhost:3000"}
    ) as ws:
        ready = ws.receive_json()
        assert ready["type"] == "ready"
        assert ready["pause_timeout_sec"] == 300.0


def test_ws_origin_rejected() -> None:
    app = create_app()
    client = TestClient(app)
    with pytest.raises(WebSocketDisconnect) as exc_info:
        with client.websocket_connect(
            "/ws/rppg", headers={"origin": "http://evil.example.com"}
        ):
            pass
    assert exc_info.value.code == 4003


def test_ws_rppg_warmup_then_result_and_ping_pause_resume() -> None:
    app = create_app()
    client = TestClient(app)

    with client.websocket_connect(
        "/ws/rppg", headers={"origin": "http://localhost:3000"}
    ) as ws:
        ready = ws.receive_json()
        assert ready["type"] == "ready"
        assert ready["warmup_sec"] == 10.0
        assert ready["stride_sec"] == 1.0
        assert ready["pause_timeout_sec"] == 300.0

        # Heartbeat ping / pong
        ws.send_json({"type": "ping", "timestamp_ms": 123456})
        pong = ws.receive_json()
        assert pong == {"type": "pong", "timestamp_ms": 123456}

        # Stream 12 seconds (300 frames) in 5-frame micro-batches
        received: list[dict] = []
        for idx in range(0, 305, 5):
            ws.send_json({"type": "frames", "frames": _build_batch(idx, 5, bpm=72.0)})
            # Trigger synchronous drain on 1s boundaries via ping roundtrip
            if idx % 25 == 0:
                ws.send_json({"type": "ping", "timestamp_ms": idx})
                while True:
                    msg = ws.receive_json()
                    if msg["type"] == "pong" and msg["timestamp_ms"] == idx:
                        break
                    received.append(msg)

        # Poll via ping/pong until an in-flight rppg_result arrives (avoids flaky fixed sleep)
        deadline = time.monotonic() + 2.0
        poll_seq = 900000
        while not any(m["type"] == "rppg_result" for m in received):
            assert time.monotonic() < deadline, "Timed out waiting for rppg_result"
            poll_seq += 1
            ws.send_json({"type": "ping", "timestamp_ms": poll_seq})
            while True:
                msg = ws.receive_json()
                if msg["type"] == "pong" and msg["timestamp_ms"] == poll_seq:
                    break
                received.append(msg)
            if not any(m["type"] == "rppg_result" for m in received):
                time.sleep(0.01)

        warmup_msgs = [m for m in received if m["type"] == "warmup"]
        result_msgs = [m for m in received if m["type"] == "rppg_result"]
        assert len(warmup_msgs) >= 1
        assert len(result_msgs) >= 1

        last_res = result_msgs[-1]
        assert last_res["bpm"] is not None
        assert abs(last_res["bpm"] - 72.0) <= 3.0
        assert last_res["details"]["snr_db"] is not None
        assert last_res["details"]["snr_db"] > 3.0
        assert last_res["details"]["selected_roi"] == "both"

        # Pause & resume (drain any in-flight rppg_result emitted just before pause)
        ws.send_json({"type": "pause", "timestamp_ms": 1_765_937_973_000.0})
        st_pause = ws.receive_json()
        while st_pause["type"] != "status":
            received.append(st_pause)
            st_pause = ws.receive_json()
        assert st_pause["status"] == "paused"

        ws.send_json({"type": "resume", "timestamp_ms": 1_765_937_978_000.0})
        st_resume = ws.receive_json()
        assert st_resume["type"] == "status"
        assert st_resume["status"] == "resumed"
        assert st_resume["total_paused_ms"] == pytest.approx(5000.0, abs=10.0)


def test_ws_rppg_invalid_json_and_unknown_type() -> None:
    app = create_app()
    client = TestClient(app)

    with client.websocket_connect("/ws/rppg") as ws:
        assert ws.receive_json()["type"] == "ready"

        ws.send_text("{not-valid-json")
        err1 = ws.receive_json()
        assert err1["type"] == "error"
        assert err1["code"] == "INVALID_JSON"

        ws.send_json({"type": "calibration"})
        err2 = ws.receive_json()
        assert err2["type"] == "error"
        assert err2["code"] == "UNKNOWN_MESSAGE_TYPE"

        ws.send_json({"type": "frames", "frames": []})
        err3 = ws.receive_json()
        assert err3["type"] == "error"
        assert err3["code"] == "VALIDATION_ERROR"

        bad_frame = _build_batch(0, 1)[0]
        bad_frame["rppg"]["bothCheeks"]["r"] = 300.0
        ws.send_json({"type": "frames", "frames": [bad_frame]})
        err4 = ws.receive_json()
        assert err4["type"] == "error"
        assert err4["code"] == "VALIDATION_ERROR"


def test_ws_rppg_pause_timeout_closes_with_4008() -> None:
    app = create_app(
        session_config_override=SessionConfig(
            pause_timeout_sec=0.15,
            pause_check_interval_sec=0.05,
        )
    )
    client = TestClient(app)

    with client.websocket_connect("/ws/rppg") as ws:
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"type": "pause", "timestamp_ms": 1000.0})
        assert ws.receive_json()["status"] == "paused"

        err = ws.receive_json()
        assert err["type"] == "error"
        assert err["code"] == "PAUSE_TIMEOUT"
        assert "0.15s" in err["message"]

        with pytest.raises(WebSocketDisconnect) as exc_info:
            ws.receive_text()
        assert exc_info.value.code == 4008


def test_ws_rppg_pause_resume_drops_stale_inflight_step(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import threading

    from app.session import RppgSession

    started = threading.Event()
    release = threading.Event()
    original_step = RppgSession.step_from_snapshot

    def slow_step(self: RppgSession, snapshot: dict):
        started.set()
        release.wait(timeout=2.0)
        return original_step(self, snapshot)

    monkeypatch.setattr(RppgSession, "step_from_snapshot", slow_step)

    app = create_app()
    client = TestClient(app)

    with client.websocket_connect("/ws/rppg") as ws:
        assert ws.receive_json()["type"] == "ready"

        # First batch immediately triggers step_task (last_step_active_sec is None)
        ws.send_json({"type": "frames", "frames": _build_batch(0, 5, bpm=72.0)})
        assert started.wait(timeout=2.0)

        # Pause and quickly resume while the pre-pause step is still in flight
        ws.send_json({"type": "pause", "timestamp_ms": 1_765_937_961_000.0})
        st_pause = ws.receive_json()
        assert st_pause["type"] == "status"
        assert st_pause["status"] == "paused"

        ws.send_json({"type": "resume", "timestamp_ms": 1_765_937_962_000.0})
        st_resume = ws.receive_json()
        assert st_resume["type"] == "status"
        assert st_resume["status"] == "resumed"

        # Let the stale worker thread finish, then flush with a ping/pong
        release.set()
        time.sleep(0.05)
        ws.send_json({"type": "ping", "timestamp_ms": 4242})
        reply = ws.receive_json()
        assert reply == {"type": "pong", "timestamp_ms": 4242}
