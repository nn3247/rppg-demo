"""FastAPI + WebSocket entrypoint for the standalone rPPG demo (/health, /ws/rppg)."""

from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
from typing import Any, Optional

import yaml
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import ValidationError

from .schemas import (
    ErrorMessage,
    FramesMessage,
    HealthResponse,
    PauseMessage,
    PingMessage,
    PongMessage,
    ReadyMessage,
    ResumeMessage,
)
from .session import RppgSession, SessionConfig

logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parent.parent
DEFAULT_CONFIG_PATH = BACKEND_DIR / "config.yaml"


def load_backend_config(config_path: Optional[Path] = None) -> dict[str, Any]:
    """Load YAML configuration for the standalone rPPG demo backend."""
    path = config_path or Path(
        os.environ.get("RPPG_DEMO_CONFIG_PATH", str(DEFAULT_CONFIG_PATH))
    )
    with open(path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f) or {}

    if "ALLOWED_ORIGINS" in os.environ:
        origins = [
            o.strip()
            for o in os.environ["ALLOWED_ORIGINS"].split(",")
            if o.strip()
        ]
        cfg.setdefault("cors", {})["allowed_origins"] = origins

    return cfg


def _build_session_config(cfg: dict[str, Any]) -> SessionConfig:
    rppg_cfg = cfg.get("rppg", {})
    return SessionConfig(
        warmup_sec=float(rppg_cfg.get("warmup_sec", 10.0)),
        window_sec=float(rppg_cfg.get("window_sec", 10.0)),
        buffer_max_sec=float(rppg_cfg.get("buffer_max_sec", 20.0)),
        stride_sec=float(rppg_cfg.get("stride_sec", 1.0)),
        target_fs=float(rppg_cfg.get("target_fs", 50.0)),
        max_nan_ratio=float(rppg_cfg.get("max_nan_ratio", 0.1)),
        pause_timeout_sec=float(rppg_cfg.get("pause_timeout_sec", 300.0)),
        pause_check_interval_sec=float(
            rppg_cfg.get("pause_check_interval_sec", 5.0)
        ),
        pos_window_sec=float(rppg_cfg.get("pos_window_sec", 1.6)),
        bvp_lowcut_hz=float(rppg_cfg.get("bvp_lowcut_hz", 0.75)),
        bvp_highcut_hz=float(rppg_cfg.get("bvp_highcut_hz", 2.5)),
        bvp_filter_order=int(rppg_cfg.get("bvp_filter_order", 2)),
        bpm_ma_window_sec=float(rppg_cfg.get("bpm_ma_window_sec", 5.0)),
        bpm_ma_enabled=bool(rppg_cfg.get("bpm_ma_enabled", True)),
        bpm_ma_center=bool(rppg_cfg.get("bpm_ma_center", False)),
    )


def create_app(
    config_path: Optional[Path] = None,
    session_config_override: Optional[SessionConfig] = None,
) -> FastAPI:
    """Construct the standalone FastAPI application for rPPG demo."""
    cfg = load_backend_config(config_path)
    scfg = session_config_override or _build_session_config(cfg)

    application = FastAPI(
        title="rPPG Heart Rate Demo API",
        version="0.1.0",
    )
    application.state.config = cfg
    application.state.session_config = scfg

    raw_origins = cfg.get("cors", {}).get("allowed_origins") or [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
    ]
    allowed_origins = [
        o.strip().rstrip("/") if o.strip() != "*" else "*"
        for o in raw_origins
        if isinstance(o, str) and o.strip()
    ]
    allow_credentials = "*" not in allowed_origins
    application.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=allow_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @application.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        active_cfg: SessionConfig = getattr(
            application.state, "session_config", scfg
        )
        return HealthResponse(
            status="ok",
            warmup_sec=active_cfg.warmup_sec,
            window_sec=active_cfg.window_sec,
            buffer_max_sec=active_cfg.buffer_max_sec,
            stride_sec=active_cfg.stride_sec,
            pause_timeout_sec=active_cfg.pause_timeout_sec,
        )

    @application.websocket("/ws/rppg")
    async def ws_rppg(websocket: WebSocket) -> None:
        raw_origin = websocket.headers.get("origin")
        origin = raw_origin.strip().rstrip("/") if raw_origin else None
        if (
            origin
            and allowed_origins
            and "*" not in allowed_origins
            and origin not in allowed_origins
        ):
            await websocket.close(code=4003, reason="Origin not allowed")
            return

        await websocket.accept()

        active_cfg: SessionConfig = getattr(
            application.state, "session_config", scfg
        )
        pause_poll_sec = max(
            0.05, min(active_cfg.pause_check_interval_sec, active_cfg.pause_timeout_sec)
        )
        session: Optional[RppgSession] = RppgSession(config=active_cfg)

        send_lock = asyncio.Lock()
        step_task: Optional[asyncio.Task[None]] = None
        step_epoch = 0

        async def _send_json_safe(data: dict[str, Any]) -> None:
            async with send_lock:
                await websocket.send_json(data)

        async def _run_rppg_step(
            target_session: RppgSession,
            snapshot: dict[str, Any],
            expected_epoch: int,
        ) -> None:
            try:
                out_msg = await asyncio.to_thread(
                    target_session.step_from_snapshot, snapshot
                )
                if expected_epoch == step_epoch and not target_session.is_paused:
                    await _send_json_safe(out_msg.model_dump())
            except asyncio.CancelledError:
                return
            except (WebSocketDisconnect, RuntimeError):
                return
            except Exception as exc:
                logger.exception("Unhandled error during rPPG step: %s", exc)
                if expected_epoch != step_epoch or target_session.is_paused:
                    return
                try:
                    await _send_json_safe(
                        ErrorMessage(
                            code="RPPG_ERROR",
                            message=f"rPPG processing step failed: {exc}",
                        ).model_dump()
                    )
                except Exception:
                    pass

        try:
            await _send_json_safe(
                ReadyMessage(
                    session_id=session.session_id,
                    window_sec=active_cfg.window_sec,
                    warmup_sec=active_cfg.warmup_sec,
                    stride_sec=active_cfg.stride_sec,
                    pause_timeout_sec=active_cfg.pause_timeout_sec,
                ).model_dump()
            )

            while True:
                try:
                    raw_text = await asyncio.wait_for(
                        websocket.receive_text(),
                        timeout=pause_poll_sec,
                    )
                except asyncio.TimeoutError:
                    if session.is_pause_timed_out():
                        await _send_json_safe(
                            ErrorMessage(
                                code="PAUSE_TIMEOUT",
                                message=(
                                    "Paused session exceeded maximum timeout "
                                    f"({active_cfg.pause_timeout_sec:g}s)."
                                ),
                            ).model_dump()
                        )
                        await websocket.close(code=4008, reason="Pause timeout")
                        break
                    continue

                try:
                    payload = json.loads(raw_text)
                except json.JSONDecodeError as exc:
                    await _send_json_safe(
                        ErrorMessage(
                            code="INVALID_JSON",
                            message=f"Malformed JSON payload: {exc}",
                        ).model_dump()
                    )
                    continue

                msg_type = payload.get("type") if isinstance(payload, dict) else None
                try:
                    if msg_type == "frames":
                        msg = FramesMessage.model_validate(payload)
                        session.add_frames(msg.frames)
                        if session.should_run_step() and (
                            step_task is None or step_task.done()
                        ):
                            snapshot = session.snapshot_for_step()
                            step_task = asyncio.create_task(
                                _run_rppg_step(session, snapshot, step_epoch)
                            )
                    elif msg_type == "pause":
                        msg = PauseMessage.model_validate(payload)
                        step_epoch += 1
                        if step_task is not None and not step_task.done():
                            step_task.cancel()
                        step_task = None
                        status_msg = session.pause(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
                    elif msg_type == "resume":
                        msg = ResumeMessage.model_validate(payload)
                        if session.is_pause_timed_out():
                            await _send_json_safe(
                                ErrorMessage(
                                    code="PAUSE_TIMEOUT",
                                    message=(
                                        "Paused session exceeded maximum timeout "
                                        f"({active_cfg.pause_timeout_sec:g}s)."
                                    ),
                                ).model_dump()
                            )
                            await websocket.close(code=4008, reason="Pause timeout")
                            break
                        status_msg = session.resume(timestamp_ms=msg.timestamp_ms)
                        await _send_json_safe(status_msg.model_dump())
                    elif msg_type == "ping":
                        msg = PingMessage.model_validate(payload)
                        await _send_json_safe(
                            PongMessage(timestamp_ms=msg.timestamp_ms).model_dump()
                        )
                    else:
                        await _send_json_safe(
                            ErrorMessage(
                                code="UNKNOWN_MESSAGE_TYPE",
                                message=f"Unsupported message type: {msg_type}",
                            ).model_dump()
                        )
                except ValidationError as exc:
                    await _send_json_safe(
                        ErrorMessage(
                            code="VALIDATION_ERROR",
                            message=str(exc),
                        ).model_dump()
                    )
        except WebSocketDisconnect:
            pass
        finally:
            if step_task is not None and not step_task.done():
                step_task.cancel()
                try:
                    await step_task
                except (asyncio.CancelledError, Exception):
                    pass
            if session is not None:
                session.frames.clear()
                session = None

    return application


app = create_app()
