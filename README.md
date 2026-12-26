# rPPG リアルタイム心拍数デモ (`rppg-demo`)

Webカメラ映像から MediaPipe FaceLandmarker を使って頬領域（ROI）の RGB 平均値を 25fps で抽出し、FastAPI バックエンドへ WebSocket（`/ws/rppg`）送信することで、**10秒ウォームアップ後に 1秒ごとに心拍数（BPM）および rPPG 信号品質（SNR dB）をリアルタイム表示するデモシステム**です。

このrPPGの技術を用いて[集中維持支援システム](https://github.com/nn3247/engagement-estimator)を開発しています。

本リポジトリ単体でビルド・実行できる自己完結構成になっています。

## 注意事項

- 顔の映像が必要となります（マスクは不可）。眼鏡の有無は関係ありません。
- **取得したデータや顔映像はどこにも送信・保存されません。**
- rPPGで推定した心拍数は推定値です。実際の値と異なる場合があります。


## 前提環境

- Python 3.10 以上（`py` / `python` / `python3` が PATH に通っていること）
  - Ubuntu / Debian 系では `python3-venv`（`sudo apt install python3-venv`）が必要な場合があります
- **Node.js 20 以上**（`npm` が利用可能であること）
- Web カメラおよびインターネット接続（MediaPipe WASM・モデルファイルは起動時に CDN から読み込まれます）

## ローカル起動手順

### Linux / macOS（`start_demo.sh` による自動起動）

[`start_demo.sh`](./start_demo.sh) を実行します

```bash
source start_demo.sh
```

実行すると以下が自動で行われます。

1. **初回セットアップ（未構築時のみ）**: `backend/.venv` 作成・`pip install -r backend/requirements.txt` および `frontend` の `npm install` を自動実行
2. **サーバー起動**: バックエンド（`http://localhost:8080`）とフロントエンド（`http://localhost:3000`）を同一ターミナルで自動起動（すでに起動中の場合はスキップ）
3. **ブラウザ表示**: 両サーバーの応答確認後、GUI 環境であれば既定ブラウザで `http://localhost:3000` を自動で開く

画面が開いたら「カメラ起動・測定開始」を押し、カメラ権限を許可して測定を開始してください。  
終了する場合は、実行中のターミナルで **`Ctrl+C`** を押してください（起動した BE/FE をまとめて停止します）。

### Windows（`start_demo.bat` による自動起動）

リポジトリ直下の [`start_demo.bat`](./start_demo.bat) をダブルクリックするか、コマンドプロンプトから実行します。

```bat
start_demo.bat
```

実行すると以下が自動で行われます。

1. **初回セットアップ（未構築時のみ）**: `backend\.venv` 作成・`pip install -r backend\requirements.txt` および `frontend` の `npm install` を自動実行
2. **サーバー起動**: バックエンド（`http://localhost:8080`）とフロントエンド（`http://localhost:3000`）を別ウィンドウで自動起動（すでに起動中の場合はスキップ）
3. **ブラウザ表示**: 両サーバーの応答確認後、既定ブラウザで `http://localhost:3000` を自動で開く

画面が開いたら「カメラ起動・測定開始」を押し、カメラ権限を許可して測定を開始してください。  
終了する場合は、開いた `rPPG Backend 8080` と `rPPG Frontend 3000` のコンソールウィンドウを閉じてください。

### 手動起動（個別に起動する場合）

#### 1. バックエンド (`http://localhost:8080`, `ws://localhost:8080/ws/rppg`)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate  # Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --host 0.0.0.0 --port 8080 --reload
```

疎通確認:

```bash
curl http://localhost:8080/health
```

#### 2. フロントエンド (`http://localhost:3000`)

```bash
cd frontend
npm install
npm run dev
```

起動後、ブラウザで `http://localhost:3000` を開いて測定を開始します。

## 環境変数設定（任意）

デフォルトの接続先（`http://localhost:8080` / `ws://localhost:8080/ws/rppg`）を変更する場合は、`frontend/.env.example` をコピーして `frontend/.env.local` を作成してください。

```bash
cp frontend/.env.example frontend/.env.local
```

## テスト・静的検証

```bash
# バックエンド単体・結合テスト
cd backend && pytest -v

# フロントエンド単体テスト・型チェック・Lint・ビルド
cd frontend && npm test && npx tsc --noEmit && npm run lint && npm run build
```
