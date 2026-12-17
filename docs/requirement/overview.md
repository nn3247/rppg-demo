# rPPG リアルタイム心拍数デモシステム 全体要件定義書 (`docs/demo/overview.md`)

## 1. プロジェクト概要・目的

### 1.1 目的
本システムは、PCの Web カメラ映像から **MediaPipe FaceLandmarker** を用いて頬領域（ROI）の RGB 平均値を **25fps** で抽出し、FastAPI バックエンドへ WebSocket 経由で送信することで、**10秒間のウォームアップ後に 1秒ごとにリアルタイム心拍数（BPM）および rPPG 信号品質（SNR dB）を算出・表示するデモシステム**を構築することを目的とする。

### 1.2 設計ベースおよび構成方針（独立・自己完結構成）
技術スタック（FE: Next.js / React / TypeScript / Tailwind CSS、BE: FastAPI / Python）および通信・セッション管理の基本構造は [`inference_system`](../../inference_system/requirement.md) をベースとする。
本デモはリポジトリ直下に **`rppg_demo/`（`rppg_demo/frontend`, `rppg_demo/backend`）** として新規作成し、**将来的に別リポジトリへそのまま切り出して設置可能な完全自己完結構成**とする（`inference_system/` や `preprocess/` への外部相対パス参照・`sys.path` 依存を持たない）。

| 項目 | `inference_system`（本番推論システム） | 本デモ（`rppg_demo/`） |
| :--- | :--- | :--- |
| **リポジトリ独立性** | `preprocess/`・`learning/` へ依存 | **`rppg_demo/` 単体で完全自己完結**（将来別リポジトリへ独立配置可能） |
| **対象環境・ポート** | Vercel（FE）＋ Cloud Run（BE） | **ローカル開発環境（`localhost`）専用**（デフォルト FE: `3000`, BE: `8080`） |
| **初期認証・規約** | QR/パスワード認証、利用規約/プライバシー同意、Firebase 匿名認証・IDトークン検証 | **すべて不要**（アクセス直後にダッシュボードを表示） |
| **MediaPipe の用途** | 20点ランドマーク（EAR/HeadPose/Gaze）＋重心＋頬12点 RGB 抽出 | **頬12点 ROI の RGB 平均値抽出および顔検出有無の判定のみ**（ランドマーク座標の抽出・送信は不要） |
| **キャリブレーション** | 計測開始直後に 5秒間の正面注視キャリブレーションを実施 | **不要**（開始操作後ただちに 10秒ウォームアップへ移行） |
| **ウォームアップ・更新周期** | 15秒（Visual暫定）／45秒（Full統合）、1秒ごと更新 | **10秒ウォームアップ後、1秒ごと（`stride_sec = 1.0`）に数値更新** |
| **リングバッファ保持長** | `65.0s`（45s HRV窓＋過渡応答マージン） | **推奨 `20.0s`（実機での心拍数追従性とフィルタ/5s移動平均の安定性を比較し `15.0s〜20.0s` で最終確定）** |
| **BE 並列処理方式** | `ProcessPoolExecutor` ＋ `asyncio.to_thread` | **ローカル単一ユーザー向けのため `asyncio.to_thread` のみ**（rPPG 処理コードの効率化・軽量化を実施） |
| **WS エンドポイント・型** | `/ws/infer`、`type: "prediction"` | **`/ws/rppg`、`type: "rppg_result"`** |
| **推論・判定機能** | Visual特徴量、ML推論、集中度判定、Decision Maker、アシスト機能 | **すべて不要**（rPPG 処理による BPM・SNR 算出のみ） |
| **一時停止・再開** | カメラ OFF 時に `pause` / `resume`（5分間セッション保持） | **維持**（カメラ OFF で最大 300秒維持、再開時に履歴継続） |
| **FE 表示内容** | カメラ映像＋4グラフ＋CSV出力 | **カメラ映像＋統合心拍数カード（BPM数値表示・心拍数グラフ・小さめSNR表示）**（CSV出力は不要） |

---

## 2. スコープ・使用技術スタック

### 2.1 スコープ
- **対象範囲**:
  1. **フロントエンド（`rppg_demo/frontend`）**: Web カメラ取得、MediaPipe FaceLandmarker による頬12点 ROI 平均 RGB 抽出（25fps）、5フレーム（0.2s）マイクロバッチ WebSocket 送信、`pause`/`resume` 制御、心拍数（BPM）数値・小さめ SNR 表示・心拍数時系列グラフのリアルタイム表示。
  2. **バックエンド（`rppg_demo/backend`）**: WebSocket セッション管理、リングバッファ保持（`15.0s〜20.0s`）、一時停止区間を除外したアクティブ経過時間軸管理、`asyncio.to_thread` による効率化された自己完結 rPPG パイプライン（50Hz PCHIP リサンプリング、POS 法、バンドパスフィルタ、SNR ベース ROI 選択、ピーク検出、5秒移動平均 BPM）、結果返却。
- **対象外**:
  - ランドマーク座標（EAR / HeadPose / Gaze / 重心）の送信・算出
  - 5秒キャリブレーション、機械学習モデル推論、集中度スコア算出、Decision Maker、アシスト機能、HRV（45秒窓）算出
  - QR/パスワード認証、利用規約/プライバシー同意画面、Firebase Auth、CSV エクスポート、クラウドデプロイ

### 2.2 技術スタック
| 領域 | 採用技術 | 参照元（`inference_system`） |
| :--- | :--- | :--- |
| **フロントエンド** | Next.js / React / TypeScript / Tailwind CSS | `inference_system/frontend` から必要部を移植 |
| **顔 ROI 検出** | `@mediapipe/tasks-vision`（`FaceLandmarker`） | `useFaceLandmarker.ts` / `lib/rppg.ts` |
| **バックエンド API** | FastAPI / Uvicorn / Pydantic | `inference_system/backend/app/main.py` 等をベースに再構成 |
| **rPPG 信号処理** | Python / NumPy / Pandas / SciPy / NeuroKit2 | `preprocess/` の数理ロジックを自己完結モジュールへ移植・効率化 |
| **通信プロトコル** | HTTP（`/health`）＋ WebSocket（`/ws/rppg`） | `inference_system/backend/app/schemas.py` を専用化 |

> [!NOTE]
> 各役割の詳細要件は、フロントエンド担当向け [`frontend.md`](./frontend.md) およびバックエンド担当向け [`backend.md`](./backend.md) を参照してください。

---

## 3. システム全体アーキテクチャ

### 3.1 コンポーネント構成図

```mermaid
flowchart LR
    subgraph Client ["フロントエンド (rppg_demo/frontend / localhost:3000)"]
        CAM["Webカメラ (25fps)"] --> MP["MediaPipe FaceLandmarker<br/>(頬12点ROI位置特定のみ)"]
        MP -->|"leftCheek / rightCheek / bothCheeks<br/>領域平均RGB (座標は破棄)"| BATCH["5フレーム (0.2s) マイクロバッチ送信<br/>+ pause / resume 制御"]
        BATCH <-->|"WS (ws://localhost:8080/ws/rppg)"| WS_EP
        UI["表示UI<br/>(統合カード: BPM数値 / グラフ / 小SNR)"] <--- BATCH
    end

    subgraph Server ["バックエンド (rppg_demo/backend / localhost:8080)"]
        WS_EP["WebSocket Endpoint (/ws/rppg)"] --> SESS["接続スコープ別 リングバッファ<br/>(15.0〜20.0s 保持 / 10.0s ウォームアップ)"]
        SESS -->|"asyncio.to_thread"| RPPG["自己完結・効率化 rPPG パイプライン<br/>(RGB外れ値除去 → 50Hz PCHIP → POS<br/>→ Bandpass 0.75-2.5Hz → SNR ROI選択<br/>→ Elgendiピーク検出 & 5s移動平均)"]
        RPPG -->|"rppg_result (bpm, raw_bpm, snr_db)"| WS_EP
    end
```

### 3.2 処理シーケンス

```mermaid
sequenceDiagram
    autonumber
    actor User as ユーザー
    participant FE as フロントエンド (localhost:3000)
    participant BE as バックエンド (localhost:8080)

    User->>FE: アプリへアクセス (http://localhost:3000)
    FE->>BE: GET /health (サイレント疎通確認)
    BE-->>FE: 200 OK (status: "ok", warmup_sec: 10.0)

    User->>FE: 「カメラ起動・測定開始」押下
    FE->>FE: Webカメラ起動 & MediaPipe 準備確認
    FE->>BE: WebSocket 接続 (ws://localhost:8080/ws/rppg)
    BE-->>FE: ready (session_id, warmup_sec: 10.0, window_sec: 10.0, stride_sec: 1.0)

    loop リアルタイム RGB 計測 & rPPG 処理 (25fps取得 / 0.2s毎5フレーム送信 / 1s毎更新)
        FE->>FE: Canvas描画 → MediaPipe で頬12点周辺 20x20px 平均RGB抽出
        alt 顔未検出フレーム
            FE->>BE: frames (rppg: null, face_detected: false)
        else 顔検出フレーム
            FE->>BE: frames (rppg: {leftCheek, rightCheek, bothCheeks}, face_detected: true)
        end
        BE->>BE: タイムスタンプ昇順ソート & リングバッファ格納 (15.0〜20.0s)

        alt アクティブ経過時間 < 10.0秒
            BE-->>FE: warmup (elapsed_sec, required_sec: 10.0)
            FE-->>User: ウォームアップ進捗バー表示 (xx.x / 10.0s)
        else アクティブ経過時間 >= 10.0秒 (1.0sごと)
            BE->>BE: asyncio.to_thread で直近バッファに対し rPPG 処理実行
            alt 顔欠損率 > 10% (valid_frame_ratio < 0.9)
                BE-->>FE: warning (LOW_FACE_DETECTION_RATE)
            else 正常算出
                BE-->>FE: rppg_result (bpm, raw_bpm, snr_db, selected_roi, valid_frame_ratio, process_ms)
                FE-->>User: BPM数値・小さめSNR表示 & 心拍数グラフ更新
            end
        end
    end

    opt 一時停止 / 再開
        User->>FE: 「停止」押下
        FE->>FE: カメラ停止 (MediaStreamTrack.stop)
        FE->>BE: pause
        BE-->>FE: status (paused) ※バッファ最大5分保持
        User->>FE: 5分以内に「再開」押下
        FE->>FE: カメラ再起動
        FE->>BE: resume
        BE-->>FE: status (resumed)
    end
```

---

## 4. 通信プロトコル・データ仕様（WebSocket / HTTP API）

### 4.1 エンドポイント一覧（ローカル開発）
- **HTTP ヘルスチェック**: `GET http://localhost:8080/health`
  - レスポンス例:
    ```json
    {
      "status": "ok",
      "warmup_sec": 10.0,
      "window_sec": 10.0,
      "buffer_max_sec": 20.0,
      "stride_sec": 1.0
    }
    ```
- **WebSocket エンドポイント**: `ws://localhost:8080/ws/rppg`
  - 認証不要（クエリパラメータ `?token=` や `auth` メッセージは不要）。
  - データ形式: UTF-8 JSON テキストフレーム。

### 4.2 クライアント → サーバー メッセージ

1. **フレームデータ送信 (`frames` マイクロバッチ)**
   - 25fps で抽出したフレームを **5フレーム（0.2秒ごと）** にまとめて送信する。
   - `landmarks` および `landmark_centroid` は送信しない。
   - 顔未検出フレームでは `rppg: null` および `face_detected: false` を送信する。
   ```json
   {
     "type": "frames",
     "frames": [
       {
         "time": 1.24,
         "client_epoch_ms": 1765937961240,
         "client_perf_ms": 1240.0,
         "face_detected": true,
         "rppg": {
           "leftCheek":  { "r": 180, "g": 140, "b": 120 },
           "rightCheek": { "r": 182, "g": 141, "b": 121 },
           "bothCheeks": { "r": 181, "g": 140, "b": 120 }
         }
       }
     ]
   }
   ```

2. **一時停止・再開 (`pause` / `resume`)**
   ```json
   { "type": "pause",  "timestamp_ms": 1765937975000 }
   { "type": "resume", "timestamp_ms": 1765937990000 }
   ```

3. **ハートビート (`ping`)**
   ```json
   { "type": "ping", "timestamp_ms": 1765937980000 }
   ```

### 4.3 サーバー → クライアント メッセージ

1. **接続準備完了 (`ready`)**
   ```json
   {
     "type": "ready",
     "session_id": "sess_a1b2c3d4e5f6",
     "window_sec": 10.0,
     "warmup_sec": 10.0,
     "stride_sec": 1.0
   }
   ```

2. **ウォームアップ進捗 (`warmup`)**（アクティブ経過時間が `10.0s` 未満の間）
   ```json
   {
     "type": "warmup",
     "elapsed_sec": 4.2,
     "required_sec": 10.0
   }
   ```

3. **rPPG 計測結果 (`rppg_result`)**（`10.0s` 到達後、1.0秒ごとに返却）
   - メッセージ型を **`type: "rppg_result"`** として返却する。`bpm` には生理的範囲 `45〜150` BPM ガード後の表示用値（範囲外は `null`）を格納する。
   ```json
   {
     "type": "rppg_result",
     "time": 11.0,
     "bpm": 72.4,
     "details": {
       "raw_bpm": 72.4,
       "snr_db": 6.8,
       "selected_roi": "both",
       "valid_frame_ratio": 1.0
     },
     "process_ms": 18.2
   }
   ```

4. **ステータス通知 (`status`) / ハートビート応答 (`pong`) / 警告 (`warning`) / エラー (`error`)**
   - `status`: `{ "type": "status", "status": "paused" | "resumed", "total_paused_ms": 15000.0 }`
   - `pong`: `{ "type": "pong", "timestamp_ms": 1765937980000 }`
   - `warning`: `{ "type": "warning", "code": "LOW_FACE_DETECTION_RATE", "message": "..." }`
   - `error`: `{ "type": "error", "code": "PAUSE_TIMEOUT" | "VALIDATION_ERROR" | "RPPG_ERROR", "message": "..." }`

---

## 5. 非機能要件・制約事項

1. **リポジトリ独立性（別リポジトリ移行対応）**:
   - `rppg_demo/frontend` および `rppg_demo/backend` は、それぞれ親ディレクトリ（`inference_system/`, `preprocess/`, `learning/` 等）へのパス参照を持たず、`rppg_demo/` フォルダ単体を別リポジトリへ切り出してもビルド・起動できる設計とする。
   - 別リポジトリ運用を前提として、`rppg_demo/.gitignore`（`node_modules/`, `.next/`, `.venv/`, `__pycache__/`, `.env.local` 等を除外）、`rppg_demo/README.md`（起動手順）、および自己完結した `rppg_demo/backend/requirements.txt` を配置する。なお、本ワークスペース内でのローカル検証時はリポジトリルートの既存 `.venv` を利用して実行する。
2. **外部アセット取得（MediaPipe CDN）**:
   - フロントエンドの MediaPipe `FaceLandmarker` 用 WASM およびモデルファイル（`face_landmarker.task`）は、`inference_system` と同様にブラウザ起動時に CDN（`@mediapipe/tasks-vision` WASM / GCS）から取得する（ブラウザがインターネット接続可能な環境を前提とする）。
3. **プライバシー保護**:
   - カメラ映像そのもの（画像ピクセルデータ）はサーバーへ送信せず、ブラウザ内で抽出した頬領域の平均 RGB 値のみを送信する。
   - サーバーおよびクライアントは計測データを DB やストレージに永続保存せず、セッション終了時にメモリを解放する。
4. **リアルタイム性能・効率性**:
   - FE の映像取得・MediaPipe 処理・RGB 抽出は 25fps（40ms 周期）を維持し、SVG グラフ描画はアニメーション無効の軽量構成とする。
   - BE は `asyncio.to_thread` のみを用いながら、不要な DataFrame 中間コピー・ランドマーク処理・プロセス起動オーバーヘッドを廃した効率的なインメモリ処理により、ローカル実行環境で 100ms 以内を目標に返却する。
