# rPPG リアルタイム心拍数デモ (`rppg_demo`)

Webカメラ映像から MediaPipe FaceLandmarker を使って頬領域（ROI）の RGB 平均値を 25fps で抽出し、FastAPI バックエンドへ WebSocket（`/ws/rppg`）送信することで、**10秒ウォームアップ後に 1秒ごとに心拍数（BPM）および rPPG 信号品質（SNR dB）をリアルタイム表示する独立デモシステム**です。

本ディレクトリ単体で別リポジトリへ切り出してビルド・実行できるよう、外部ディレクトリへの参照を持たない自己完結構成になっています。

## ディレクトリ構成

```text
rppg_demo/
├── .gitignore
├── README.md
├── backend/              # FastAPI + 自己完結 rPPG 信号処理 (localhost:8080)
│   ├── config.yaml
│   ├── requirements.txt
│   ├── app/
│   └── tests/
└── frontend/             # Next.js + React + MediaPipe 頬RGB抽出 UI (localhost:3000)
    ├── package.json
    ├── .env.example
    └── app/
```

## ローカル起動手順

### 1. バックエンド (`http://localhost:8080`, `ws://localhost:8080/ws/rppg`)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload
```

疎通確認:

```bash
curl http://localhost:8080/health
```

### 2. フロントエンド (`http://localhost:3000`)

```bash
cd frontend
npm install
npm run dev
```

ブラウザで `http://localhost:3000` を開き、カメラ権限を許可して測定を開始します（MediaPipe WASM・モデルファイルは起動時に CDN から読み込まれます）。
