# rPPG リアルタイム心拍数デモシステム バックエンド要件定義書 (`docs/demo/backend.md`)

## 1. 概要・役割

本ドキュメントは、`rppg_demo/backend`（FastAPI / Python）における API 設計、セッション・リングバッファ管理、および自己完結・効率化されたリアルタイム rPPG 信号処理パイプラインの要件を定義する。
基本設計は [`inference_system/backend`](../../inference_system/backend) を踏襲しつつ、**将来的な別リポジトリ切り出しに備え、`preprocess/` 等への外部参照を一切持たない完全自己完結構成**とする。また、ローカル単一ユーザー向けのため実行基盤をシンプルにしつつ、信号処理パイプラインの効率化を行う。

---

## 2. 技術スタック・ディレクトリ構成

### 2.1 採用技術・依存ライブラリ
`inference_system/backend/requirements.txt` から ML・認証関連（`scikit-learn`, `xgboost`, `joblib`, `onnxruntime`, `PyWavelets`, `firebase-admin`）を除外し、通信と rPPG 信号処理に必要な最小限のライブラリで構成する。

- **Web / WS サーバー**: `fastapi`, `uvicorn[standard]`, `websockets`, `pydantic`, `PyYAML`
- **信号処理・rPPG**: `numpy`, `pandas`, `scipy`, `neurokit2`

### 2.2 ディレクトリ構成（`rppg_demo/backend/`）
```text
rppg_demo/backend/
├── config.yaml                 # rPPGウィンドウ長・バッファ長・バンドパス周波数・CORS等の設定
├── requirements.txt            # FastAPI + rPPG信号処理のみの軽量依存定義
├── tests/
│   ├── test_rppg_pipeline.py   # 合成RGB正弦波による10s BPM/SNR精度テスト・効率化検証
│   └── test_ws_rppg.py         # /ws/rppg・rppg_result・pause/resume・タイムアウト結合テスト
└── app/
    ├── __init__.py
    ├── main.py                 # FastAPI エントリポイント (/health, /ws/rppg)
    ├── schemas.py              # Pydantic 送受信メッセージスキーマ (RppgResultMessage 等)
    ├── session.py              # 接続単位リングバッファ・pause/resume・アクティブ時間管理
    └── rppg_pipeline.py        # preprocess/ の数理ロジックを移植・効率化した自己完結 rPPG 処理
```

### 2.3 除外する機能・モジュール（`inference_system/backend` からの削ぎ落とし対象）
- `predictor.py` および `learning/models/` 関連（`ModelBundle` / `TS2Vec` / `PLS` / `RF` / `XGB` / `LogReg` / Welford 標準化 / 2段階 EMA）
- `ProcessPoolExecutor`（ローカル単一ユーザー向けのため廃止し、`asyncio.to_thread` のみに統一）
- `firebase-admin` による IDトークン検証（`auth`, `?token=`）
- `CalibrationMessage`・`compute_calibration_baseline`
- Landmark 枝・HRV（45秒窓）算出・`calibrate_rppg_dataframe`

---

## 3. FastAPI サーバーの責務 (`app/main.py`)

### 3.1 エンドポイント要件
1. **`GET /health`**:
   - フロントエンドの疎通確認用に、設定値と稼働状態を即座に返却する。
   - レスポンス: `{ "status": "ok", "warmup_sec": 10.0, "window_sec": 10.0, "buffer_max_sec": 20.0, "stride_sec": 1.0 }`
2. **`WebSocket /ws/rppg`**:
   - デフォルトポート **`8080`** 上で公開する（ローカル開発用 Origin チェック：`http://localhost:3000`, `http://127.0.0.1:3000`）。
   - 認証なしで即座に `websocket.accept()` し、`ready` メッセージを返却する。
   - WebSocket ハンドラ関数スコープごとに独立したセッションインスタンスを生成し、切断時（`finally`）にリングバッファを即時解放する。

### 3.2 非同期処理と効率化方針
- **実行モデル**: ローカル単一ユーザー向けのため `ProcessPoolExecutor` は使用せず、**`asyncio.to_thread` のみ** でバックグラウンドタスクを実行する。これによりマルチプロセス起動コスト・IPC シリアライズ負荷・Uvicorn `--reload` との競合を排除する。
- **計算タスク制御**: `inference_system` と同様に、受信ループをブロックしない単一のバックグラウンド `asyncio.Task` で 1秒ごとの rPPG 計算を実行し、実行中に到着した新規フレームは取りこぼさずリングバッファへ蓄積する。

---

## 4. セッション・リングバッファ管理 (`app/session.py`)

`inference_system/backend/app/session.py` の `InferenceSession` 設計を踏襲しつつ、rPPG 専用かつ低オーバーヘッドな実装へ整理する。

### 4.1 設定パラメータ (`config.yaml` / `SessionConfig`)
- **バッファ保持長のチューニング方針**: 初期推奨値は **`20.0s`**（10秒対象窓＋10秒マージン）とするが、Phase 4 の実機計測時に心拍数追従性（直近変化への反応速度）とバンドパスフィルタ／5秒移動平均の安定性を比較検証し、**`15.0s〜20.0s` の範囲で最終値を確定する**。

| パラメータ | 値（暫定含む） | 説明 |
| :--- | :--- | :--- |
| `warmup_sec` | `10.0` | 初回 BPM 出力までの必須アクティブ経過時間（秒） |
| `window_sec` | `10.0` | rPPG 評価対象の基本ウィンドウ長（秒） |
| `buffer_max_sec` | `20.0`（`15.0〜20.0` で確定） | リングバッファ最大保持時間（実機比較により最終調整） |
| `stride_sec` | `1.0` | rPPG 更新周期（秒） |
| `target_fs` | `50.0` | リサンプリング周波数（Hz） |
| `max_nan_ratio` | `0.1` | 許容する最大欠損率（10%超で `LOW_FACE_DETECTION_RATE` 警告） |
| `pause_timeout_sec` | `300.0` | `pause` 状態のまま無再開時に自動切断する上限時間（秒） |
| `pause_check_interval_sec` | `5.0` | `pause` タイムアウト監視ポーリング間隔（秒） |

### 4.2 タイムスタンプ正規化・マイクロバッチ格納・コード効率化
- 受信フレームは `time` → `client_perf_ms` → `client_epoch_ms` の優先順位で秒単位のタイムラインへ正規化する。
- `inference_system` の汎用 `flatten_frame()`（ランドマーク・ブレンドシェイプ展開用辞書構築）は使用せず、**`rppg`（`leftCheek`, `rightCheek`, `bothCheeks` の RGB 計9数値）と `face_detected` フラグのみを直接軽量レコード（または配列）へ格納**し、フレーム格納時のメモリ消費と CPU 負荷を削減する。
- **顔検出判定**: `face_detected is True`（または `rppg is not None`）をもって有効フレームと判定する。

### 4.3 一時停止 (`pause`) / 再開 (`resume`) とアクティブ時間軸
- **`pause` 受信時**: `is_paused = True` に遷移し、リングバッファを破棄せず保持して `StatusMessage(status="paused", total_paused_ms=...)` を返却する。
- **`pause` 中のタイムアウト監視**: `300s` 超過時は `ErrorMessage(code="PAUSE_TIMEOUT")` を送信し Close Code `4008` で切断する。
- **`resume` 受信時**: タイムアウト未超過なら `pause_intervals` へ区間を追記して `StatusMessage(status="resumed", ...)` を返却する。
- **アクティブ経過時間軸**: `pause_intervals` 内を除外した連続時間軸 `active_times` を再構成し、一時停止前後で補間・POS 処理が破綻しないよう維持する。

---

## 5. 自己完結・効率化 rPPG パイプライン (`app/rppg_pipeline.py`)

`preprocess/` 内の該当数理ロジックを **`rppg_demo/backend/app/rppg_pipeline.py` へ自己完結モジュールとして移植・統合** する。外部の `preprocess/` ディレクトリは参照しない。また、`inference_system/backend/app/preprocessor.py` のようなステップ毎の `DataFrame.copy()` や汎用列走査を廃し、**NumPy 配列（または最小限の構造化配列）中心の一貫パイプライン** に効率化しつつ、数理的等価性を維持する。

### 5.1 処理ステップ詳細

1. **アクティブフレーム抽出・欠損チェック**:
   - 一時停止区間を除外し、アクティブ経過時間 `active_duration_sec` を算出する。
   - `active_duration_sec < warmup_sec`（`10.0s` 未満）または有効点数 `< 4` の場合は計算を行わず `WarmupMessage(elapsed_sec, required_sec=10.0)` を返却する。
   - 有効フレーム率 `valid_frame_ratio` が `1.0 - max_nan_ratio`（`0.9`）未満の場合はスキップし、`WarningMessage(code="LOW_FACE_DETECTION_RATE")` を返却する。

2. **RGB 外れ値・スパイク除去（`clean_rppg_outliers` 相当の統合実装）**:
   - 3ROI × 3ch（計9系列）の NumPy 配列に対し、物理的閾値外（`<= 5.0` 黒つぶれ / `>= 250.0` 白飛び）、1次差分スパイク（1秒移動平均 `+ 3σ` かつ差分 `> 15.0`）、および顔未検出行を `NaN` 化し、短時間欠損（最大5フレーム）のみ線形補間する。

3. **50Hz 等間隔リサンプリング（PCHIP 補間）**:
   - `scipy.interpolate.PchipInterpolator` を用い、不均一な ~25Hz タイムスタンプを `50.0 Hz` 等間隔グリッド（10s で 500 点、20s で 1,000 点）へ一括補間する。

4. **POS アルゴリズムによる BVP 抽出（Wang et al., 2016）**:
   - `numpy.lib.stride_tricks.sliding_window_view` によるベクトル化実装（`window_sec = 1.6s`, `l = 80` サンプル @ 50Hz）を用い、3領域（`both`, `left`, `right`）の `bvp_raw` を算出する。

5. **バンドパスフィルタ**:
   - `scipy.signal.butter(2, [0.75, 2.5], btype="bandpass", fs=50.0)` ＋ `sosfiltfilt`（または `filtfilt`）により、`0.75〜2.5 Hz`（45〜150 BPM 相当）の2次バターワース・バンドパスフィルタを適用し、`bvp_clean` を得る。

6. **ROI 選択・SNR 算出・心拍数抽出**:
   - **SNR 評価・ROI 選択**: 3領域のパワースペクトル SNR（dB）を算出し、片側頬が `both` を `2.0 dB` 以上上回る場合のみ片側を採用、それ以外は `both` を優先選択する。
   - **ピーク検出 & 5秒移動平均 BPM**: NeuroKit2 の `ppg_clean(..., method="elgendi")`・`ppg_peaks(..., method="elgendi")`・`signal_rate(...)` により瞬時 BPM 系列を算出し、5秒因果移動平均（`ma_window_sec = 5.0`, `center = False`）の末尾有限値を `raw_bpm` とする。

7. **生理的範囲ガード・`rppg_result` 整形**:
   - `45.0 <= raw_bpm <= 150.0` の範囲内であれば表示用 `bpm` に丸めた値を設定し、範囲外または非有限値の場合は `bpm = None` を返す（`details.raw_bpm` には算出値を保持）。
   - `RppgResultMessage`（`type: "rppg_result"`）として返却する。

---

## 6. 設定ファイル・ローカル起動要件

### 6.1 設定ファイル (`rppg_demo/backend/config.yaml`)
```yaml
rppg:
  warmup_sec: 10.0
  window_sec: 10.0
  buffer_max_sec: 20.0  # 実機比較検証後に 15.0〜20.0 の間で最終確定
  stride_sec: 1.0
  target_fs: 50.0
  max_nan_ratio: 0.1
  pause_timeout_sec: 300.0
  pause_check_interval_sec: 5.0
  pos_window_sec: 1.6
  bvp_lowcut_hz: 0.75
  bvp_highcut_hz: 2.5
  bvp_filter_order: 2
  bpm_ma_window_sec: 5.0
  bpm_ma_enabled: true
  bpm_ma_center: false

cors:
  allowed_origins:
    - "http://localhost:3000"
    - "http://127.0.0.1:3000"
```

### 6.2 ローカル起動コマンド
- **Python 実行環境方針**: 別リポジトリへ切り出してそのまま環境構築できるよう、`rppg_demo/backend/requirements.txt` を自己完結で配置する。本ワークスペース内でのローカル開発・テスト時は、新規 `.venv` は作らずリポジトリルートの既存 `.venv` を使用する。

```bash
# 本ワークスペース内での起動例（既存 .venv を利用）
cd rppg_demo/backend
../../.venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload

# 別リポジトリとして新規環境で構築・起動する場合
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload
```
- `GET http://localhost:8080/health` が `200 OK` を返すことを確認後、`rppg_demo/frontend`（`http://localhost:3000`）から `ws://localhost:8080/ws/rppg` へ接続して動作検証を行う。
