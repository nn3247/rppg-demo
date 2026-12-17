# rPPG リアルタイム心拍数デモシステム タスク・未決定事項 (`docs/demo/task.md`)

本ドキュメントは、[`overview.md`](./overview.md)・[`frontend.md`](./frontend.md)・[`backend.md`](./backend.md) に基づく決定事項、残存する検証・調整事項、および実装・検証の全体フローを管理する。

---

## 1. 決定済み仕様サマリー

| 項目 | 確定内容 |
| :--- | :--- |
| **配置ディレクトリ・独立性** | リポジトリ直下に **`rppg_demo/`**（`rppg_demo/frontend`, `rppg_demo/backend`）を新設。将来的に別リポジトリへそのまま設置できるよう、**`preprocess/` や `inference_system/` への外部参照を持たない完全自己完結構成**とし、`rppg_demo/.gitignore`・`rppg_demo/README.md`・自己完結した `rppg_demo/backend/requirements.txt` を配置する |
| **ローカル Python 環境・CDN** | 本ワークスペース内での検証・起動にはリポジトリルートの既存 `.venv` を使用（別リポジトリ用に `requirements.txt` を独立配置）。MediaPipe WASM / モデルは `inference_system` 同様に CDN から取得する |
| **ベース技術スタック** | FE: Next.js / React / TypeScript / Tailwind CSS、BE: FastAPI / Python（`inference_system` から必要部をコピー・削ぎ落として独立） |
| **対象環境・デフォルトポート** | **ローカル開発環境（`localhost`）専用**。デフォルトポートは **FE: `3000`, BE: `8080`** のまま維持（クラウドデプロイ・認証・利用規約画面は不要） |
| **WS エンドポイント・メッセージ型** | rPPG 専用デモとして **`/ws/rppg`**、結果メッセージ型を **`type: "rppg_result"`** へリネーム |
| **RGB 抽出方法** | MediaPipe `FaceLandmarker` を使用し、頬12点 ROI（`leftCheek` / `rightCheek` / `bothCheeks`）の 20×20px 平均 RGB のみ抽出・送信（ランドマーク座標送信・5秒キャリブレーションは不要） |
| **計測サイクル** | **10秒ウォームアップ** → **1秒ごと（`stride_sec = 1.0`）** に BPM・SNR をリアルタイム更新 |
| **バッファ保持長** | 初期推奨値 **`20.0s`**（10秒窓＋10秒マージン）。実機検証時に **`15.0s〜20.0s`** の範囲で追従性と安定性を比較して最終値を確定 |
| **BE 実行方式・コード効率化** | ローカル単一ユーザー向けのため **`asyncio.to_thread` のみ** を使用（`ProcessPoolExecutor` 廃止）。`preprocess/` の数理ロジックを `rppg_demo/backend` へ自己完結移植し、DataFrame 中間コピーや不要なランドマーク展開を排して効率化する |
| **操作・状態維持** | `pause` / `resume`（カメラ OFF 時も最大 300秒間 WS・バッファを維持）を継続採用。CSV エクスポート機能は不要 |
| **FE 右カラム表示構成** | 1枚の統合カード内に **心拍数（BPM）の大きい数値表示・心拍数時系列グラフ（45〜150 BPM / 直近 120秒）・小さめの SNR 表示** を配置（採用 ROI・処理時間 ms 等の細かな表示は省略） |
| **除外機能** | 視覚特徴量（EAR / HeadPose / Gaze）、ML 推論（TS2Vec / PLS / RF / XGB / LogReg）、集中度スコア、Decision Maker、アシスト機能、HRV（45秒窓） |

---

## 2. 未決定事項・実機調整項目（Open Items）

設計フェーズの主要項目は確定済み。実装・実機確認フェーズ（Phase 4）で最終確定するチューニング項目のみ以下に管理する。

1. **【実機調整】リングバッファ保持長（`buffer_max_sec`）の最終確定（`15.0s〜20.0s`）**
   - 初期設定は推奨値 `20.0s`（10秒窓＋10秒マージン）で実装する。
   - Phase 4 の Web カメラ実機計測にて、心拍数の急変・姿勢変化時の追従性（反応速度）とバンドパスフィルタ／5秒移動平均の安定性を `15.0s` vs `20.0s` 等で比較し、`config.yaml` の最終値を確定する。

---

## 3. 実装・検証の流れ（ワークフロー）

```mermaid
flowchart TD
    P1["Phase 1: rppg_demo 雛形作成 & 独立構成整備<br/>(FE/BE コピー・不要依存/認証/推論削除)"] --> P2["Phase 2: バックエンド実装 & 単体テスト<br/>(/ws/rppg・自己完結 rPPG 移植/効率化・asyncio.to_thread)"]
    P2 --> P3["Phase 3: フロントエンド実装<br/>(MediaPipe頬RGB抽出・統合心拍数カード・WS連携)"]
    P3 --> P4["Phase 4: ローカル結合・実機チューニング<br/>(10sウォームアップ・15〜20sバッファ比較・E2E確認)"]
```

### Phase 1: `rppg_demo/` 雛形作成 & 独立構成整備
- [x] リポジトリ直下に `rppg_demo/frontend` および `rppg_demo/backend` を作成し、別リポジトリ運用向けの `rppg_demo/.gitignore` および `rppg_demo/README.md` を配置する。
- [x] `inference_system/` から必要な骨格ファイルをコピーし、不要機能（Firebase Auth、QR/パスワード認証、利用規約画面、`landmarks.ts`、視覚系チャート、CSV 出力、ML モデル/`predictor.py`、`ProcessPoolExecutor`）を削除する。
- [x] `rppg_demo/` 内から外部ディレクトリ（`preprocess/`, `inference_system/`, `learning/`）への参照が存在しないことを確認する（別リポジトリ切り出し可能状態にする）。

### Phase 2: バックエンド実装 & 単体テスト（[`backend.md`](./backend.md) 準拠）
- [x] `rppg_demo/backend/requirements.txt`（FastAPI, Uvicorn, Pydantic, PyYAML, NumPy, Pandas, SciPy, NeuroKit2）と `config.yaml`（`warmup_sec: 10.0`, `window_sec: 10.0`, `buffer_max_sec: 20.0`, `stride_sec: 1.0`）を整備する。
- [x] `app/rppg_pipeline.py` を実装する：`preprocess/` の RGB 外れ値除去・50Hz PCHIP・POS 法・2次バターワースバンドパス・SNR ROI 選択・Elgendi ピーク検出・5秒移動平均 BPM の数理ロジックを自己完結移植し、中間 DataFrame コピー削減など NumPy ベースの効率化を行う。
- [x] `app/schemas.py` を実装する（`FramesMessage` の `face_detected` + `rppg`、出力の `WarmupMessage` / `RppgResultMessage` (`type: "rppg_result"`) 等）。
- [x] `app/session.py` を実装する（軽量 RGB レコード格納、`face_detected` 判定、リングバッファトリム、`pause` / `resume` のアクティブ時間軸再構成、`LOW_FACE_DETECTION_RATE` 判定）。
- [x] `app/main.py` を実装する（ポート `8080`、認証なしの `GET /health` および `WS /ws/rppg`、`asyncio.to_thread` のみの非同期計算実行、300秒 `pause` タイムアウト監視）。
- [x] **単体テスト実施**（`pytest`）：
  - 既知周波数（例: 1.2 Hz = 72 BPM）の合成 RGB 正弦波を入力し、10秒到達以降に期待通りの BPM・SNR が返ること、かつ既存の `preprocess/` 出力と数値整合することを検証する。
  - `pause` → `resume` 時のアクティブ時間軸連続性・バッファ保持、顔未検出率 10% 超時の `LOW_FACE_DETECTION_RATE` 警告、処理時間（`process_ms`）を検証する。

### Phase 3: フロントエンド実装（[`frontend.md`](./frontend.md) 準拠）
- [x] `rppg_demo/frontend/package.json` から不要依存（`html5-qrcode`, `firebase`, `react-markdown`）を除外し、`.env.example` に `localhost:8080` / `ws://localhost:8080/ws/rppg` を設定する。
- [x] `useWebcam.ts`, `useFaceLandmarker.ts`, `lib/rppg.ts`, `lib/backendUrls.ts`（デフォルト `/ws/rppg` 対応）を整備する。
- [x] `app/types.ts` および `hooks/useRppgSession.ts` を実装する（25fps MediaPipe 頬 RGB 抽出、顔未検出時 `rppg: null` & `face_detected: false`、`5フレーム / 0.2s` マイクロバッチ送信、`10s` ウォームアップ進捗、`rppg_result` 受信、`pause` / `resume`、20秒 `ping`）。
- [x] UI コンポーネントを実装する：
  - `HeaderBar.tsx`: ステータス・顔トラッキング・経過時間（SNR・API・CSV ボタン削除）。
  - `CameraPreview.tsx`: 生映像プレビュー・`10s` ウォームアップオーバーレイ・顔未検出警告・`開始` / `停止` / `再開` 操作バー。
  - `RppgDashboard.tsx` & `HeartRateChart.tsx`: 右カラム 1枚統合カードに **大きい BPM 数値・小さめ SNR バッジ・直近 120秒時系列グラフ** を配置（ROI・処理時間 ms 等の表示は省略）。
- [x] `npm run lint` および `npx tsc --noEmit`（さらに `npm run build`）が単体でエラーなく通ることを確認する。

### Phase 4: ローカル結合・実機チューニング・動作確認
- [x] バックエンド（`uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload`）とフロントエンド（`npm run dev` on `localhost:3000`）を起動し、`GET /health` の疎通を確認する。
- [x] Web カメラを用いた E2E シナリオを検証する（ユーザー環境にて実機動作確認完了）：
  1. **初回 10秒ウォームアップ**: 開始押下直後から 0〜10秒の進捗表示が進み、10秒経過時点で初回 BPM・SNR が表示されること。
  2. **1秒ごとの連続更新**: 10秒以降、1秒周期で `rppg_result` が届き、BPM 数値・小さめ SNR・`HeartRateChart` が更新されること。
  3. **バッファ保持長（`15.0s〜20.0s`）の確認**: 初期設定 `buffer_max_sec: 20.0` にて動作確認済み（必要に応じて `config.yaml` で `15.0〜20.0` 調整可）。
  4. **顔未検出ハンドリング**: カメラから顔を外した際に警告オーバーレイが表示され、復帰後に正常計測へ戻ること。
  5. **一時停止 / 再開フロー**: 「停止」押下でカメラが停止し、5分以内の「再開」で既存グラフ履歴を引き継いで継続できること。
  6. **別リポジトリ独立性チェック**: `rppg_demo/` 外のディレクトリを参照せず、独立環境（`/tmp` 複製）での BE `pytest`・FE `tsc`/`lint`/`next build` がすべて成功することを確認済み。
