# AGENTS.md (`rppg-demo`)

このリポジトリ（`rppg-demo`）で作業する AI エージェント向けの構成・規約・検証手順まとめです。
フロントエンドの Next.js 固有ルールは [`frontend/AGENTS.md`](./frontend/AGENTS.md) も参照してください（自動生成ブロックのため削除・上書きしないこと）。

## 1. プロジェクト概要・基本方針

- **目的**: Webカメラ映像から MediaPipe `FaceLandmarker` で頬12点 ROI の平均 RGB を 25fps で抽出し、FastAPI バックエンド（`/ws/rppg`）へマイクロバッチ送信して、10秒ウォームアップ後に 1秒ごとで心拍数（BPM）および SNR（dB）を表示するリアルタイムデモ。
- **完全自己完結構成**: 外部リポジトリや親ディレクトリへの相対パス参照・`sys.path` 依存を追加しないこと。
- **スコープ外**: 認証（Firebase Auth / QR・パスワード）、ML 推論、キャリブレーション、HRV（45秒窓）、CSV 出力、クラウドデプロイ、`ProcessPoolExecutor` は導入しない。
- **デフォルトポート**: Frontend `http://localhost:3000` / Backend `http://localhost:8080`（`ws://localhost:8080/ws/rppg`）。

## 2. ディレクトリ構成

```text
rppg-demo/
├── README.md
├── AGENTS.md                 # 本ファイル（リポジトリ全体の作業規約）
├── start_demo.sh             # Linux / macOS 自動起動スクリプト（LF）
├── start_demo.bat            # Windows 自動起動バッチ（CRLF）
├── backend/
│   ├── config.yaml           # rPPG ウィンドウ長・バンドパス・タイムアウト・CORS 設定
│   ├── requirements.txt      # 自己完結の最小依存定義
│   ├── app/
│   │   ├── main.py           # FastAPI エントリポイント（GET /health, WS /ws/rppg）
│   │   ├── schemas.py        # Pydantic HTTP / WebSocket メッセージスキーマ
│   │   ├── session.py        # 接続単位リングバッファ・pause/resume・アクティブ時間軸
│   │   └── rppg_pipeline.py  # NumPy ベースの自己完結 rPPG 信号処理パイプライン
│   └── tests/
│       ├── test_rppg_pipeline.py
│       └── test_ws_rppg.py
├── frontend/
│   ├── AGENTS.md             # Next.js 自動生成ルール（維持必須）
│   ├── .env.example          # NEXT_PUBLIC_BACKEND_HTTP_URL / WS_URL
│   ├── package.json
│   ├── tests/
│   │   └── frontend.test.mjs # Node.js 組み込みテスト（追加依存なし）
│   └── app/
│       ├── page.tsx / layout.tsx / globals.css / types.ts
│       ├── hooks/
│       │   ├── useWebcam.ts
│       │   ├── useFaceLandmarker.ts
│       │   └── useRppgSession.ts
│       ├── lib/
│       │   ├── rppg.ts
│       │   └── backendUrls.ts
│       └── components/
│           ├── RppgDashboard.tsx
│           ├── HeaderBar.tsx
│           ├── CameraPreview.tsx
│           └── charts/
│               ├── HeartRateChart.tsx
│               └── chartUtils.ts
└── docs/requirement/
    ├── overview.md
    ├── backend.md
    ├── frontend.md
    └── task.md
```

## 3. セットアップ・起動・検証コマンド

### 自動起動ランチャー

```bash
# Linux / macOS（source ではなくサブシェル実行を推奨）
./start_demo.sh
```

```bat
:: Windows
start_demo.bat
```

### テスト・静的チェック（変更後に必ず実行）

```bash
# Backend（単体・WebSocket 結合テスト）
cd backend && pytest -v
# 仮想環境を使わず uv で検証する場合
cd backend && uv run --no-project --with-requirements requirements.txt --with pytest --with httpx pytest -v

# Frontend（単体テスト・型チェック・Lint・本番ビルド）
cd frontend && npm test && npx tsc --noEmit && npm run lint && npm run build

# ランチャースクリプト構文確認
bash -n start_demo.sh
```

## 4. 実装・設計規約

### Backend (`backend/`)
- **非同期モデル**: 計算処理は `asyncio.to_thread` のみを使用し、受信ループをブロックしない単一 `asyncio.Task` 制御を維持する。
- **設定検証**: `SessionConfig` と `RppgPipelineConfig` の `__post_init__` 不変条件検証（`buffer_max_sec >= window_sec`、`0 < bvp_lowcut_hz < bvp_highcut_hz < target_fs / 2` など）を維持する。
- **設定値の連動**: `calculate_snr` / `select_best_roi_bvp` の周波数帯域は `config.yaml` の `bvp_lowcut_hz` / `bvp_highcut_hz` と連動させる。`p_signal <= 1e-12` のガードを `p_noise` 判定より先に置く。
- **スキーマとセキュリティ**: 数値フィールド（RGB・タイムスタンプ）には `allow_inf_nan=False` を維持し、CORS および WebSocket Origin 判定の末尾スラッシュ正規化を崩さない。
- **API 契約**: `/health` と WS `ready` で `warmup_sec`・`window_sec`・`buffer_max_sec`・`stride_sec`・`pause_timeout_sec` を返す。変更時は `frontend/app/types.ts`・`useRppgSession.ts`・`docs/requirement/` も同時に更新する。

### Frontend (`frontend/`)
- **Next.js 互換**: 変更前に `frontend/AGENTS.md` の指示通り、必要に応じて `frontend/node_modules/next/dist/docs/` を確認する。`frontend/AGENTS.md` 内の `nextjs-agent-rules` / `nextjs-agent-upgrade` ブロックは削除しない。
- **送信データ仕様**: ランドマーク座標は送信せず、頬12点 ROI の整数丸め平均 RGB（`leftCheek` / `rightCheek` / `bothCheeks`）のみを送信する（`frontend/app/lib/rppg.ts`）。
- **デザインシステム**: phase5 計器スタイル（背景 `#F7F6F2`、パネル `#FFFFFF`、枠線 `#E4E2DC`、本文 `#18181B` / `#44403C` / `#57534E`、アクセント `#0F766E`、角丸 `rounded-[4px]`）を維持する。`globals.css` の `@theme inline` では `--app-font-*` を参照し、自己参照 CSS 変数を作らない。
- **状態表示・エラー回復**:
  - `connectingStage`（`"camera" | "ws" | null`）でカメラ起動中と WS 接続中を区別して表示する。
  - エラー時はヘッダー・カメラ枠右下のトーンと文言（`エラー（再試行可）`）を統一する。
  - `/health`・MediaPipe 初期化の失敗時はリロード不要で再試行できる導線を維持する。
  - `pause_timeout_sec`・`warmup_sec` はバックエンド応答から動的に同期する。
- **グラフ・レスポンシブ**:
  - `HeartRateChart` は外部ライブラリ非依存のインライン SVG（アニメーション無効）とし、Pointer Events（`touch-none`）でマウス・タッチ両対応を維持する。
  - モバイル幅（390px）で横スクロールが発生しないこと、ヘッダーに `顔検出` と `経過` が両方表示されることを維持する。
- **テストファイル形式**: Next.js の `tsconfig.json` との `TS5097` 競合を避けるため、Node 22 組み込みテストは `frontend/tests/*.test.mjs` で書く。

### ランチャースクリプト (`start_demo.sh` / `start_demo.bat`)
- `backend/requirements.txt` および `frontend/package-lock.json`（未配置時は `package.json`）の SHA256 ハッシュ比較による依存再インストールを維持する。
- フロントエンド応答確認に失敗した場合はブラウザを自動で開かない。
- `start_demo.sh` は **LF**、`start_demo.bat` は **CRLF** 改行を維持する。
