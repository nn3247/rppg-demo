"""Self-contained, NumPy-centric in-memory rPPG signal processing pipeline.

Implements the complete rPPG extraction chain with zero external workspace
dependencies so ``rppg_demo/`` can live in its own standalone repository:
  1. Active timeline reconstruction (excluding pause intervals) & missing-face check
  2. RGB outlier / spike cleaning (physical bounds, 1st-diff spike, short linear interp)
  3. 50Hz PCHIP resampling (vectorized across all 9 RGB channels)
  4. POS algorithm (Wang et al., 2016 Algorithm 1, vectorized via sliding_window_view)
  5. 2nd-order zero-phase Butterworth bandpass filter (0.75-2.5 Hz)
  6. Welch PSD SNR computation & ROI selection (both / left / right)
  7. NeuroKit2 Elgendi peak detection & 5s causal moving-average BPM
"""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from typing import Optional, Sequence

os.environ.setdefault("MPLCONFIGDIR", "/tmp/matplotlib-cache")

import neurokit2 as nk
import numpy as np
import pandas as pd
from numpy.lib.stride_tricks import sliding_window_view
from scipy.interpolate import PchipInterpolator
from scipy.signal import butter, sosfiltfilt, welch

logger = logging.getLogger(__name__)


# Column order inside compact (N, 9) RGB arrays:
#   0..2: bothCheeks (r, g, b)
#   3..5: leftCheek  (r, g, b)
#   6..8: rightCheek (r, g, b)
ROI_SLICES: tuple[tuple[str, slice], ...] = (
    ("both", slice(0, 3)),
    ("left", slice(3, 6)),
    ("right", slice(6, 9)),
)


@dataclass(frozen=True)
class RppgPipelineConfig:
    """Signal processing parameters for the standalone rPPG pipeline."""

    warmup_sec: float = 10.0
    window_sec: float = 10.0
    target_fs: float = 50.0
    max_nan_ratio: float = 0.1
    rgb_clean_fps: int = 50
    rgb_min_val: float = 5.0
    rgb_max_val: float = 250.0
    rgb_diff_threshold: float = 15.0
    rgb_sigma_threshold: float = 3.0
    rgb_interp_limit: int = 5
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
        if self.target_fs <= 0.0:
            raise ValueError("target_fs must be > 0")
        if not (0.0 <= self.max_nan_ratio < 1.0):
            raise ValueError("max_nan_ratio must be in [0.0, 1.0)")
        if self.pos_window_sec <= 0.0:
            raise ValueError("pos_window_sec must be > 0")
        nyquist = self.target_fs / 2.0
        if not (0.0 < self.bvp_lowcut_hz < self.bvp_highcut_hz < nyquist):
            raise ValueError(
                "Must satisfy 0 < bvp_lowcut_hz < bvp_highcut_hz < target_fs / 2"
            )
        if self.bvp_filter_order < 1:
            raise ValueError("bvp_filter_order must be >= 1")
        if self.bpm_ma_window_sec < 0.0:
            raise ValueError("bpm_ma_window_sec must be >= 0")


@dataclass
class RppgPipelineOutput:
    """Result bundle produced by one rPPG pipeline invocation."""

    ready: bool
    active_duration_sec: float
    valid_frame_ratio: float
    warning_code: Optional[str] = None
    bpm: float = float("nan")
    snr_db: float = float("nan")
    selected_roi: Optional[str] = None


# ── Active Timeline Helpers ──────────────────────────────────────────────────


def _merge_pause_intervals(
    pause_intervals: Optional[Sequence[tuple[float, float]]],
) -> list[tuple[float, float]]:
    """Sort and merge overlapping ``(pause_start, resume_end)`` intervals."""
    if not pause_intervals:
        return []

    valid = sorted(
        (float(s), float(e))
        for s, e in pause_intervals
        if np.isfinite(s) and np.isfinite(e) and float(e) > float(s)
    )
    if not valid:
        return []

    merged: list[tuple[float, float]] = [valid[0]]
    for start, end in valid[1:]:
        prev_start, prev_end = merged[-1]
        if start <= prev_end:
            merged[-1] = (prev_start, max(prev_end, end))
        else:
            merged.append((start, end))
    return merged


def build_active_timeline(
    raw_times: np.ndarray,
    pause_intervals: Optional[Sequence[tuple[float, float]]] = None,
) -> tuple[np.ndarray, np.ndarray]:
    """Exclude paused intervals and return ``(keep_mask, active_times)``.

    Timestamps inside ``[pause_start, resume_end)`` are excluded, and completed
    pause durations are subtracted so the remaining active timeline stays
    strictly continuous across pauses and resumes.
    """
    times = np.asarray(raw_times, dtype=np.float64)
    n = len(times)
    if n == 0:
        return np.zeros(0, dtype=bool), np.zeros(0, dtype=np.float64)

    merged_pauses = _merge_pause_intervals(pause_intervals)
    keep_mask = np.isfinite(times)

    if merged_pauses:
        paused_offset = np.zeros(n, dtype=np.float64)
        for p_start, p_end in merged_pauses:
            in_pause = (times >= p_start) & (times < p_end)
            keep_mask &= ~in_pause
            paused_offset += np.where(times >= p_end, p_end - p_start, 0.0)
        active_times = times[keep_mask] - paused_offset[keep_mask]
    else:
        active_times = times[keep_mask]

    if len(active_times) > 1:
        kept_indices = np.flatnonzero(keep_mask)
        monotonic = np.concatenate(([True], np.diff(active_times) > 1e-9))
        if not np.all(monotonic):
            final_mask = np.zeros(n, dtype=bool)
            final_mask[kept_indices[monotonic]] = True
            return final_mask, active_times[monotonic]

    return keep_mask, active_times


# ── Signal Processing Primitives ─────────────────────────────────────────────


def _fill_1d_linear_edge(arr: np.ndarray) -> np.ndarray:
    """Fast 1D linear interpolation with edge bfill/ffill (zero pandas overhead)."""
    out = np.asarray(arr, dtype=np.float64)
    finite = np.isfinite(out)
    if finite.all():
        return out
    if not finite.any():
        return out.copy()
    idx = np.arange(len(out), dtype=np.float64)
    return np.interp(idx, idx[finite], out[finite])


def clean_rgb_matrix(
    rgb: np.ndarray,
    has_face: np.ndarray,
    *,
    fps: int = 50,
    min_val: float = 5.0,
    max_val: float = 250.0,
    diff_threshold: float = 15.0,
    sigma_threshold: float = 3.0,
    interp_limit: int = 5,
) -> np.ndarray:
    """Mask physical saturation, 1st-diff spikes, and missing faces; interp short gaps."""
    arr = np.array(rgb, dtype=np.float64, copy=True)
    if arr.size == 0:
        return arr

    # 1. Apply physical saturation / occlusion and face-missing masks first so
    #    saturated frames do not induce false 1st-diff spikes on adjacent valid frames.
    mask_physical = (arr <= min_val) | (arr >= max_val)
    arr[mask_physical] = np.nan
    if has_face is not None and len(has_face) == len(arr):
        arr[~has_face] = np.nan

    # 2. Sudden luminance spike check (centered 1s rolling window on |diff|)
    window_size = max(3, int(fps * 1.0))
    df_diff = pd.DataFrame(arr).diff().abs()
    roll_mean = df_diff.rolling(
        window=window_size, min_periods=1, center=True
    ).mean()
    roll_std = (
        df_diff.rolling(window=window_size, min_periods=1, center=True)
        .std()
        .fillna(0.0)
    )
    mask_spike = (
        (df_diff > (roll_mean + sigma_threshold * roll_std))
        & (df_diff > diff_threshold)
    ).to_numpy()

    # 3. Mask detected spikes
    arr[mask_spike] = np.nan

    # 4. Interpolate only short gaps (up to interp_limit frames)
    if np.isnan(arr).any() and interp_limit > 0:
        arr = (
            pd.DataFrame(arr)
            .interpolate(method="linear", limit=interp_limit)
            .to_numpy(dtype=np.float64)
        )

    return arr


def resample_rgb_matrix(
    times: np.ndarray,
    rgb: np.ndarray,
    target_fs: float = 50.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Resample ``(N, 9)`` RGB matrix onto a uniform ``target_fs`` Hz grid via PCHIP."""
    dt = 1.0 / target_fs
    t_new = np.arange(float(times[0]), float(times[-1]), dt, dtype=np.float64)
    n_new = len(t_new)
    n_cols = rgb.shape[1]
    if n_new == 0:
        return t_new, np.empty((0, n_cols), dtype=np.float64)

    nan_mask = np.isnan(rgb)
    if not nan_mask.any():
        # Fast path: all 9 channels interpolated in one vectorized PCHIP call.
        interp_fn = PchipInterpolator(times, rgb, axis=0, extrapolate=True)
        return t_new, np.asarray(interp_fn(t_new), dtype=np.float64)

    out = np.full((n_new, n_cols), np.nan, dtype=np.float64)
    for col in range(n_cols):
        if nan_mask[:, col].all():
            continue
        y_filled = _fill_1d_linear_edge(rgb[:, col])
        out[:, col] = PchipInterpolator(times, y_filled, extrapolate=True)(t_new)

    return t_new, out


def pos_algorithm(
    r: np.ndarray,
    g: np.ndarray,
    b: np.ndarray,
    fs: float = 50.0,
    window_sec: float = 1.6,
) -> np.ndarray:
    """Plane-Orthogonal-to-Skin (POS) algorithm (Wang et al., 2016 Algorithm 1)."""
    r_arr = _fill_1d_linear_edge(r)
    g_arr = _fill_1d_linear_edge(g)
    b_arr = _fill_1d_linear_edge(b)
    n = len(r_arr)
    out = np.zeros(n, dtype=np.float64)
    win_len = int(window_sec * fs)

    if win_len <= 0 or n < win_len:
        return out

    r_w = sliding_window_view(r_arr, win_len)
    g_w = sliding_window_view(g_arr, win_len)
    b_w = sliding_window_view(b_arr, win_len)

    r_n = r_w / (np.mean(r_w, axis=1, keepdims=True) + 1e-8)
    g_n = g_w / (np.mean(g_w, axis=1, keepdims=True) + 1e-8)
    b_n = b_w / (np.mean(b_w, axis=1, keepdims=True) + 1e-8)

    s1 = g_n - b_n
    s2 = -2.0 * r_n + g_n + b_n

    std_s1 = np.std(s1, axis=1, keepdims=True)
    std_s2 = np.std(s2, axis=1, keepdims=True)
    alpha = std_s1 / (std_s2 + 1e-8)
    h = s1 + alpha * s2
    h -= np.mean(h, axis=1, keepdims=True)

    m = h.shape[0]
    for k in range(win_len):
        out[k : k + m] += h[:, k]

    return out


def apply_bvp_bandpass(
    bvp_signal: np.ndarray,
    fs: float = 50.0,
    lowcut: float = 0.75,
    highcut: float = 2.5,
    order: int = 2,
    sos: Optional[np.ndarray] = None,
) -> np.ndarray:
    """Zero-phase Butterworth bandpass filter for the cardiac band (0.75-2.5 Hz)."""
    arr = np.asarray(bvp_signal, dtype=np.float64)
    valid_mask = np.isfinite(arr)
    if int(valid_mask.sum()) < order * 3:
        return arr.copy()

    filled = _fill_1d_linear_edge(arr)
    if sos is None:
        sos = butter(
            N=order,
            Wn=[lowcut, highcut],
            btype="bandpass",
            output="sos",
            fs=fs,
        )
    filtered = sosfiltfilt(sos, filled)
    if not valid_mask.all():
        filtered = filtered.copy()
        filtered[~valid_mask] = np.nan
    return filtered


def calculate_snr(
    bvp_signal: np.ndarray,
    fs: float = 50.0,
    lowcut: float = 0.75,
    highcut: float = 2.5,
) -> float:
    """Compute Welch PSD Signal-to-Noise Ratio (dB) in the [lowcut, highcut] Hz band."""
    valid_data = _fill_1d_linear_edge(bvp_signal)
    if len(valid_data) < int(fs * 2) or not np.isfinite(valid_data).all():
        return -99.0

    freqs, psd = welch(
        valid_data, fs=fs, nperseg=min(len(valid_data), int(fs * 10))
    )

    pulse_band_mask = (freqs >= lowcut) & (freqs <= highcut)
    if not np.any(pulse_band_mask) or float(np.sum(psd[pulse_band_mask])) == 0.0:
        return -99.0

    freqs_band = freqs[pulse_band_mask]
    psd_band = psd[pulse_band_mask]
    f_hr = float(freqs_band[int(np.argmax(psd_band))])

    half_bw = 0.15
    signal_mask = (
        ((freqs >= f_hr - half_bw) & (freqs <= f_hr + half_bw))
        | ((freqs >= 2.0 * f_hr - half_bw) & (freqs <= 2.0 * f_hr + half_bw))
    )
    noise_mask = pulse_band_mask & (~signal_mask)

    p_signal = float(np.sum(psd[signal_mask]))
    p_noise = float(np.sum(psd[noise_mask]))

    if p_signal <= 1e-12:
        return -99.0
    if p_noise <= 1e-8:
        return 20.0

    return float(10.0 * np.log10(p_signal / p_noise))


def select_best_roi_bvp(
    bvp_by_roi: dict[str, np.ndarray],
    fs: float = 50.0,
    lowcut: float = 0.75,
    highcut: float = 2.5,
) -> tuple[np.ndarray, str, float]:
    """Compare ROI SNRs and select ``both`` unless a single cheek beats it by >2.0 dB."""
    snrs = {
        region: calculate_snr(sig, fs=fs, lowcut=lowcut, highcut=highcut)
        for region, sig in bvp_by_roi.items()
    }
    snr_both = snrs.get("both", -99.0)
    snr_left = snrs.get("left", -99.0)
    snr_right = snrs.get("right", -99.0)

    if "left" in snrs and "right" in snrs:
        max_single_region = "left" if snr_left > snr_right else "right"
        max_single_snr = max(snr_left, snr_right)
        if max_single_snr > snr_both + 2.0:
            selected_region = max_single_region
        else:
            selected_region = (
                "both" if "both" in snrs else max(snrs, key=lambda k: snrs[k])
            )
    else:
        selected_region = max(snrs, key=lambda k: snrs[k])

    return bvp_by_roi[selected_region], selected_region, float(snrs[selected_region])


def extract_latest_bpm(
    bvp_signal: np.ndarray,
    *,
    fs: float = 50.0,
    ma_window_sec: float = 5.0,
    ma_enabled: bool = True,
    ma_center: bool = False,
) -> float:
    """Detect PPG peaks (NeuroKit2 Elgendi) and return latest smoothed BPM."""
    bvp_clean = _fill_1d_linear_edge(bvp_signal)
    if len(bvp_clean) < int(fs * 2) or not np.isfinite(bvp_clean).all():
        return float("nan")

    try:
        sr = int(round(fs))
        ppg_signal = nk.as_vector(bvp_clean)
        ppg_cleaned = nk.ppg_clean(ppg_signal, sampling_rate=sr, method="elgendi")
        _, info = nk.ppg_peaks(ppg_cleaned, sampling_rate=sr, method="elgendi")
        peaks = info.get("PPG_Peaks", [])
        if len(peaks) < 2:
            return float("nan")
        raw_bpm = np.asarray(
            nk.signal_rate(
                peaks,
                sampling_rate=sr,
                desired_length=len(ppg_cleaned),
            ),
            dtype=np.float64,
        )
    except Exception as exc:
        logger.debug("Peak detection / BPM extraction failed: %s", exc)
        return float("nan")

    if ma_enabled and ma_window_sec > 0.0:
        window_samples = max(1, int(round(ma_window_sec * fs)))
        if not ma_center:
            # Causal moving average: only need the tail value when finite.
            tail = raw_bpm[-window_samples:]
            finite_tail = tail[np.isfinite(tail)]
            if len(finite_tail) > 0:
                return float(np.mean(finite_tail))
        smoothed = (
            pd.Series(raw_bpm)
            .rolling(window=window_samples, min_periods=1, center=ma_center)
            .mean()
            .to_numpy(dtype=np.float64)
        )
        finite = smoothed[np.isfinite(smoothed)]
        return float(finite[-1]) if len(finite) > 0 else float("nan")

    finite = raw_bpm[np.isfinite(raw_bpm)]
    return float(finite[-1]) if len(finite) > 0 else float("nan")


# ── Main Pipeline Orchestrator ───────────────────────────────────────────────


class RealtimeRppgPipeline:
    """Stateless, cached-filter rPPG pipeline operating directly on NumPy arrays."""

    def __init__(self, config: Optional[RppgPipelineConfig] = None) -> None:
        self.config = config or RppgPipelineConfig()
        # Precompute SOS coefficients once per pipeline instance.
        self._sos = butter(
            N=self.config.bvp_filter_order,
            Wn=[self.config.bvp_lowcut_hz, self.config.bvp_highcut_hz],
            btype="bandpass",
            output="sos",
            fs=self.config.target_fs,
        )

    def process(
        self,
        raw_times: np.ndarray,
        rgb_matrix: np.ndarray,
        has_face: np.ndarray,
        pause_intervals: Optional[Sequence[tuple[float, float]]] = None,
    ) -> RppgPipelineOutput:
        """Transform compact RGB ring-buffer arrays into BPM, SNR, and selected ROI."""
        if len(raw_times) == 0:
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=0.0,
                valid_frame_ratio=0.0,
            )

        keep_mask, active_times = build_active_timeline(raw_times, pause_intervals)
        if not np.any(keep_mask):
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=0.0,
                valid_frame_ratio=0.0,
            )

        rgb_active = rgb_matrix[keep_mask]
        face_active = has_face[keep_mask]

        # A frame is valid if face_detected is True and at least one RGB value is finite.
        rgb_present = ~np.isnan(rgb_active).all(axis=1)
        valid_mask = face_active & rgb_present
        active_duration = (
            float(active_times[-1] - active_times[0])
            if len(active_times) > 1
            else 0.0
        )

        # Evaluate face detection ratio over the recent window_sec so recovery
        # after a brief face dropout is not delayed by older frames in buffer_max_sec.
        if self.config.window_sec > 0.0 and active_duration > self.config.window_sec:
            win_start = active_times[-1] - self.config.window_sec
            recent_valid_mask = valid_mask[active_times >= (win_start - 1e-9)]
        else:
            recent_valid_mask = valid_mask
        valid_frame_ratio = (
            float(recent_valid_mask.mean()) if len(recent_valid_mask) > 0 else 0.0
        )

        # Warmup check (< warmup_sec or too few samples)
        if (
            len(active_times) < 4
            or int(valid_mask.sum()) < 4
            or active_duration < self.config.warmup_sec
        ):
            warning = (
                "LOW_FACE_DETECTION_RATE"
                if valid_frame_ratio < (1.0 - self.config.max_nan_ratio)
                else None
            )
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                warning_code=warning,
            )

        # Missing-face / NaN ratio gate (skip computation if > 10% missing in window_sec)
        if valid_frame_ratio < (1.0 - self.config.max_nan_ratio):
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                warning_code="LOW_FACE_DETECTION_RATE",
            )

        # Estimate effective raw input FPS so the 1s spike rolling window matches
        # actual capture cadence (~25fps) before 50Hz resampling.
        dt_vals = np.diff(active_times)
        positive_dt = dt_vals[dt_vals > 1e-6]
        max_clean_fps = max(1, int(round(self.config.target_fs * 2.0)))
        effective_fps = (
            min(max_clean_fps, max(1, int(round(1.0 / float(np.median(positive_dt))))))
            if len(positive_dt) > 0
            else self.config.rgb_clean_fps
        )

        # 1. Clean RGB outliers & spikes
        rgb_clean = clean_rgb_matrix(
            rgb_active,
            valid_mask,
            fps=effective_fps,
            min_val=self.config.rgb_min_val,
            max_val=self.config.rgb_max_val,
            diff_threshold=self.config.rgb_diff_threshold,
            sigma_threshold=self.config.rgb_sigma_threshold,
            interp_limit=self.config.rgb_interp_limit,
        )

        # 2. Resample to 50Hz via PCHIP
        _, rgb_50hz = resample_rgb_matrix(
            active_times, rgb_clean, target_fs=self.config.target_fs
        )
        if len(rgb_50hz) < int(self.config.target_fs * 2):
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
            )

        # 3 & 4. POS + Butterworth bandpass per ROI
        bvp_by_roi: dict[str, np.ndarray] = {}
        for roi_name, col_slice in ROI_SLICES:
            roi_rgb = rgb_50hz[:, col_slice]
            if np.isnan(roi_rgb).all(axis=0).any():
                continue
            bvp_raw = pos_algorithm(
                roi_rgb[:, 0],
                roi_rgb[:, 1],
                roi_rgb[:, 2],
                fs=self.config.target_fs,
                window_sec=self.config.pos_window_sec,
            )
            bvp_by_roi[roi_name] = apply_bvp_bandpass(
                bvp_raw,
                fs=self.config.target_fs,
                lowcut=self.config.bvp_lowcut_hz,
                highcut=self.config.bvp_highcut_hz,
                order=self.config.bvp_filter_order,
                sos=self._sos,
            )

        if not bvp_by_roi:
            return RppgPipelineOutput(
                ready=False,
                active_duration_sec=active_duration,
                valid_frame_ratio=valid_frame_ratio,
                warning_code="LOW_FACE_DETECTION_RATE",
            )

        # 5. Select optimal ROI by SNR
        best_bvp, selected_roi, snr_db = select_best_roi_bvp(
            bvp_by_roi,
            fs=self.config.target_fs,
            lowcut=self.config.bvp_lowcut_hz,
            highcut=self.config.bvp_highcut_hz,
        )

        # 6. Peak detection & smoothed BPM extraction
        bpm_val = extract_latest_bpm(
            best_bvp,
            fs=self.config.target_fs,
            ma_window_sec=self.config.bpm_ma_window_sec,
            ma_enabled=self.config.bpm_ma_enabled,
            ma_center=self.config.bpm_ma_center,
        )

        return RppgPipelineOutput(
            ready=True,
            active_duration_sec=active_duration,
            valid_frame_ratio=valid_frame_ratio,
            warning_code=None,
            bpm=bpm_val,
            snr_db=snr_db,
            selected_roi=selected_roi,
        )
