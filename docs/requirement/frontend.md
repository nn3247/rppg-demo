# rPPG リアルタイム心拍数デモシステム フロントエンド要件定義書 (`docs/requirement/frontend.md`)

## 1. 概要・役割

本ドキュメントは、`frontend/`（Next.js / React / TypeScript / Tailwind CSS）における機能要件、UI/画面設計、MediaPipe による頬 RGB 抽出仕様、およびバックエンドとの WebSocket 通信仕様を定義する。
外部モジュールへの参照を持たない完全自己完結構成とする。

---

## 2. 技術スタック・ディレクトリ構成

### 2.1 採用技術
- **フレームワーク**: Next.js (App Router) / React / TypeScript
- **スタイリング**: Tailwind CSS（phase5 計器デザインカラーシステム：`#F7F6F2` キャンバス、`#FFFFFF` パネル、`#E4E2DC` ヘアライン枠、`#18181B` / `#44403C` / `#57534E` 文字、`#0F766E` アクセント、`rounded-[4px]`）
- **顔ランドマーク・頬 ROI 検出**: `@mediapipe/tasks-vision`（`FaceLandmarker`）
- **グラフ描画**: 外部ライブラリ非依存のインライン SVG チャート（アニメーション無効、`ResizeObserver` 適応、時間軸ベースホバー解決）
- **デフォルト起動ポート**: **`3000`**（`http://localhost:3000`）

### 2.2 対象外とする機能・依存
- **認証関連**: QR/パスワード認証、Firebase Auth
- **視覚特徴量・推論関連**: `lib/landmarks.ts`, `ConcentrationChart.tsx`, `EarChart.tsx`, `HeadGazeChart.tsx`
- **CSV 出力関連**: `lib/csvExport.ts`

### 2.3 コンポーネント構成（`frontend/`）
```text
frontend/
├── package.json                    # MediaPipe + Next.js/React の軽量依存
├── next.config.ts
├── tsconfig.json
├── .env.example
├── tests/
│   └── frontend.test.mjs           # rppg.ts / backendUrls.ts / chartUtils.ts 単体テスト
└── app/
    ├── page.tsx                    # エントリーポイント（即座に RppgDashboard を描画）
    ├── layout.tsx
    ├── globals.css
    ├── types.ts                    # RGB, RppgRegionAverages, RppgFramePayload, WsRppgResultMessage, ChartPoint
    ├── hooks/
    │   ├── useWebcam.ts            # Webカメラ起動・停止（pause時 MediaStreamTrack.stop 対応・AbortError対策）
    │   ├── useFaceLandmarker.ts    # MediaPipe FaceLandmarker 初期化（参照カウント付きシングルトン）
    │   └── useRppgSession.ts       # 25fps RGB抽出 + 5フレームWS送信 + 10sウォームアップ + pause/resume 管理
    ├── lib/
    │   ├── rppg.ts                 # 頬12点ROI 20x20px領域平均RGB抽出（leftCheek / rightCheek / bothCheeks）
    │   └── backendUrls.ts          # Backend HTTP (/health) / WS (/ws/rppg) URL解決
    └── components/
        ├── HeaderBar.tsx           # ステータス・顔検出・経過時間の計器メトリクスバー
        ├── CameraPreview.tsx       # カメラ映像(左右反転) + 10sウォームアップ進捗 + 操作バー(開始/停止/再開)
        ├── RppgDashboard.tsx       # PC向け1画面収容 2カラム固定ダッシュボード
        └── charts/
            ├── chartUtils.ts       # 時間軸ホバー座標解決・MM:SS経過時間フォーマット・ResizeObserver
            └── HeartRateChart.tsx  # 統合心拍数カード（大きいBPM数値 + SNR品質ラベル + 120秒時系列グラフ）
```

---

## 3. 画面遷移・状態遷移仕様

### 3.1 状態遷移フロー
初期認証（QR/パスワード）および 5秒キャリブレーションは不要とする。アプリ起動直後に待機画面（`idle`）を表示し、バックグラウンドで `GET http://localhost:8080/health` による疎通確認（失敗時は自動再試行および手動再確認対応）を行う。

```mermaid
stateDiagram-v2
    [*] --> Idle : アプリ起動 (裏で GET /health 疎通確認)
    Idle --> Connecting : 「カメラ起動・測定開始」押下 (カメラ起動→WS接続)
    Connecting --> Warmup : カメラ起動 & WS ready 受信 (0〜10s)
    Warmup --> Measuring : アクティブ経過 10.0s 到達 (1sごとに rppg_result 受信)
    Warmup --> Paused : 「停止」押下 (カメラOFF・WS/バッファ最大5分維持)
    Measuring --> Paused : 「停止」押下 (カメラOFF・WS/バッファ最大5分維持)
    Paused --> Measuring : 5分以内に「再開」押下 (カメラ再ON・resume送信・履歴維持)
    Paused --> Warmup : 「新規開始」押下 (履歴初期化し新規10s計測開始)
    Paused --> Idle : 5分(300s)タイムアウトで WS 自動切断 (グラフ履歴は保持)
    Connecting --> Idle : 「停止」押下 (接続・カメラ起動をキャンセル)
    Connecting --> Error : カメラ起動失敗 / WS接続失敗
    Measuring --> Error : WS予期せぬ切断 (自動再接続なし・グラフ履歴保持)
```

### 3.2 各状態の振る舞い
- **`idle`（待機）**: カメラ未起動。MediaPipe `FaceLandmarker` ロード完了後に「カメラ起動・測定開始」ボタンを有効化する。
- **`connecting`（カメラ起動中 / 接続中）**: `useWebcam.startCamera()` で 640×480 目標のフロントカメラを起動し、成功後に `ws://localhost:8080/ws/rppg` へ接続する（認証トークン不要）。
- **`warmup`（ウォームアップ中：0〜10秒）**: 25fps で RGB を抽出・送信し、サーバーからの `warmup` メッセージに基づき進捗バー（`elapsed_sec / 10.0s`）を表示する。
- **`measuring`（計測中：10秒以降）**: 1秒ごとに受信する `type: "rppg_result"` メッセージで最新 BPM・SNR を更新し、`HeartRateChart` の末尾へプロットを追加する。
- **`paused`（一時停止中）**: カメラを停止（`MediaStreamTrack.stop()`）し、WS 接続とグラフ履歴を維持したままサーバーへ `pause` を送信する。300秒のカウントダウンを表示する。
- **`error`（エラー）**: 予期せぬ WS 切断やカメラ起動失敗時は自動再接続せず、直前までの表示数値・グラフ履歴を保持したままエラーバナーと再開始ボタンを表示する。

---

## 4. 画面レイアウト・UI コンポーネント要件

PC 向け 1画面収容レイアウト（`lg:h-dvh lg:overflow-hidden`）を採用し、左カラムにカメラ映像、右カラムに統合心拍数カード（心拍数の数字表示＋小さめの SNR 表示＋心拍数時系列グラフ）を配置する 2カラム固定構成とする。

```text
+-----------------------------------------------------------------------+
| [ヘッダー] rPPG デモ • 状態                  [ 顔検出 | 経過 00:00 ]  |
+-----------------------------------+-----------------------------------+
|                                   |  [右カラム: 統合心拍数カード]       |
|          カメラ画面               |  心拍数  rPPG推定値 / 直近120秒     |
|    (映像プレビュー + HUD・警告)   |  [SNR +6.8 dB · 良好]  72.4 BPM   |
|    (10sウォームアップ進捗バー)     |  -------------------------------  |
|                                   |                                   |
| [カメラ起動・測定開始]            |  心拍数時系列グラフ (45〜150 BPM) |
| （計測中: [停止]）                |  直近120秒 / ホバーツールチップ     |
| （停止後: [再開] 新規開始）        |                                   |
| 注意事項フッター                  |                                   |
+-----------------------------------+-----------------------------------+
```

### 4.1 ヘッダーバー (`HeaderBar`)
- **左側**: タイトル（`rPPG 心拍数リアルタイムデモ`）、6px ドット状態表示（`待機中` / `カメラ起動中` / `接続中` / `準備中` / `計測中` / `一時停止` / `エラー`）。
- **右側**: ヘアライン区切りの計器メトリクスバー：
  1. `顔検出`: `待機` / `安定` / `未検出` / `停止`（計測中は `valid_frame_ratio` ％表示）。
  2. `経過`: アクティブ経過時間 `MM:SS`（一時停止中は自動切断残り時間表示）。
- ※ヘッダー内に SNR・API 状態・CSV 出力ボタンは配置しない（SNR は右カラム統合心拍数カード内の小さめバッジで表示する）。

### 4.2 左カラム：カメラ映像 & 操作バー (`CameraPreview`)
- **映像プレビュー**: 左右反転ミラー表示。左上 HUD に `25 FPS` および `顔認識 OK` / `顔未検出` バッジを表示。ランドマーク点やバウンディングボックスは描画しない（クリーンな生映像）。
- **ウォームアップ進捗オーバーレイ**: `warmup` フェーズ中、進捗テキスト（`xx.x / 10.0s`）とプログレスバーを表示する。
- **顔未検出警告オーバーレイ**: `isFaceDetected === false` の場合、半透明オーバーレイ（「顔が検出されていません。カメラ正面を見てください」）を表示する。
- **操作バー**:
  - `idle` / `error`: `[ カメラ起動・測定開始 ]`（主ボタン `#0F766E`）
  - `connecting` / `warmup` / `measuring`: `[ 停止 ]`（`#FEF2F2` / `#B91C1C`）
  - `paused`: `[ 再開 ]`（主ボタン `#0F766E`）と `新規開始`（控えめな下線テキストリンク、確認ダイアログなしで即座に履歴をリセットし新規計測を開始）
- **注意事項フッター**: 「心拍数はカメラ映像からの推定値であり、医療目的には使用できません。」

### 4.3 右カラム：統合心拍数カード (`HeartRateChart`)
右カラム全体（1枚カード）として以下を配置し、採用 ROI や処理時間（ms）などの細かなデバッグ数値表示は省略する。
1. **カードヘッダー（数値表示部）**:
   - **心拍数（BPM）**: 右上に大きく強調表示（`bpm !== null ? bpm.toFixed(1) : "--.-"` + `BPM`）。`45〜150 BPM` の範囲外でサーバーから `null` が返された場合やウォームアップ中は `--.-` を表示。
   - **SNR 表示（小さめ）**: タイトル下に小さめのバッジで `SNR +6.8 dB · 良好`（良好/注意/不良トーン色分け＋日本語ラベル、`null` 時は `SNR --.- dB`）を表示。
2. **心拍数時系列グラフ（SVG 描画部）**:
   - Y 軸: `45〜150 BPM` 固定レンジ（目盛り `45, 80, 115, 150`）。
   - X 軸: アクティブ経過時間 `MM:SS`、直近 **120秒（最大120点）** のスライディング保持。
   - `bpm === null` の区間は線を描画せずギャップ（途切れ）として表現する。
   - 時間軸ベースのインタラクティブホバークロスヘアおよび数値確認ツールチップを備える。

---

## 5. MediaPipe 頬 RGB 抽出・送信仕様

### 5.1 MediaPipe `FaceLandmarker` 初期化 (`useFaceLandmarker.ts`)
- `inference_system` と同様に参照カウント付きシングルトンで管理し、React StrictMode の二重マウントによる誤破棄を防ぐ。
- 設定: `runningMode: "VIDEO"`, `numFaces: 1`, `outputFaceBlendshapes: false`, `outputFacialTransformationMatrixes: false`, GPU delegate 優先・CPU 自動フォールバック。
- アセット取得先: `inference_system` と同様に、WASM（`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.34/wasm`）および `face_landmarker.task` モデルをブラウザから CDN 経由で読み込む（オンライン環境前提）。

### 5.2 頬 ROI 平均 RGB 抽出 (`lib/rppg.ts`)
- **サンプリング周期**: `TARGET_FPS = 25`（`40ms` 間隔の `requestAnimationFrame` ループで video タイムスタンプ重複をスキップしつつ描画・推論）。
- **使用ランドマークインデックス**（座標の保存・送信は行わず、領域切り出しのみに使用）:
  - 左頬 6点 (`LEFT_CHEEK_IDXS`): `[330, 347, 348, 280, 266, 425]`
  - 右頬 6点 (`RIGHT_CHEEK_IDXS`): `[101, 118, 119, 50, 36, 205]`
- **領域平均計算**:
  - 各ランドマーク座標 `(x * width, y * height)` を中心とする `20 × 20 px` 矩形領域の画素値を1回の `ctx.getImageData` で一括取得し、各点の平均 RGB を算出する。
  - 左頬 6点の平均を `leftCheek`、右頬 6点の平均を `rightCheek`、全12点の平均を `bothCheeks`（それぞれ整数丸め `{ r, g, b }`）として生成する。
- **顔未検出時**:
  - `result.faceLandmarks` が空の場合、`face_detected: false`, `rppg: null` をフレームへ格納し、`isFaceDetected` を `false` に更新する。

### 5.3 WebSocket マイクロバッチ送信・タイムライン管理 (`useRppgSession.ts`)
- **フレーム時刻**:
  - 計測開始時の `performance.now()` を基準とした相対経過時間 `time`（秒）、`client_perf_ms`、`client_epoch_ms` を付与する。
- **マイクロバッチ**:
  - `MICRO_BATCH_SIZE = 5`（25fps × 0.2s = 5フレーム）ごとに `{ type: "frames", frames: [...] }` を送信する。
  - `pause` 押下時はバッファ残余フレームをフラッシュしてから `{ type: "pause", timestamp_ms }` を送信し、カメラを停止する。
- **ハートビート**:
  - 接続中（一時停止中を含む）は `20秒` ごとに `{ type: "ping", timestamp_ms }` を送信する。

---

## 6. 設定・ローカル起動要件

### 6.1 環境変数 (`.env.local`)
| 変数名 | デフォルト値 | 用途 |
| :--- | :--- | :--- |
| `NEXT_PUBLIC_BACKEND_HTTP_URL` | `http://localhost:8080` | `/health` 確認用ベース URL |
| `NEXT_PUBLIC_BACKEND_WS_URL` | `ws://localhost:8080/ws/rppg` | WebSocket 接続 URL |

### 6.2 ローカル起動コマンド
```bash
cd frontend
npm install
npm run dev
```
ブラウザで `http://localhost:3000` を開き、カメラ権限を許可して動作を確認する。
