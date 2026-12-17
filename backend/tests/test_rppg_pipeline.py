"""Unit tests for the standalone rPPG pipeline and session ring buffer."""

from __future__ import annotations

import time

import numpy as np
import pytest

from app.rppg_pipeline import (
    RealtimeRppgPipeline,
    RppgPipelineConfig,
    build_active_timeline,
)
from app.schemas import RppgResultMessage, WarmupMessage, WarningMessage
from app.session import RppgSession, SessionConfig


def _make_synthetic_rgb_frames(
    duration_sec: float,
    bpm: float = 72.0,
    fps: float = 25.0,
    t_offset: float = 0.0,
    left_noise: float = 0.0,
    right_noise: float = 0.0,
    both_noise: float = 0.0,
    seed: int = 42,
) -> list[dict]:
    """Generate realistic 25fps synthetic RGB frames with pulsatile green modulation."""
    rng = np.random.default_rng(seed)
    n = int(round(duration_sec * fps)) + 1
    times = t_offset + np.arange(n, dtype=np.float64) / fps
    freq_hz = bpm / 60.0
    # POS signal: green channel has strongest hemoglobin pulsatile absorption
    pulse = np.sin(2.0 * np.pi * freq_hz * times)

    frames: list[dict] = []
    for i, t in enumerate(times):
        p = float(pulse[i])
        base_r = 180.0 + 0.4 * p
        base_g = 140.0 + 2.2 * p
        base_b = 120.0 + 0.3 * p

        def _add_noise(val: float, sigma: float) -> float:
            if sigma <= 0.0:
                return val
            return float(np.clip(val + rng.normal(0.0, sigma), 10.0, 240.0))

        frames.append(
            {
                "time": float(t),
                "client_perf_ms": float(t * 1000.0),
                "client_epoch_ms": float(1_765_937_960_000.0 + t * 1000.0),
                "face_detected": True,
                "rppg": {
                    "leftCheek": {
                        "r": _add_noise(base_r, left_noise),
                        "g": _add_noise(base_g, left_noise),
                        "b": _add_noise(base_b, left_noise),
                    },
                    "rightCheek": {
                        "r": _add_noise(base_r, right_noise),
                        "g": _add_noise(base_g, right_noise),
                        "b": _add_noise(base_b, right_noise),
                    },
                    "bothCheeks": {
                        "r": _add_noise(base_r, both_noise),
                        "g": _add_noise(base_g, both_noise),
                        "b": _add_noise(base_b, both_noise),
                    },
                },
            }
        )
    return frames


def test_warmup_below_10s_returns_warmup_message() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(duration_sec=6.0, bpm=72.0)
    session.add_frames(frames)

    msg = session.step()
    assert isinstance(msg, WarmupMessage)
    assert msg.required_sec == pytest.approx(10.0)
    assert msg.elapsed_sec == pytest.approx(6.0, abs=0.1)


@pytest.mark.parametrize("target_bpm", [72.0, 90.0])
def test_synthetic_sine_wave_bpm_accuracy_and_latency(target_bpm: float) -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(duration_sec=12.0, bpm=target_bpm)
    session.add_frames(frames)

    t0 = time.perf_counter()
    msg = session.step()
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert isinstance(msg, RppgResultMessage)
    assert msg.type == "rppg_result"
    assert msg.bpm is not None
    assert abs(msg.bpm - target_bpm) <= 3.0
    assert msg.details.snr_db is not None
    assert msg.details.snr_db > 3.0
    assert msg.details.selected_roi == "both"
    assert msg.details.valid_frame_ratio == pytest.approx(1.0)
    assert msg.process_ms < 250.0
    assert elapsed_ms < 300.0


def test_selects_single_cheek_when_significantly_higher_snr() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(
        duration_sec=14.0,
        bpm=75.0,
        left_noise=10.0,
        both_noise=10.0,
        right_noise=0.0,
        seed=7,
    )
    session.add_frames(frames)

    msg = session.step()
    assert isinstance(msg, RppgResultMessage)
    assert msg.details.selected_roi == "right"
    assert msg.bpm is not None
    assert abs(msg.bpm - 75.0) <= 3.5


def test_outlier_and_spike_robustness() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(duration_sec=12.0, bpm=72.0)
    # Inject a brief saturation dropout and luminance spike (< 10% frames)
    for idx in (50, 51, 120):
        frames[idx]["rppg"]["bothCheeks"] = {"r": 255.0, "g": 255.0, "b": 255.0}
    frames[180]["rppg"]["bothCheeks"]["g"] += 45.0

    session.add_frames(frames)
    msg = session.step()
    assert isinstance(msg, RppgResultMessage)
    assert msg.bpm is not None
    assert abs(msg.bpm - 72.0) <= 4.0


def test_low_face_detection_rate_warning() -> None:
    session = RppgSession(
        SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0, max_nan_ratio=0.1)
    )
    frames = _make_synthetic_rgb_frames(duration_sec=12.0, bpm=72.0)
    # Mark 20% of frames as face undetected (> 10% threshold)
    for i in range(0, len(frames), 5):
        frames[i]["face_detected"] = False
        frames[i]["rppg"] = None

    session.add_frames(frames)
    msg = session.step()
    assert isinstance(msg, WarningMessage)
    assert msg.code == "LOW_FACE_DETECTION_RATE"


def test_pause_resume_preserves_buffer_and_active_timeline() -> None:
    fake_now = [100.0]
    session = RppgSession(
        SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0),
        clock=lambda: fake_now[0],
    )

    # First 6 seconds active
    part1 = _make_synthetic_rgb_frames(duration_sec=6.0, bpm=72.0, t_offset=0.0)
    session.add_frames(part1)
    assert isinstance(session.step(), WarmupMessage)

    # Pause for 30 seconds
    pause_epoch_ms = part1[-1]["client_epoch_ms"] + 40.0
    st_pause = session.pause(timestamp_ms=pause_epoch_ms)
    assert st_pause.status == "paused"
    assert not session.is_pause_timed_out()

    # Advance 30s and resume
    fake_now[0] += 30.0
    resume_epoch_ms = pause_epoch_ms + 30_000.0
    st_resume = session.resume(timestamp_ms=resume_epoch_ms)
    assert st_resume.status == "resumed"
    assert st_resume.total_paused_ms == pytest.approx(30_000.0, abs=10.0)

    # Stream 5 more seconds after the 30s gap -> total 11s active (phase-aligned)
    part2 = _make_synthetic_rgb_frames(duration_sec=5.0, bpm=72.0, t_offset=36.04)
    # Keep epoch offset aligned with stream timestamps
    for f in part2:
        f["client_epoch_ms"] = 1_765_937_960_000.0 + f["time"] * 1000.0
    session.add_frames(part2)

    msg = session.step()
    assert isinstance(msg, RppgResultMessage)
    assert msg.bpm is not None
    assert abs(msg.bpm - 72.0) <= 4.0


def test_ring_buffer_trims_to_buffer_max_sec() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(duration_sec=30.0, bpm=72.0)
    # Feed in 5-frame micro-batches
    for i in range(0, len(frames), 5):
        session.add_frames(frames[i : i + 5])

    span = session.frames[-1][0] - session.frames[0][0]
    assert 19.5 <= span <= 20.5


def test_build_active_timeline_excludes_pause_intervals() -> None:
    raw = np.array([0.0, 1.0, 2.0, 5.0, 6.0, 10.0, 11.0], dtype=np.float64)
    keep, active = build_active_timeline(raw, pause_intervals=[(3.0, 8.0)])
    assert keep.tolist() == [True, True, True, False, False, True, True]
    assert np.allclose(active, [0.0, 1.0, 2.0, 5.0, 6.0])
