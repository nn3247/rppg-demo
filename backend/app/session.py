"""Per-connection rPPG session, compact ring buffer, and pause/resume management."""

from __future__ import annotations

from collections import deque
import time
import uuid
from dataclasses import dataclass
from typing import Any, Callable, Deque, Mapping, Optional, Sequence

import numpy as np

from .rppg_pipeline import (
    RealtimeRppgPipeline,
    RppgPipelineConfig,
    RppgPipelineOutput,
    build_active_timeline,
)
from .schemas import (
    ErrorMessage,
    RppgFramePayload,
    RppgResultDetails,
    RppgResultMessage,
    StatusMessage,
    WarmupMessage,
    WarningMessage,
)


_NAN_RGB_ROW: tuple[float, ...] = (float("nan"),) * 9


@dataclass(frozen=True)
class SessionConfig:
    """Lifecycle and timing parameters for a single /ws/rppg session."""

    warmup_sec: float = 10.0
    window_sec: float = 10.0
    buffer_max_sec: float = 20.0
    stride_sec: float = 1.0
    target_fs: float = 50.0
    max_nan_ratio: float = 0.1
    pause_timeout_sec: float = 300.0
    pause_check_interval_sec: float = 5.0
    pos_window_sec: float = 1.6
    bvp_lowcut_hz: float = 0.75
    bvp_highcut_hz: float = 2.5
    bvp_filter_order: int = 2
    bpm_ma_window_sec: float = 5.0
    bpm_ma_enabled: bool = True
    bpm_ma_center: bool = False

    def __post_init__(self) -> None:
        if self.warmup_sec <= 0.0:
            raise ValueError("warmup_sec must be > 0")
        if self.window_sec <= 0.0:
            raise ValueError("window_sec must be > 0")
        if self.buffer_max_sec < self.window_sec:
            raise ValueError("buffer_max_sec must be >= window_sec")
        if self.stride_sec <= 0.0:
            raise ValueError("stride_sec must be > 0")
        if self.target_fs <= 0.0:
            raise ValueError("target_fs must be > 0")
        if not (0.0 <= self.max_nan_ratio < 1.0):
            raise ValueError("max_nan_ratio must be in [0.0, 1.0)")
        if self.pause_timeout_sec <= 0.0:
            raise ValueError("pause_timeout_sec must be > 0")
        if self.pause_check_interval_sec <= 0.0:
            raise ValueError("pause_check_interval_sec must be > 0")
        nyquist = self.target_fs / 2.0
        if not (0.0 < self.bvp_lowcut_hz < self.bvp_highcut_hz < nyquist):
            raise ValueError(
                "Must satisfy 0 < bvp_lowcut_hz < bvp_highcut_hz < target_fs / 2"
            )
        if self.bvp_filter_order < 1:
            raise ValueError("bvp_filter_order must be >= 1")


def _resolve_bpm_outputs(
    raw_bpm: float,
) -> tuple[Optional[float], Optional[float]]:
    """Return ``(display_bpm, unmasked_raw_bpm)`` guarding display values to [45, 150] BPM."""
    unmasked = round(float(raw_bpm), 3) if np.isfinite(raw_bpm) else None
    if unmasked is not None and 45.0 <= unmasked <= 150.0:
        return unmasked, unmasked
    return None, unmasked


def _extract_rgb_tuple(
    frame: RppgFramePayload | Mapping[str, Any],
) -> tuple[bool, tuple[float, ...]]:
    """Extract ``(has_face, (both_rgb..., left_rgb..., right_rgb...))`` with minimal overhead."""
    if isinstance(frame, RppgFramePayload):
        rppg = frame.rppg
        face_flag = frame.face_detected
        if rppg is None or face_flag is False:
            return False, _NAN_RGB_ROW
        has_face = True if face_flag is None else bool(face_flag)
        if not has_face:
            return False, _NAN_RGB_ROW
        return (
            True,
            (
                float(rppg.both_cheeks.r),
                float(rppg.both_cheeks.g),
                float(rppg.both_cheeks.b),
                float(rppg.left_cheek.r),
                float(rppg.left_cheek.g),
                float(rppg.left_cheek.b),
                float(rppg.right_cheek.r),
                float(rppg.right_cheek.g),
                float(rppg.right_cheek.b),
            ),
        )

    face_flag = frame.get("face_detected", frame.get("faceDetected"))
    rppg_dict = frame.get("rppg")
    if not isinstance(rppg_dict, Mapping) or face_flag is False:
        return False, _NAN_RGB_ROW

    both = rppg_dict.get("bothCheeks") or rppg_dict.get("both_cheeks")
    left = rppg_dict.get("leftCheek") or rppg_dict.get("left_cheek")
    right = rppg_dict.get("rightCheek") or rppg_dict.get("right_cheek")
    if not (
        isinstance(both, Mapping)
        and isinstance(left, Mapping)
        and isinstance(right, Mapping)
    ):
        return False, _NAN_RGB_ROW

    return (
        True,
        (
            float(both["r"]),
            float(both["g"]),
            float(both["b"]),
            float(left["r"]),
            float(left["g"]),
            float(left["b"]),
            float(right["r"]),
            float(right["g"]),
            float(right["b"]),
        ),
    )


class RppgSession:
    """Isolated per-connection state for compact RGB buffering and rPPG execution."""

    def __init__(
        self,
        config: Optional[SessionConfig] = None,
        pipeline: Optional[RealtimeRppgPipeline] = None,
        clock: Callable[[], float] = time.monotonic,
        session_id: Optional[str] = None,
    ) -> None:
        self.session_id = session_id or f"sess_{uuid.uuid4().hex[:12]}"
        self.config = config or SessionConfig()
        self.clock = clock

        pipe_cfg = RppgPipelineConfig(
            warmup_sec=self.config.warmup_sec,
            window_sec=self.config.window_sec,
            target_fs=self.config.target_fs,
            max_nan_ratio=self.config.max_nan_ratio,
            pos_window_sec=self.config.pos_window_sec,
            bvp_lowcut_hz=self.config.bvp_lowcut_hz,
            bvp_highcut_hz=self.config.bvp_highcut_hz,
            bvp_filter_order=self.config.bvp_filter_order,
            bpm_ma_window_sec=self.config.bpm_ma_window_sec,
            bpm_ma_enabled=self.config.bpm_ma_enabled,
            bpm_ma_center=self.config.bpm_ma_center,
        )
        self.pipeline = pipeline or RealtimeRppgPipeline(pipe_cfg)

        # Compact ring buffer of (stream_time_sec, has_face, 9-tuple RGB)
        self.frames: Deque[tuple[float, bool, tuple[float, ...]]] = deque()
        self._t0_perf_ms: Optional[float] = None
        self._t0_epoch_ms: Optional[float] = None
        self._first_stream_time_sec: Optional[float] = None
        self._last_frame_stream_sec: Optional[float] = None
        self._epoch_offset_sec: Optional[float] = None

        # Pause / resume timeline tracking (preserved across pause/resume)
        self.is_paused: bool = False
        self.paused_at_wall: Optional[float] = None
        self.paused_at_stream_sec: Optional[float] = None
        self.total_paused_ms: float = 0.0
        self.pause_intervals: list[tuple[float, float]] = []

        # 1Hz cadence control
        self.last_step_active_sec: Optional[float] = None
        self.latest_active_elapsed_sec: float = 0.0

    def _resolve_stream_time_sec(
        self, frame: RppgFramePayload | Mapping[str, Any]
    ) -> float:
        """Map incoming frame timestamps onto a consistent seconds timeline."""
        if isinstance(frame, RppgFramePayload):
            raw_time = frame.time
            perf_ms = frame.client_perf_ms
            epoch_ms = frame.client_epoch_ms
        else:
            raw_time = frame.get("time")
            perf_ms = frame.get("clientPerfMs", frame.get("client_perf_ms"))
            epoch_ms = frame.get("clientEpochMs", frame.get("client_epoch_ms"))

        if raw_time is not None and np.isfinite(float(raw_time)):
            t_sec = float(raw_time)
        elif perf_ms is not None and np.isfinite(float(perf_ms)):
            if self._t0_perf_ms is None:
                self._t0_perf_ms = float(perf_ms)
            t_sec = (float(perf_ms) - self._t0_perf_ms) / 1000.0
        elif epoch_ms is not None and np.isfinite(float(epoch_ms)):
            if self._t0_epoch_ms is None:
                self._t0_epoch_ms = float(epoch_ms)
            t_sec = (float(epoch_ms) - self._t0_epoch_ms) / 1000.0
        else:
            raise ValueError("Frame contains no valid numeric timestamp.")

        if self._first_stream_time_sec is None or t_sec < self._first_stream_time_sec:
            self._first_stream_time_sec = t_sec

        if epoch_ms is not None and np.isfinite(float(epoch_ms)):
            self._epoch_offset_sec = t_sec - (float(epoch_ms) / 1000.0)

        return t_sec

    def _resolve_control_stream_sec(self, timestamp_ms: Optional[float]) -> float:
        """Convert pause/resume message timestamp_ms onto the stream timeline."""
        if (
            timestamp_ms is not None
            and np.isfinite(float(timestamp_ms))
            and self._epoch_offset_sec is not None
        ):
            return float(timestamp_ms) / 1000.0 + self._epoch_offset_sec

        if self.paused_at_stream_sec is not None and self.paused_at_wall is not None:
            return self.paused_at_stream_sec + max(
                0.0, self.clock() - self.paused_at_wall
            )

        return (
            self._last_frame_stream_sec
            if self._last_frame_stream_sec is not None
            else 0.0
        )

    def pause(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Pause processing while preserving the ring buffer for up to 300s."""
        if not self.is_paused:
            self.is_paused = True
            self.paused_at_wall = self.clock()
            self.paused_at_stream_sec = self._resolve_control_stream_sec(
                timestamp_ms
            )
        return StatusMessage(status="paused", total_paused_ms=self.total_paused_ms)

    def resume(self, timestamp_ms: Optional[float] = None) -> StatusMessage:
        """Resume from pause, recording the excluded pause interval."""
        if self.is_paused:
            resume_stream_sec = self._resolve_control_stream_sec(timestamp_ms)
            pause_start = (
                self.paused_at_stream_sec
                if self.paused_at_stream_sec is not None
                else resume_stream_sec
            )
            if resume_stream_sec > pause_start:
                self.pause_intervals.append((pause_start, resume_stream_sec))
                self.total_paused_ms += (resume_stream_sec - pause_start) * 1000.0
            self.is_paused = False
            self.paused_at_wall = None
            self.paused_at_stream_sec = None
        return StatusMessage(status="resumed", total_paused_ms=self.total_paused_ms)

    def is_pause_timed_out(self) -> bool:
        """Return True when paused duration >= ``pause_timeout_sec`` (300s)."""
        if not self.is_paused or self.paused_at_wall is None:
            return False
        return (self.clock() - self.paused_at_wall) >= self.config.pause_timeout_sec

    def _trim_ring_buffer(self) -> float:
        """Retain up to ``buffer_max_sec`` of active timeline frames cleanly."""
        if len(self.frames) < 2:
            return 0.0

        if not self.pause_intervals:
            newest_t = self.frames[-1][0]
            cutoff_t = newest_t - self.config.buffer_max_sec
            while len(self.frames) > 2 and self.frames[0][0] < cutoff_t:
                self.frames.popleft()
            return max(0.0, newest_t - self.frames[0][0])

        raw_times = np.fromiter(
            (f[0] for f in self.frames),
            dtype=np.float64,
            count=len(self.frames),
        )
        keep_mask, active_times = build_active_timeline(
            raw_times, self.pause_intervals
        )
        if len(active_times) < 2:
            return 0.0

        active_span = float(active_times[-1] - active_times[0])
        if active_span <= self.config.buffer_max_sec:
            return active_span

        cutoff_active = float(active_times[-1] - self.config.buffer_max_sec)
        first_keep_active_idx = int(
            np.searchsorted(active_times, cutoff_active, side="left")
        )
        kept_raw_indices = np.flatnonzero(keep_mask)
        if first_keep_active_idx >= len(kept_raw_indices):
            return active_span

        cutoff_raw_time = float(raw_times[kept_raw_indices[first_keep_active_idx]])
        while self.frames and self.frames[0][0] < cutoff_raw_time:
            self.frames.popleft()
        self.pause_intervals = [
            (s, e) for (s, e) in self.pause_intervals if e > cutoff_raw_time
        ]
        return float(active_times[-1] - active_times[first_keep_active_idx])

    def add_frames(
        self, incoming: Sequence[RppgFramePayload | Mapping[str, Any]]
    ) -> float:
        """Append incoming micro-batch frames, keep ascending order, and trim buffer."""
        if self.is_paused:
            return self.latest_active_elapsed_sec

        added: list[tuple[float, bool, tuple[float, ...]]] = []
        for item in incoming:
            t_sec = self._resolve_stream_time_sec(item)
            has_face, rgb_row = _extract_rgb_tuple(item)
            added.append((t_sec, has_face, rgb_row))

        if not added:
            return self.latest_active_elapsed_sec

        if len(added) > 1:
            added.sort(key=lambda rec: rec[0])
            batch_deduped: list[tuple[float, bool, tuple[float, ...]]] = []
            for rec in added:
                if batch_deduped and abs(rec[0] - batch_deduped[-1][0]) <= 1e-9:
                    batch_deduped[-1] = rec
                else:
                    batch_deduped.append(rec)
            added = batch_deduped

        self._last_frame_stream_sec = added[-1][0]

        # O(k) fast-path when incoming batch arrives monotonically after current tail.
        if not self.frames or added[0][0] > self.frames[-1][0] + 1e-9:
            self.frames.extend(added)
        else:
            merged = list(self.frames)
            merged.extend(added)
            merged.sort(key=lambda rec: rec[0])
            deduped: list[tuple[float, bool, tuple[float, ...]]] = []
            for rec in merged:
                if deduped and abs(rec[0] - deduped[-1][0]) <= 1e-9:
                    deduped[-1] = rec
                else:
                    deduped.append(rec)
            self.frames = deque(deduped)

        active_span = self._trim_ring_buffer()

        if len(self.frames) > 1:
            self.latest_active_elapsed_sec = active_span
        elif self.frames and self._first_stream_time_sec is not None:
            self.latest_active_elapsed_sec = max(
                0.0,
                self.frames[-1][0]
                - self._first_stream_time_sec
                - (self.total_paused_ms / 1000.0),
            )

        return self.latest_active_elapsed_sec

    def _current_cumulative_active_sec(self) -> float:
        if not self.frames or self._first_stream_time_sec is None:
            return 0.0
        return max(
            0.0,
            self.frames[-1][0]
            - self._first_stream_time_sec
            - (self.total_paused_ms / 1000.0),
        )

    def should_run_step(self) -> bool:
        """Return True when at least ``stride_sec`` has elapsed on active timeline."""
        if self.is_paused or not self.frames:
            return False
        if self.last_step_active_sec is None:
            return True
        if self._first_stream_time_sec is None:
            return False
        cum_active = self._current_cumulative_active_sec()
        return (cum_active - self.last_step_active_sec) >= (
            self.config.stride_sec - 1e-6
        )

    def snapshot_for_step(self) -> dict[str, Any]:
        """Capture an immutable NumPy snapshot on the event loop for ``asyncio.to_thread``."""
        cum_active_sec = self._current_cumulative_active_sec()
        self.last_step_active_sec = cum_active_sec
        n = len(self.frames)
        raw_times = np.fromiter(
            (rec[0] for rec in self.frames), dtype=np.float64, count=n
        )
        has_face = np.fromiter(
            (rec[1] for rec in self.frames), dtype=bool, count=n
        )
        rgb_matrix = (
            np.array([rec[2] for rec in self.frames], dtype=np.float64)
            if n > 0
            else np.empty((0, 9), dtype=np.float64)
        )
        return {
            "raw_times": raw_times,
            "has_face": has_face,
            "rgb_matrix": rgb_matrix,
            "pause_intervals": list(self.pause_intervals),
            "cum_active_sec": cum_active_sec,
        }

    def step_from_snapshot(
        self, snapshot: Mapping[str, Any]
    ) -> WarmupMessage | WarningMessage | RppgResultMessage | ErrorMessage:
        """Execute the rPPG pipeline on a previously captured snapshot."""
        t_start = time.perf_counter()
        cum_active_sec = float(snapshot["cum_active_sec"])

        out: RppgPipelineOutput = self.pipeline.process(
            raw_times=snapshot["raw_times"],
            rgb_matrix=snapshot["rgb_matrix"],
            has_face=snapshot["has_face"],
            pause_intervals=snapshot["pause_intervals"],
        )

        if out.warning_code == "LOW_FACE_DETECTION_RATE":
            return WarningMessage(
                code="LOW_FACE_DETECTION_RATE",
                message="直近ウィンドウ内の顔検出率が低下しています",
            )

        if not out.ready:
            return WarmupMessage(
                elapsed_sec=round(float(out.active_duration_sec), 3),
                required_sec=self.config.warmup_sec,
            )

        process_ms = (time.perf_counter() - t_start) * 1000.0
        display_bpm, unmasked_bpm = _resolve_bpm_outputs(out.bpm)
        snr_db = (
            round(float(out.snr_db), 3)
            if (np.isfinite(out.snr_db) and out.snr_db > -90.0)
            else None
        )

        return RppgResultMessage(
            time=round(float(cum_active_sec), 3),
            bpm=display_bpm,
            details=RppgResultDetails(
                raw_bpm=unmasked_bpm,
                snr_db=snr_db,
                selected_roi=out.selected_roi,
                valid_frame_ratio=round(float(out.valid_frame_ratio), 4),
            ),
            process_ms=round(float(process_ms), 3),
        )

    def step(
        self,
    ) -> WarmupMessage | WarningMessage | RppgResultMessage | ErrorMessage:
        """Run one synchronous rPPG step against the current ring buffer."""
        return self.step_from_snapshot(self.snapshot_for_step())
