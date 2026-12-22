"""Unit tests for the standalone rPPG pipeline and session ring buffer."""

from __future__ import annotations

import time

import numpy as np
import pytest

from app.rppg_pipeline import (
    build_active_timeline,
    clean_rgb_matrix,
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


def test_clean_rgb_matrix_saturation_does_not_mask_following_valid_frame() -> None:
    rgb = np.full((30, 9), 150.0, dtype=np.float64)
    has_face = np.ones(30, dtype=bool)
    # Single saturated frame; the next valid frame (index 11) must remain finite
    rgb[10, :] = 255.0
    rgb[11, :] = 152.0

    cleaned = clean_rgb_matrix(rgb, has_face, fps=25, interp_limit=0)
    assert np.isnan(cleaned[10]).all()
    assert np.allclose(cleaned[11], 152.0)


def test_recent_window_sec_recovers_after_earlier_face_dropout() -> None:
    session = RppgSession(
        SessionConfig(
            warmup_sec=10.0,
            window_sec=10.0,
            buffer_max_sec=20.0,
            max_nan_ratio=0.1,
        )
    )
    # 15 seconds total: first 4 seconds missing face (26.7% of full buffer),
    # last 11 seconds 100% detected -> recent 10s window has 100% valid frames.
    frames = _make_synthetic_rgb_frames(duration_sec=15.0, bpm=72.0)
    for f in frames:
        if f["time"] < 4.0:
            f["face_detected"] = False
            f["rppg"] = None

    session.add_frames(frames)
    msg = session.step()
    assert isinstance(msg, RppgResultMessage)
    assert msg.details.valid_frame_ratio == pytest.approx(1.0)
    assert msg.bpm is not None
    assert abs(msg.bpm - 72.0) <= 4.0


def test_physiological_bpm_guard_masks_out_of_range_values() -> None:
    from app.session import _resolve_bpm_outputs

    assert _resolve_bpm_outputs(72.3456) == (72.346, 72.346)
    assert _resolve_bpm_outputs(44.9) == (None, 44.9)
    assert _resolve_bpm_outputs(150.1) == (None, 150.1)
    assert _resolve_bpm_outputs(float("nan")) == (None, None)


def test_out_of_order_and_duplicate_timestamps_are_normalized() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    frames = _make_synthetic_rgb_frames(duration_sec=12.0, bpm=78.0)

    # Shuffle within batches and duplicate several frames
    batch1 = list(reversed(frames[:150]))
    batch2 = list(reversed(frames[145:]))  # overlaps 5 timestamps with batch1
    session.add_frames(batch1)
    session.add_frames(batch2)

    times = [rec[0] for rec in session.frames]
    assert times == sorted(times)
    assert len(times) == len(set(round(t, 6) for t in times))

    msg = session.step()
    assert isinstance(msg, RppgResultMessage)
    assert msg.bpm is not None
    assert abs(msg.bpm - 78.0) <= 3.5


def test_frames_received_while_paused_are_ignored() -> None:
    session = RppgSession(SessionConfig(warmup_sec=10.0, buffer_max_sec=20.0))
    part1 = _make_synthetic_rgb_frames(duration_sec=3.0, bpm=72.0)
    session.add_frames(part1)
    count_before_pause = len(session.frames)

    session.pause(timestamp_ms=part1[-1]["client_epoch_ms"])
    ignored = _make_synthetic_rgb_frames(duration_sec=2.0, bpm=72.0, t_offset=4.0)
    session.add_frames(ignored)

    assert len(session.frames) == count_before_pause


def test_rgb_value_rejects_nan_and_out_of_bounds() -> None:
    from pydantic import ValidationError

    from app.schemas import RGBValue

    assert RGBValue(r=0.0, g=127.5, b=255.0).g == 127.5
    with pytest.raises(ValidationError):
        RGBValue(r=float("nan"), g=100.0, b=100.0)
    with pytest.raises(ValidationError):
        RGBValue(r=256.0, g=100.0, b=100.0)
    with pytest.raises(ValidationError):
        RGBValue(r=-1.0, g=100.0, b=100.0)


def test_session_config_validates_invariants() -> None:
    with pytest.raises(ValueError):
        SessionConfig(window_sec=15.0, buffer_max_sec=10.0)
    with pytest.raises(ValueError):
        SessionConfig(bvp_lowcut_hz=2.5, bvp_highcut_hz=0.75)
    with pytest.raises(ValueError):
        SessionConfig(target_fs=4.0, bvp_lowcut_hz=0.75, bvp_highcut_hz=2.5)
    with pytest.raises(ValueError):
        SessionConfig(max_nan_ratio=1.0)


def test_pipeline_config_validates_invariants() -> None:
    from app.rppg_pipeline import RppgPipelineConfig

    with pytest.raises(ValueError):
        RppgPipelineConfig(pos_window_sec=0.0)
    with pytest.raises(ValueError):
        RppgPipelineConfig(bvp_lowcut_hz=3.0, bvp_highcut_hz=2.0)
    with pytest.raises(ValueError):
        RppgPipelineConfig(bpm_ma_window_sec=-1.0)


def test_calculate_snr_respects_custom_band() -> None:
    from app.rppg_pipeline import calculate_snr

    rng = np.random.default_rng(123)
    fs = 50.0
    t = np.arange(int(fs * 10), dtype=np.float64) / fs
    sig = np.sin(2.0 * np.pi * 3.0 * t) + 0.15 * rng.normal(size=len(t))
    # 3.0 Hz peak is outside [0.75, 2.5] Hz, but dominant inside [2.5, 3.5] Hz
    snr_default = calculate_snr(sig, fs=fs, lowcut=0.75, highcut=2.5)
    snr_custom = calculate_snr(sig, fs=fs, lowcut=2.5, highcut=3.5)
    assert snr_custom > snr_default + 10.0


def test_frame_and_control_timestamps_reject_non_finite() -> None:
    from pydantic import ValidationError

    from app.schemas import PauseMessage, PingMessage, ResumeMessage, RppgFramePayload

    with pytest.raises(ValidationError):
        RppgFramePayload(time=float("nan"))
    with pytest.raises(ValidationError):
        RppgFramePayload(client_perf_ms=float("inf"))
    with pytest.raises(ValidationError):
        PauseMessage(type="pause", timestamp_ms=float("nan"))
    with pytest.raises(ValidationError):
        ResumeMessage(type="resume", timestamp_ms=float("inf"))
    with pytest.raises(ValidationError):
        PingMessage(type="ping", timestamp_ms=float("-inf"))
