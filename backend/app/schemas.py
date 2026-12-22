"""Pydantic HTTP and WebSocket message schemas for the rPPG demo (/ws/rppg)."""

from __future__ import annotations

from typing import Literal, Optional, Union

from pydantic import AliasChoices, BaseModel, ConfigDict, Field, model_validator


# ── Shared Data Models ───────────────────────────────────────────────────────


class RGBValue(BaseModel):
    """Single region average RGB triplet."""

    r: float = Field(..., allow_inf_nan=False, ge=0.0, le=255.0)
    g: float = Field(..., allow_inf_nan=False, ge=0.0, le=255.0)
    b: float = Field(..., allow_inf_nan=False, ge=0.0, le=255.0)


class RppgRegionAverages(BaseModel):
    """Cheek ROI average RGB payload sent from the frontend."""

    model_config = ConfigDict(populate_by_name=True)

    left_cheek: RGBValue = Field(
        ...,
        alias="leftCheek",
        validation_alias=AliasChoices("leftCheek", "left_cheek"),
    )
    right_cheek: RGBValue = Field(
        ...,
        alias="rightCheek",
        validation_alias=AliasChoices("rightCheek", "right_cheek"),
    )
    both_cheeks: RGBValue = Field(
        ...,
        alias="bothCheeks",
        validation_alias=AliasChoices("bothCheeks", "both_cheeks"),
    )


# ── Client -> Server Messages ────────────────────────────────────────────────


class RppgFramePayload(BaseModel):
    """Single 25fps RGB frame sent inside a micro-batch (no landmark coordinates)."""

    model_config = ConfigDict(populate_by_name=True)

    time: Optional[float] = Field(default=None, allow_inf_nan=False)
    client_epoch_ms: Optional[float] = Field(
        default=None,
        allow_inf_nan=False,
        validation_alias=AliasChoices("client_epoch_ms", "clientEpochMs"),
    )
    client_perf_ms: Optional[float] = Field(
        default=None,
        allow_inf_nan=False,
        validation_alias=AliasChoices("client_perf_ms", "clientPerfMs"),
    )
    face_detected: Optional[bool] = Field(
        default=None,
        validation_alias=AliasChoices("face_detected", "faceDetected"),
    )
    rppg: Optional[RppgRegionAverages] = None

    @model_validator(mode="after")
    def _ensure_timestamp_present(self) -> "RppgFramePayload":
        if (
            self.time is None
            and self.client_perf_ms is None
            and self.client_epoch_ms is None
        ):
            raise ValueError(
                "Each frame must include at least one timestamp: "
                "'time', 'client_perf_ms', or 'client_epoch_ms'."
            )
        return self


MAX_FRAMES_PER_BATCH = 1000


class FramesMessage(BaseModel):
    """Micro-batch of frames (typically 5 frames / 0.2s @ 25fps)."""

    type: Literal["frames"]
    frames: list[RppgFramePayload] = Field(
        ..., min_length=1, max_length=MAX_FRAMES_PER_BATCH
    )


class PauseMessage(BaseModel):
    """Pause measurement when the client turns the camera off."""

    type: Literal["pause"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)


class ResumeMessage(BaseModel):
    """Resume measurement within 5 minutes of pausing."""

    type: Literal["resume"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)


class PingMessage(BaseModel):
    """Heartbeat ping from client."""

    type: Literal["ping"]
    timestamp_ms: Optional[float] = Field(default=None, allow_inf_nan=False)


ClientMessage = Union[
    FramesMessage,
    PauseMessage,
    ResumeMessage,
    PingMessage,
]


# ── Server -> Client Messages ────────────────────────────────────────────────


class HealthResponse(BaseModel):
    """GET /health response."""

    status: str = "ok"
    warmup_sec: float = 10.0
    window_sec: float = 10.0
    buffer_max_sec: float = 20.0
    stride_sec: float = 1.0
    pause_timeout_sec: float = 300.0


class ReadyMessage(BaseModel):
    """Sent immediately upon /ws/rppg connection."""

    type: Literal["ready"] = "ready"
    session_id: str
    window_sec: float = 10.0
    warmup_sec: float = 10.0
    stride_sec: float = 1.0
    pause_timeout_sec: float = 300.0


class StatusMessage(BaseModel):
    """Lifecycle status acknowledgement (paused, resumed)."""

    type: Literal["status"] = "status"
    status: str
    total_paused_ms: float = 0.0


class WarmupMessage(BaseModel):
    """Returned while active elapsed duration is below warmup_sec (10.0s)."""

    type: Literal["warmup"] = "warmup"
    elapsed_sec: float
    required_sec: float = 10.0


class RppgResultDetails(BaseModel):
    """Diagnostic details accompanying an rPPG BPM estimate."""

    raw_bpm: Optional[float] = None
    snr_db: Optional[float] = None
    selected_roi: Optional[str] = None
    valid_frame_ratio: float = 0.0


class RppgResultMessage(BaseModel):
    """Periodic (1Hz) rPPG result returned after the 10s warmup."""

    type: Literal["rppg_result"] = "rppg_result"
    time: float
    bpm: Optional[float] = None
    details: RppgResultDetails
    process_ms: float


class WarningMessage(BaseModel):
    """Non-fatal quality warning (e.g. LOW_FACE_DETECTION_RATE)."""

    type: Literal["warning"] = "warning"
    code: str
    message: str


class ErrorMessage(BaseModel):
    """Protocol, validation, timeout, or processing error."""

    type: Literal["error"] = "error"
    code: str
    message: str


class PongMessage(BaseModel):
    """Heartbeat pong reply."""

    type: Literal["pong"] = "pong"
    timestamp_ms: Optional[float] = None


ServerMessage = Union[
    ReadyMessage,
    StatusMessage,
    WarmupMessage,
    RppgResultMessage,
    WarningMessage,
    ErrorMessage,
    PongMessage,
]
