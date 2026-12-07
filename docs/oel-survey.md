# Orbital Engineering Lab（OEL）調査メモ — ミッション解析・設計の参考

調査日: 2026-12-06。対象: [adamcohen8/orbital-engineering-lab](https://github.com/adamcohen8/orbital-engineering-lab)
（main の最新、Python + Rust、Apache-2.0、Copyright 2026 adamcohen8）。本プロジェクトも Apache-2.0 で、
移植したコードには出典を明記し、[第三者素材](THIRD-PARTY.md) に記載している。

## 1. OEL の位置づけ

OEL はランデブー・近傍運用（RPO）とミッション解析の試作用シミュレータ。シナリオ YAML / JSON の「問題」を
決定論的に解き、JSON / CSV / SQLite の証跡（evidence）を出して `replay` で再計算・照合する、という設計が全体を貫いている。
本プロジェクト（ブラウザで即時に可視化・比較する）とは用途が違うが、ミッション解析の各機能の**定式化と適用範囲の書き方**は参考になる。

## 2. 機能の対応表

| OEL の機能（モジュール / 文書） | 内容 | 本プロジェクト | 対応 |
| --- | --- | --- | --- |
| 軌道計算機（`sim/orbital_calculator`、`docs/orbital-calculator.md`） | 円・楕円、要素変換、ホーマン、位相、SSO、J2、HCW、食、回帰、再突入、抗力寿命、ロケット方程式、ミッション回復 | なし | **移植済み**（軌道計算機） |
| 有向リンク・RF 回線（`sim/analysis/directed_link.py`、`sim/pro_communications/*`） | 自由空間の回線式、Eb/N0 マージン、ITU-R P.676/P.618/P.838/P.840、統計可用度、ネットワーク比較 | 幾何（距離・遅延・ドップラー）とデューティのみ。回線バジェットなし | **移植済み**（RF 回線設計。P.676 は簡易式、P.840・統計可用度は未） |
| 衝突評価（`sim/analysis/conjunction_*`、`docs/conjunction-assessment.md`） | CDM 読込、TCA（エルミート補間の 5 次導関数の全根）、遭遇面、2D Pc、回避噴射候補 | なし | **移植済み**（近接接近評価。Pc と遭遇面。CDM・回避噴射は未） |
| コンステレーション設計（`sim/constellation_design.py`） | Walker Delta / Star / シェル候補を最大 8 案、被覆・局リンク・機数・局数の線形スコアで順位付け | 6 方式＋ミッション駆動オプティマイザ＋比較画面 | 本プロジェクトの方が広い。**参考**: 「全候補が閾値未達なら推奨なし」を明示する判定 |
| 軌道寿命（`sim/orbit_lifetime.py`） | ONP 数値積分＋大気モデル比較（指数・HP・Jacchia・NRLMSISE 等）、閾値通過の精密化 | Harris-Priester 系のレート積分 | 未。下記 B-3 |
| 電力（`sim/spacecraft_power.py`） | 軌道履歴＋負荷タイムラインからバッテリ SOC・充放電上限・不足負荷・保存則残差 | 日照率と発電収支（代表日） | 未。下記 B-2 |
| ミッションスケジューリング（`sim/mission_scheduling.py`） | ≤18 機会の厳密部分集合探索。観測・ダウンリンク・ストレージ・エネルギー・スルー制約、却下理由つき | なし | 未。下記 B-1 |
| 光学収集機会（`sim/analysis/collection_opportunity.py`、`optical_collection.py`） | 点目標の幾何・太陽高度・オフナディア・分解能・スルー・ストレージの制約つき収集窓 | 地上局アクセス（仰角・オフナディア・FOV） | 未。下記 A-2 |
| 地球観測（`sim/imaging/*`） | EO（フレーミング・プッシュブルーム）／SAR（ストリップ・スポット）の品質、HEALPix 格子、品質付き再訪 | なし | 未。下記 B-4 |
| 全球被覆（`sim/analysis/global_coverage.py`、`healpix.py`） | HEALPix 等面積格子での被覆率・多重度・遷移時刻の精密化 | 緯度帯・経線の格子 | 参考。下記 A-3 |
| 軌道遷移の目標達成（`sim/trajectory_targeting`、`lambert*.py`） | 1〜2 噴射のターゲッタ、Lambert（多周回） | なし | 未。下記 B-5 |
| 解析の証跡と再現（manifest / replay / claim_limits） | 入力の正規化・ハッシュ・`claim_limits` を結果に同梱 | JSON 保存はあるが前提の同梱は不統一 | 参考。下記 A-4 |
| RPO・GNC・推定・フライトソフト・ゲーム | 相対航法、EKF、cFS SIL、教育ゲーム | 対象外 | 対象外 |

## 3. 今回入れたもの

1. **軌道計算機** — 10 分類 28 計算。[説明](mission-analysis-tools.md#1-軌道計算機)
2. **RF 回線設計** — Eb/N0 マージン時系列、ITU-R 降雨減衰、パスごとのデータ量。[説明](mission-analysis-tools.md#2-rf-回線設計)
3. **近接接近評価** — 全ペア／1 対多の TCA 探索、遭遇面 2D Pc、最大 Pc。[説明](mission-analysis-tools.md#3-近接接近評価)

## 4. 次の候補（優先度順）

### A. 小さく効くもの

- **A-1 回線設計と地上局アクセスの統合**: 地上局アクセス設計の各パスに回線マージン・データ量の列を足し、
  コンステレーション全体の日あたりダウンリンク量を出す（`evaluateLinkBudgetTimeline` を局×衛星で回すだけ）。
- **A-2 撮像機会（点目標）**: 地上局アクセスの可視判定に「目標点の太陽高度 ≥ x°」「オフナディア ≤ y°」を加え、
  GSD ≈ 高度×IFOV/cos² の一次近似を併記。OEL `collection_opportunity` の制約セットが雛形。
- **A-3 遷移時刻の精密化**: AOS/LOS・食入り/食出を刻みの格子ではなく二分法で詰める（OEL の `event_refinement`）。
  パス時間・食時間の量子化誤差（±刻み）が消える。
- **A-4 結果への前提の同梱**: 各解析の JSON 保存に入力・定数・モデル名・限界（`claim_limits` 相当）を必ず入れる。

### B. 中規模

- **B-1 ダウンリンク／撮像スケジューラ**: 回線設計で得たパスと、撮像機会を入力に、ストレージ・電力・局の競合を
  制約とする小規模の厳密スケジューリング（OEL は 18 機会までの全探索＋却下理由）。
- **B-2 バッテリ SOC 時系列**: 日照・電力成立性評価に負荷タイムライン（観測・送信）とバッテリ容量・充放電上限・
  予備率を足し、不足負荷と最小 SOC マージンを出す（OEL `spacecraft_power`）。B-1 と組み合わせると効く。
- **B-3 寿命解析の大気モデル比較**: 軌道寿命・推進剤設計に指数・Harris-Priester（min/max 対）・Jacchia 系の切替と、
  同一入力での比較表を足す（OEL `orbit_lifetime compare`）。perturbation.md の「HP 単一曲線で 2〜3 倍保守的」の課題も同時に解決する。
- **B-4 地球観測の品質付き再訪**: GSD・太陽高度を満たす再訪間隔の地図（OEL imaging の EO 部分のみ）。
- **B-5 噴射計画**: ホーマン／2 噴射の結果を衛星エディタの軌道要素に適用し、前後の軌道を 3D で並べる。Lambert は位相合わせ用。

### C. 参考に留めるもの

- CCSDS CDM / OPM / OEM の読み書き（OEM は軌跡レイヤーで対応済み）、HEALPix 格子、Rust カーネル、証跡のハッシュと replay。

## 5. 移植の方針

- 式と前提は原典に合わせ、関数ごとに出典をコメントで残す。
- 数値は教科書値・勧告の表・閉形式・総当たり積分・往復変換に加え、**OEL 自身の出力と照合**している
  （[照合の方法](mission-analysis-tools.md#4-oel-出力との照合)）。
- UI 文言・既定値・限界の書き方は本プロジェクトの解析画面の流儀（判定 → KPI → グラフ → 表 → 前提）に合わせた。
