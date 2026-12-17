// ============================================================
// app/page.tsx
// エントリーポイント（初期認証・規約画面なしで即座にダッシュボードを描画）
// ============================================================

import RppgDashboard from "./components/RppgDashboard";

export default function Page() {
  return <RppgDashboard />;
}
