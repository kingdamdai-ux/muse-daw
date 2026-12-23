# Milestone 16 — 音声テンポ・拍グリッド＆ダウンビート検出・位相整合 STFT ステム分離・ダイアトニック動機変奏＆オーケストレーション・外部キー 3 バンド Multi-Band Comp ＆ Stereo Phaser・配信ラウドネス規格＆52 小節実曲「Astral Convergence」（M16-1 〜 M16-5）

## 目標

Milestone 15 で完成したポリフォニック和声推論＆機能和声プランナー `harmony_plan`・ドラム Audio-to-MIDI・転調追従ステレオ PSOLA `audio_pitch_correct`・外部キー `gate-expander` ＆ `de-esser` ＆ 3 バンド自動マスタリング・階層コンソールバス DAG ＆ 拍同期 LFO 生成器（全 228 テスト）を基盤に、商用 DAW・リミックス／ポストプロダクション環境の最前線である 5 大領域を実装する：

1. **音声テンポ・拍グリッド・ダウンビート＆拍子検出＋自動ワープ整列（`audio_detect_tempo` ＆ `autoDetectBpm`）（`M16-1`）**: 外部 WAV/FLAC 音源の未知の BPM（`±0.1 BPM` 放物線補間精度、ハーフ／ダブルタイム候補付き）・拍時刻列 `beatsSec`・1 小節目頭オフセット `firstDownbeatSec`・拍子（`[4, 4]` vs `[3, 4]`）・テンポ安定度を 3 帯域スペクトルフラックス新規性曲線＋倍音櫛形自己相関＋動的計画法ビートトラッキングで推定する **`audio_detect_tempo`** を追加。既定の非破壊解析に加え、`applyToTransport` や `alignClip`（頭出し `audioOffsetSec: firstDownbeatSec` ＋ `sourceBpm: bpm, warp: true` 自動配置）の 1-Undo 同期、および既存音声ツール群の `autoDetectBpm: true` 連携を完結させる。
2. **位相整合 STFT ステム分離／リミックス分解エンジン（`audio_separate_stems`）（`M16-2`）**: 外部の巨大モデル重みやネットワーク通信に一切依存せず、`src/audio/analysis/spectrum.js` の基数 2 FFT（`createRealFft`）を活用した完全再構成 COLA 正弦窓 STFT / ISTFT ＋ 時間／周波数メディアンフィルタ（Fitzgerald HPSS）＋ 2 乗ソフト Wiener マスク（全帯域で $\sum_k M_k(t, f) \equiv 1$）により、任意のミックス音声を **`2stem_hpss`（`harmonic` / `drums`）・`3stem`（`bass` / `drums` / `harmonic`）・`4stem_spatial`（`bass` / `drums` / `lead` / `harmonic`）** へ位相破綻なく分離（全ステム再加算時の再構成 **SNR `>= 45 dB`**）し、`muse-asset://<sha256>.wav` タイムラインオーディオトラック群として 1-Undo 配置する **`audio_separate_stems`** を実装する。
3. **ダイアトニック動機変奏・対位法変換＆オーケストラ・ボイシング（`src/core/motif.js`）（`M16-3`）**: `clip_transform` に転調＆和声追従で `avoid_b9` 衝突を自動回避する **スケール度数移高（`diatonicSteps`：3 度・6 度ツインリード／ハモリ生成）・反行（`invert`）・逆行（`retrograde`）・リズム拡大縮小（`timeScale`）・オクターブダブリング（`octaveDoubling`）** を追加し、`clip_generate` に参照トラックの主題モチーフを変拍子・転調を跨いで展開する **`motif_develop`**、推進力ある弦楽／シンセ **`ostinato`**、および 4 度堆積 **`quartal`** ／広域オーケストラ **`spread`** ボイシングを追加する。
4. **外部キー対応 3 バンド `multiband-compressor` Worklet・アナログ `stereo-phaser` Worklet・双方向 `dynamic-eq`（`M16-4`）**: Track / Group / Aux / Master 全対応の AudioWorklet 版 **`multiband-compressor`**（位相整合 Linkwitz-Riley 3 帯域分割＋**2 入力外部キー `sidechainSourceId` による帯域別ダッキング**）と、多段双線形オールパス＋直交 LFO **`stereo-phaser`** を新設し、あわせて `dynamic-eq` に上向き動的ブースト `maxBoostDb` を後方互換で追加する。
5. **配信／放送ラウドネス規格テレメトリ＆プロファイル・ブラウザ Live DSP UI ＆ 52 小節変拍子ハイブリッド実曲「Astral Convergence」（`M16-5`）**: BS.1770-4 の 400 ms `momentaryMaxLufs` と主要配信・放送規格（Spotify / Apple Music / YouTube / EBU R128 / Club）のラウドネスペナルティ＆True-Peak 合否を返す `audio_analyze_mix({ includeDelivery: true })`、および `audio_auto_master({ profile })` を導入。ブラウザ Live DSP UI 統合と 52 小節・3 拍子遷移（`4/4` → `3/4` → `7/8` → `4/4`）実曲 `tools/native/astral-convergence.mjs`（`npm run demo:astral`）で全機能を実機証明する。

`main`（M15 統合済み `0a3a22c` 以降）を起点に、**M16-1 → M16-2 → M16-3 → M16-4 → M16-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 228 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。C++ CLAP ホスト（`tools/native/*.cpp`）の再ビルドを要する変更は行わず、既存の CLAP Host v9 バイナリ上で全機能を完結させること。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。スキーマを変更する場合は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワードのみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。また `src/audio/analysis/loudness.js` の `truePeakPhases` および `LoudnessMeter` は AudioWorklet Blob への `.toString()` 直列化に使われるため、必ず標準の `function` / `class` 宣言を維持し外部モジュール参照を関数本体内に持ち込まないこと。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、`.clap` パス、`pluginId`、`bindings.native` は `MuseProject IR v2` に一切保存しない。また `.musepack.zip` 内には `data:` Base64 埋め込み音声を一切残さない。
- **客観診断と編集の分離**: `audio_analyze_mix`、`harmony_analyze`、既定の `audio_detect_tempo`、および `dryRun: true` 指定時の `audio_detect_tempo` / `audio_separate_stems` / `audio_slice` / `audio_to_midi` / `harmony_plan` / `audio_pitch_correct` は完全に非破壊の読み取り専用動作とし、一時アセット登録・プロジェクト状態・Undo 履歴を一切変更しない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M16-1 — 音声テンポ・拍グリッド・ダウンビート＆拍子検出** | `src/audio/analysis/tempo.js`、MCP `audio_detect_tempo`（読取専用＆1-Undo 同期／頭出しワープ配置）、既存音声ツールの `autoDetectBpm`。 | 未知リズム音源の BPM（`±0.5 BPM` 以内）・1 小節目頭・`4/4` vs `3/4` 拍子が正確に検出され、1-Undo 頭出しワープ配置が動作する。 |
| **M16-2 — 位相整合 COLA STFT ステム分離（`audio_separate_stems`）** | `src/audio/dsp/stem-separate.js`（2/3/4 ステム HPSS + 低域 + M/S ソフト Wiener マスク）、1-Undo `audio_separate_stems`。 | 分離全ステムの単純加算が原音と **SNR `>= 45 dB`** で再構成一致し、24-bit WAV `muse-asset://` トラック群として 1-Undo 配置＆Musepack 保存できる。 |
| **M16-3 — ダイアトニック動機変奏・対位法変換＆オーケストラ表現** | `src/core/motif.js`、`clip_transform`（`diatonicSteps`, `invert`, `retrograde`, `timeScale`, `octaveDoubling`）、`clip_generate`（`motif_develop`, `ostinato`, `quartal`/`spread`）。 | 転調・変拍子を跨ぐダイアトニックハモリ・反行・逆行・モチーフ変奏が `avoid_b9 === 0` で 1-Undo 生成される。 |
| **M16-4 — 外部キー 3 バンド `multiband-compressor`・`stereo-phaser`・双方向 `dynamic-eq`** | `src/audio/dsp/multiband-compressor.js`（2 入力外部キー対応）、`src/audio/dsp/stereo-phaser.js`、`dynamic-eq` の `maxBoostDb`。 | 外部キーの該当帯域のみがダッキングされ（キー無音時単位通過）、`stereo-phaser` と動的ブースト `dynamic-eq` が全バスで動作する。 |
| **M16-5 — 配信ラウドネス規格・Live DSP UI ＆ 52 小節実曲「Astral Convergence」** | `audio_analyze_mix({ includeDelivery })`、`audio_auto_master({ profile })`、ブラウザ Live DSP UI、52 小節実曲 `astral-convergence.mjs`。 | 全テストスイートがパスし、52 小節・3 拍子遷移実曲「Astral Convergence」が Spotify/YouTube 配信規格準拠＆Musepack 再読込一致で完走する。 |

---

## Issue M16-1: 音声テンポ・拍グリッド・ダウンビート＆拍子検出＋自動ワープ整列（`audio_detect_tempo` ＆ `autoDetectBpm`）

### 概要
未知のローカル WAV/FLAC またはセッション `assetId` から BPM・拍位置列・1 小節目頭オフセット・拍子（`4/4` / `3/4`）を高精度検出し、必要に応じてプロジェクトテンポ反映や先頭無音／ピックアップを頭出しトリムしたワープ配置まで 1-Undo で行える **`audio_detect_tempo`** を実装してください。

### やること
1. **DOM 非依存テンポ・ビートグリッド・ダウンビート解析器（`src/audio/analysis/tempo.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存）で `detectAudioTempo(channels, sampleRate, { minBpm = 60, maxBpm = 200, preferredBpm = 120 } = {})` を実装する：
     - バリデーション：`!(minBpm >= 30 && maxBpm <= 320 && maxBpm > minBpm && preferredBpm >= 30 && preferredBpm <= 300 && sampleRate > 0)` は `RangeError`。無音または極短（`< 0.5s`）の入力は明快なエラーを投げる。
     - **3 帯域オンセット新規性曲線（Novelty Curve）**:
       - `mono(channels)`（`src/audio/analysis/pitch.js` の逆相保護モノラル化を再利用）に対し、ホップ長 `hop = Math.max(1, Math.round(sampleRate * 0.005))`（約 `5 ms`、フレームレート `fps = sampleRate / hop`）で低域（`35..160 Hz`、重み `1.35`）・中域（`160..2500 Hz`、重み `1.0`）・高域（`2500..Math.min(12000, sampleRate * 0.45) Hz`、重み `0.75`）の短時間エネルギー $E_b[t]$ を計算し、対数圧縮差分 $\max(0, \ln(1 + 1000 E_b[t]) - \ln(1 + 1000 E_b[t - 1]))$ の重み付き和からローカル移動平均を差し引いて正規化した新規性曲線 `novelty[t]`（およびダウンビート判定用の低域新規性曲線 `lowNovelty[t]`）を得る。
     - **倍音櫛形自己相関による BPM 推定**:
       - ラグ範囲 `[lagMin, lagMax]`（`lagMin = Math.max(2, Math.floor(fps * 60 / maxBpm))`, `lagMax = Math.ceil(fps * 60 / minBpm)`）の各整数ラグ $L$ について正規化自己相関 $R(L)$ を計算する。
       - テンポ倍音構造（$R(L) + 0.5 R(2L) + 0.35 \max(R(\lfloor L/2 \rfloor), R(\lceil L/2 \rceil)) + 0.2 R(3L)$、範囲内ラグのみ評価）に、オクターブ誤判定を防ぐ緩やかな対数ガウス重み $\exp(-0.5 (\log_2(\text{bpm}(L) / \text{preferredBpm}) / 0.65)^2)$ を掛けた櫛形スコアから最良ピークラグ $L^*$ を選び、前後の自己相関値 $R(L^* - 1), R(L^*), R(L^* + 1)$ の 3 点放物線補間でサブフレーム周期 $L_{\text{hat}}$ と推定 `bpm = Math.round((60 * fps / L_hat) * 100) / 100` を求める（あわせて `halfTimeBpm = Math.round(bpm * 50) / 100`、`doubleTimeBpm = Math.round(bpm * 200) / 100`、`confidence` `0..1` を算出）。
     - **動的計画法（DP）ビート追跡 ＆ ダウンビート／拍子推定**:
       - 期待拍間隔 $P = 60 \cdot \text{fps} / \text{bpm}$ を用い、Ellis 型 DP ビートトラッキング（累積スコア $C[t] = \text{novelty}[t] + \max_{\delta} (C[t - \delta] - \alpha (\ln(\delta / P))^2)$、$\delta \in [\lfloor 0.65 P \rfloor, \lceil 1.45 P \rceil]$）をバックトラックして拍フレーム列と秒単位の `beatsSec`、`firstBeatSec = beatsSec[0] ?? 0`、および連続拍間隔の変動係数から `tempoStability`（`0..1`、一定クリック音源で `> 0.9`）を求める。
       - 検出された拍列 `beatsSec`（4 拍以上ある場合）上で、各拍位置の `1.4 * lowNovelty + novelty` アクセント強度を用い、周期 `4`（位相 `0..3`）と周期 `3`（位相 `0..2`）の位相別平均アクセントコントラストを比較する。3 拍周期の頭拍集中度が 4 拍周期を明確に上回る場合（目安：`score3 > score4 * 1.15`）は `meter = [3, 4]`、それ以外は既定の `meter = [4, 4]` とし、最大アクセント位相に対応する最初の拍を `firstDownbeatSec`、小節頭列を `downbeatsSec` として返す。
2. **MCP ツール `audio_detect_tempo` ＆ 既存ツールの `autoDetectBpm` 連携（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - **`audio_detect_tempo`** を `toolSchemas`（`anyOf: [{ required: ['path'] }, { required: ['assetId'] }]`）および `clapToolSchemas`（`assetId` と `alignClip` を除外した `required: ['path']` スキーマ）に追加する（`tests/mcp-closed-loop.test.mjs` 更新）：
     - 引数：`path?`: `string`, `assetId?`: `string`, `minBpm?`: `30..300`, `maxBpm?`: `40..320`, `preferredBpm?`: `30..300`, `applyToTransport?`: `boolean`（既定 `false`）, `applyMeter?`: `boolean`（既定 `false`）, `alignClip?`: `{ trackId: string, startBar?: bar, beat?: number, durationBeats?: positive, alignToDownbeat?: boolean, mode?: 'replace_range' | 'merge' }`, `dryRun?`: `boolean`（既定 `false`）。
     - `dryRun === true` または `(!applyToTransport && !alignClip)` のときは**完全に非破壊の読み取り専用**とし、`{ sampleRate, durationSec, bpm, confidence, halfTimeBpm, doubleTimeBpm, meter, firstBeatSec, firstDownbeatSec, beatCount: beatsSec.length, beatsSec, downbeatsSec, tempoStability }` を返す。
     - 編集適用時（`!dryRun && (applyToTransport || alignClip)`）は **単一 Undo トランザクション（`applyBatch`）** で：
       1. `applyToTransport: true` なら `setArrangementStructure({ initialBpm: bpm, ...(applyMeter && { initialTimeSignature: meter }) })` を実行。
       2. `alignClip` 指定時（対象 `trackId` が存在しない場合、新規 `kind: 'audio'` トラックを同一バッチで自動作成してもよいし既存 `audio` トラックへ配置してもよい；既存トラックなら `kind === 'audio'` を検証、未存在 ID なら新規 `kind: 'audio'` トラックとして自動追加すると非常に使いやすい）は、`audioOffsetSec = alignClip.alignToDownbeat === false ? firstBeatSec : firstDownbeatSec`、`sourceBpm = bpm`、`warp = true` で `writeAudioClip` を実行し、配置結果 `clip` と必要に応じた `#assetPaths` 登録を行う。
   - **既存音声ツールの `autoDetectBpm` オプション**:
     - `audio_clip_write`、`audio_to_midi`、`audio_slice`、`harmony_plan` の入力スキーマにオプショナルな `autoDetectBpm: boolean` を追加し、`sourceBpm === undefined && autoDetectBpm === true` の場合はデコードした PCM（`audio_clip_write` で `path` または `assetId` から解決）に対して `detectAudioTempo` を呼び出し、推定 `bpm` を `sourceBpm` として自動使用する。
3. **テストの追加**
   - 新規 `tests/tempo-detect.test.mjs`（`package.json` の `test:unit` および `test` に追加）：
     - `96 BPM (4/4)` および先頭 `0.38s` の無音オフセットを持つ `128 BPM (4/4)` 合成ドラムループ（Kick 頭拍＋Hat 拍刻み）に対し、`audio_detect_tempo({ path, dryRun: true })` が `|bpm - target| <= 0.5`、`|firstDownbeatSec - 0.38| <= 0.025`、`meter: [4, 4]`、`tempoStability > 0.9` を返し、セッションが無変更であること。
     - `108 BPM (3/4)` ワルツアクセント（Kick - Hat - Hat）音源に対し、`meter: [3, 4]` と `|bpm - 108| <= 0.6` を検出すること。
     - `audio_detect_tempo({ path, applyToTransport: true, alignClip: { trackId: 'loop', startBar: 1 } })` が 1-Undo でトランスポート BPM 更新とダウンビート頭出しワープオーディオクリップ配置を行い、Undo 1 回で完全に元に戻ること。

### 受け入れ条件
- [ ] `audio_detect_tempo`（`4/4`・`3/4`・先頭オフセット付き音源・非破壊読取・1-Undo 頭出しワープ配置）および `autoDetectBpm` がすべてパスする。

---

## Issue M16-2: 位相整合 STFT ステム分離／リミックス分解エンジン（`audio_separate_stems`）

### 概要
完全再構成 COLA STFT / ISTFT とソフト Wiener マスク（HPSS ＋ 低域分割 ＋ M/S 空間コヒーレンス分割）を用いて任意のミックス音声を位相キャンセリングなしに `2` / `3` / `4` ステムへ分離し、ポータブルな `muse-asset://` オーディオトラック群として 1-Undo 配置できる **`audio_separate_stems`** を実装してください。

### やること
1. **DOM 非依存・完全再構成 COLA STFT ステム分離エンジン（`src/audio/dsp/stem-separate.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存、`createRealFft` を `../analysis/spectrum.js` から相対 `.js` import）で `separateAudioStems(channels, sampleRate, { mode = '3stem', bassCutoffHz = 170, harmonicKernel = 17, percussiveKernel = 17 } = {})` を実装する：
     - バリデーション：`['2stem_hpss', '3stem', '4stem_spatial'].includes(mode)`、`bassCutoffHz` が `60..350`、奇数カーネル長 `3..33`、および空でない 1〜2 チャンネル入力を検証する。
     - **完全再構成 COLA 正弦窓 STFT / ISTFT**:
       - FFT 長 `N = sampleRate >= 32000 ? 2048 : 1024`、ホップ長 `H = N / 2`、分析・合成共通の正弦窓 $w[n] = \sin(\frac{\pi (n + 0.5)}{N})$ を用いる。任意のサンプル位置で隣接窓の 2 乗和 $w[n]^2 + w[n + H]^2 = \sin^2\theta + \cos^2\theta \equiv 1$ が厳密成立するため、両端を `-H` からゼロパディングして順変換（実数 FFT）→ 複素スペクトル乗算 → 共役対称逆変換（`createRealFft` で虚部符号反転または `(Im, Re)` 入替による $1/N$ スケーリング IFFT）→ 合成窓 $w[n]$ を掛けて重畳加算すると、マスク `1.0` のとき元の `Float32Array` が浮動小数点精度（誤差 `< 1e-6`）で完全復元される。
     - **HPSS ＋ 周波数／空間ソフト Wiener マスク生成**:
       - フレーム $t$・周波数ビン $f \in [0, N/2]$ ごとにチャンネル平均パワーから振幅スペクトログラム $A[t][f] = \sqrt{\frac{1}{C}\sum_c |X_c(t, f)|^2}$ を作る。
       - 時間軸方向の中央値フィルタ（幅 `harmonicKernel` フレーム、端はクランプ）で倍音持続推定 $H[t][f]$ を、周波数軸方向の中央値フィルタ（幅 `percussiveKernel` ビン、端はクランプ）で打楽器過渡推定 $P[t][f]$ を求める。
       - 2 乗ソフト Wiener マスク：
         $$M_{\text{drums}}(t, f) = \frac{P[t][f]^2}{H[t][f]^2 + P[t][f]^2 + 10^{-20}}, \quad M_{\text{tonal}}(t, f) = 1 - M_{\text{drums}}(t, f)$$
       - `mode === '2stem_hpss'`: ステム定義は `[['harmonic', 'chords', 'Harmonic', M_tonal], ['drums', 'rhythm_drums', 'Drums', M_drums]]`。
       - `mode === '3stem'`: 周波数 $f_{\text{Hz}} = f \cdot \text{sampleRate} / N$ に対し、`[0.75 * bassCutoffHz, 1.3 * bassCutoffHz]` で `1 → 0` へ滑らかに遷移する $\cos^2$ ローパス重み $B(f)$ を定義し、$M_{\text{bass}} = M_{\text{tonal}} \cdot B(f)$、$M_{\text{harmonic}} = M_{\text{tonal}} \cdot (1 - B(f))$ とする（`['bass', 'drums', 'harmonic']`）。
       - `mode === '4stem_spatial'`: さらに上域 $M_{\text{upper}} = M_{\text{tonal}} \cdot (1 - B(f))$ を分割する。ステレオ入力（`channels.length === 2`）時は各ビンの複素 Mid $X_M = (X_L + X_R)/2$ と Side $X_S = (X_L - X_R)/2$ およびリード音域窓 $V(f)$（`180..4500 Hz` で `1`、外側で緩やかに減衰）からセンター集中度 $C(t, f) = V(f) \cdot \frac{|X_M|^2}{|X_M|^2 + 1.5 |X_S|^2 + 10^{-20}}$ を求め（モノ入力時は $V(f) \cdot 0.5$）、$M_{\text{lead}} = M_{\text{upper}} \cdot C(t, f)$、$M_{\text{harmonic}} = M_{\text{upper}} \cdot (1 - C(t, f))$ とする（`['bass', 'drums', 'lead', 'harmonic']`）。
       - **不変条件**: すべてのモード・すべての $(t, f)$ ビンで各ステムの実数非負マスクの総和が厳密に `1.0` であるため、同一複素スペクトル $X_c(t, f)$ に掛けて ISTFT した全ステム波形をサンプルごとに足し合わせると原音に完全一致する。
     - 各ステムについて `rmsDbfs`、`samplePeakDbfs`、および全ステム総エネルギーに対する `energySharePct`（合計 `100%`）を計算して `{ stems: [{ key, role, label, channels, rmsDbfs, samplePeakDbfs, energySharePct }] }` を返す。
2. **MCP ツール `audio_separate_stems`（`mcp/session-store.mjs`, `mcp/audio-files.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - Node 側（`mcp/audio-files.mjs` または `src/audio/render-engine.js` の純粋 `encodeWav` 互換ヘルパ）で `channels`（`Float32Array[]`）と `sampleRate` から標準 24-bit リトルエンディアン RIFF WAV バイト列を生成する純粋関数を用意する。
   - **`audio_separate_stems`** を `toolSchemas` に追加する（タイムラインオーディオ生成ツールのため `clapToolSchemas` には含めない。これによりツール総数は Web/Hybrid **34 件**、CLAP **26 件** となる。`tests/mcp-closed-loop.test.mjs` を更新）：
     - 引数：`path?`: `string`, `assetId?`: `string`（`anyOf: [{ required: ['path'] }, { required: ['assetId'] }]`）, `mode`: `'2stem_hpss' | '3stem' | '4stem_spatial'`（既定 `'3stem'`）, `bassCutoffHz`: `60..350`（既定 `170`）, `startBar`: `bar`（既定 `1`）, `outputBusId?`: `string`, `muteSourceTrackId?`: `string`, `namePrefix?`: `string`, `dryRun`: `boolean`（既定 `false`）。
     - `dryRun: true` のときは一時 WAV 書出もセッション変更も行わず、`{ sampleRate, durationSec, mode, stems: stems.map(({ channels: _, ...meta }) => meta) }` を返す。
     - 通常実行時は：
       1. セッション一時ディレクトリ（`this.#dir ??= await tempAssets()`）に各ステムの 24-bit WAV を書き出して `inspectAudio` で SHA-256 `muse-asset://<sha256>.wav` アセット情報を生成する（エラー時は書き出した一時 WAV をクリーンアップ）。
       2. セッションが変更されていないことを確認した上で、**単一 Undo トランザクション（`applyBatch`）** により各ステムの新規 `kind: 'audio'` トラック作成（`role`: `'bass' | 'rhythm_drums' | 'lead' | 'chords'`、`name`: `${prefix} ${label}`、任意の `outputBusId`）＋ `writeAudioClip`（`startBar`、元音声長が曲末を超える場合は曲末残り Tick に安全クランプ）＋ `muteSourceTrackId` 指定時の `setChannelStrip({ trackId: muteSourceTrackId, mute: true })` を一括適用し、`#assetPaths` に登録して `{ sampleRate, durationSec, mode, stems: [{ key, role, trackId, clipId, assetId, rmsDbfs, samplePeakDbfs, energySharePct }] }` を返す。
3. **テストの追加**
   - 新規 `tests/stem-separate.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `55 Hz` 持続サブベース＋広帯域インパルス／ノイズバースト打楽器＋ワイドステレオ `440/554/659 Hz` 持続コード＋センター `880 Hz` リードを合成したステレオミックスに対し、`2stem_hpss` / `3stem` / `4stem_spatial` のいずれでも **全分離ステムのサンプル和と原音の再構成 SNR が `45 dB` 以上**（実際には `> 60 dB`）であり、かつ `bass` ステムに `55 Hz` エネルギーの大部分、`drums` ステムに過渡ピーク、`lead` ステムにセンター成分が分離されること。
     - `audio_separate_stems({ dryRun: true })` が無変更であること、通常実行が 3 本の `muse-asset://` オーディオトラック作成＋元トラックミュートを **1 Undo** で行い、`.musepack.zip` 保存→新規セッション再読込・ヘッドレスレンダリングが正常動作すること。

### 受け入れ条件
- [ ] `separateAudioStems` の加法完全再構成（SNR `>= 45 dB`）および 1-Undo `audio_separate_stems`（`2stem_hpss` / `3stem` / `4stem_spatial` / `dryRun` / Musepack 互換）がすべてパスする。

---

## Issue M16-3: ダイアトニック動機変奏・対位法変換＆オーケストラ・ボイシング（`src/core/motif.js`）

### 概要
`clip_transform` にスケール＆転調＆和声追従の音楽理論変換（ダイアトニック度数ハモリ・反行・逆行・リズム拡大縮小・オクターブ重ね）を追加し、`clip_generate` に参照モチーフ変奏 **`motif_develop`**・映画音楽的 **`ostinato`**・**`quartal` / `spread`** ボイシングを追加してください。

### やること
1. **純粋コア対位法・モチーフ変換モジュール（`src/core/motif.js`, `src/core/commands.js`, `mcp/tools/schemas.mjs`）**
   - Layer 1 純粋 JS モジュール `src/core/motif.js` を新設し、`clip_transform`（`transformClips`）に以下のオプショナル引数を追加する（既存引数 `transposeSemitones`, `velocityScale`, `velocityOffset`, `quantizeGridBeats`, `quantizeStrength`, `targetStartBar`, `repeatCount`, `mode` の動作は 100% 維持）：
     - `diatonicSteps?: integer`（`minimum: -14, maximum: 14`）:
       - 各ノートの配置先絶対 Tick における有効キー `keyAtTick(project, tick)` の構成音列（オクターブ展開した MIDI ピッチ昇順配列；`scale === 'off'` 時は半音列）上で、元ピッチの最近傍スケール位置から `diatonicSteps` 度数だけシフトする（例：`+2` で 3 度上のダイアトニックハモリ、`-5` で 6 度下のハモリ）。`targetStartBar` 複製先が転調後の小節にある場合は複製先のキーに自動適応させる。
     - `avoidClashes?: boolean`（`diatonicSteps` 指定時は既定 `true`、それ以外は既定 `false`）:
       - 有効時、変換後ノート（長さ `>= 120 ticks`）が配置先時刻の `activeChordsInRange` コード構成音に対して短 9 度（`classes.includes(pc(pitch - 1))`）衝突を起こす場合、同方向の隣接スケール音／コード構成音（`±1` または `±2` 半音のうち `avoid_b9` にならずスケール内に収まる最近傍ピッチ）へ自動解決する。
     - `invert?: boolean`, `invertPivotMidi?: integer`（`0..127`）, `snapToScale?: boolean`:
       - `invert: true` のとき、`pivot = invertPivotMidi ?? medianPitch` を軸に `2 * pivot - pitch` へ上下反転し、`snapToScale: true`（または `diatonicSteps !== undefined`）のときは配置先ローカルスケール音へ丸める。
     - `retrograde?: boolean`:
       - `true` のとき、対象区間幅 `span = end - start` 内で各ノートの相対位置を `newRelTick = Math.max(0, span - (relTick + note.duration))` に鏡像反転して Tick 昇順ソートする。
     - `timeScale?: number`（`minimum: 0.25, maximum: 4`）:
       - 区間先頭からの相対開始 Tick と `duration` を `Math.round(... * timeScale)` 倍（最小 `duration: 1`、配置先終端／曲末を超えない範囲にクロップ）に拡大・縮小する。
     - `octaveDoubling?: integer`（`minimum: -2, maximum: 2`）:
       - `0` 以外のとき、変換後ノート列に加えて `pitch + 12 * octaveDoubling`（`0..127` 範囲内のみ、`velocity: Math.max(1, Math.min(127, Math.round(note.velocity * 0.82)))`、同一 `tick`・同一 `pitch` 重複除外）をマージする。
2. **`clip_generate` のモチーフ展開・オスティナート・広域ボイシング拡張（`src/core/motif.js`, `src/core/harmony.js`, `mcp/tools/schemas.mjs`）**
   - `clip_generate` のスキーマを拡張する：
     - `pattern`: `choice('chords', 'arpeggio', 'bassline', 'drums', 'melody', 'countermelody', 'motif_develop', 'ostinato')`
     - `voicing`: `choice('close', 'open', 'drop2', 'shell', 'quartal', 'spread')`
     - 追加オプション：`motifStartBar?: bar`, `motifEndBar?: bar`, `variation?: choice('sequence', 'call_response', 'embellish')`（既定 `'sequence'`）
   - **`voicing: 'quartal' | 'spread'`（`voiceChordProgression`）**:
     - `'quartal'`: ルート・4 度（または 3 度／7 度）・7 度・テンションを完全 4 度／増 4 度中心の間隔で積んだモダンジャズ／シネマティック配置を最小声部移動で選ぶ。
     - `'spread'`: 低域にルート（または指定 `bass`、`registerMidi - 12` 付近）、中域に 3 度＆ 7 度、上域に 5 度／テンションを `2〜2.5` オクターブ幅に広げたフルオーケストラ／パッド配置を生成する。
   - **`pattern: 'motif_develop'`**:
     - `referenceTrackId` 必須（存在しない場合または対象ソース区間にノートがない場合は明快なエラー）。`motifStartBar..motifEndBar` が省略された場合は `referenceTrackId` で最初にノートが存在する小節（1〜2 小節分）をソースモチーフ区間とする。
     - ソースモチーフ各ノートの「小節内正規化拍位置 $u \in [0, 1)$」「正規化長さ比」「ソース小節キー主音からのスケール度数オフセット」を抽出し、`startBar..endBar` の各小節（`4/4` → `3/4` → `7/8` 等の変拍子を含む）へ写像する：
       - `'sequence'`: 各小節のアクティブコード根音／ローカルスケール度数に沿ってモチーフを反復移高発展させる。
       - `'call_response'`: 奇数小節はモチーフ原型、偶数小節は反行／終止着地形の応答フレーズにする。
       - `'embellish'`: 後半小節で経過音・刺繍音分割を加えて密度を高める。
       - いずれもローカルスケール内かつ `avoid_b9` 衝突ゼロを保証する。
   - **`pattern: 'ostinato'`**:
     - `rateBeats`（既定 `0.5`＝8 分音符、または `0.25`＝16 分音符）刻みで、強拍／裏拍にコード根音（または `bass`）ペダルと上声コード構成音（5 度 → 3 度 → 7 度／テンション）を交互またはアルペジオペダル状に刻み、アクセントベロシティ抑揚と任意の `articulation`（例：`'staccato'`）を付与する。
3. **テストの追加**
   - 新規 `tests/motif-transform.test.mjs`（`test:unit` および `test` に追加）：
     - `C major`（1〜2 小節）→ `E minor` / `G lydian`（3〜4 小節）へ転調するプロジェクトで、リード旋律を `clip_transform({ diatonicSteps: 2, targetStartBar: 1, mode: 'replace_range' })` で別トラックへ 3 度ハモリ変換した際、`harmony_analyze` で `out_of_scale === 0` かつ `avoid_b9 === 0` となり、1-Undo で元に戻ること。
     - `invert`・`retrograde`（2 回適用で元のノート順序に復帰）・`timeScale: 0.5`・`octaveDoubling: 1` が正確に動作すること。
     - `4/4` 小節の 4 音モチーフから `clip_generate({ pattern: 'motif_develop', referenceTrackId, startBar: 2, endBar: 5, variation: 'call_response' })` が `3/4` および `7/8` 小節を跨いでスケール内・`avoid_b9 === 0` の変奏を生成し、`ostinato` および `voicing: 'quartal' | 'spread'` が期待音域・音数で出力されること。

### 受け入れ条件
- [ ] `clip_transform` のダイアトニック・対位法変換群および `clip_generate` の `motif_develop` / `ostinato` / `quartal` / `spread` が全バックエンド（`project_batch_edit` 含む）でパスする。

---

## Issue M16-4: 外部キー対応 3 バンド `multiband-compressor`・アナログ `stereo-phaser`・双方向 `dynamic-eq`

### 概要
2 入力外部キー（`sidechainSourceId`）による帯域別ダッキングにも対応した AudioWorklet 版 **`multiband-compressor`** と多段オールパス **`stereo-phaser`** を全ストリップ（Track / Group / Aux / Master）へ導入し、あわせて `dynamic-eq` に上向き動的ブースト `maxBoostDb` を追加してください。

### やること
1. **エフェクト定義＆バリデーション（`src/core/effect-params.js`）**
   - `effects` および `AUX_WEB_EFFECTS` に `'multiband-compressor'` と `'stereo-phaser'` を追加し（`transient-shaper` は引き続き Track/Group 専用を維持）、`SIDECHAINABLE_EFFECTS` に `'multiband-compressor'` を追加する：
     - `'multiband-compressor'`:
       - `lowCrossoverHz`: `[160, 40, 800]`
       - `highCrossoverHz`: `[2800, 800, 12000]`
       - `lowThresholdDb`: `[-20, -60, 0]`
       - `midThresholdDb`: `[-20, -60, 0]`
       - `highThresholdDb`: `[-22, -60, 0]`
       - `ratio`: `[3, 1, 20]`
       - `attackMs`: `[10, 0.2, 100]`
       - `releaseMs`: `[120, 10, 1000]`
       - `lowGainDb`: `[0, -18, 18]`
       - `midGainDb`: `[0, -18, 18]`
       - `highGainDb`: `[0, -18, 18]`
       - `mixPct`: `[100, 0, 100]`
       - ※ `normalizeEffectParams` で `(params.lowCrossoverHz ?? 160) >= (params.highCrossoverHz ?? 2800)` のときは明快なエラーを投げる。
     - `'stereo-phaser'`:
       - `stages`: `[6, 2, 12]`
       - `rateHz`: `[0.4, 0.02, 8]`
       - `depthPct`: `[75, 0, 100]`
       - `centerHz`: `[900, 100, 6000]`
       - `feedbackPct`: `[40, -90, 90]`
       - `stereoPhaseDeg`: `[90, 0, 180]`
       - `mixPct`: `[50, 0, 100]`
     - `'dynamic-eq'`（後方互換拡張）:
       - 既存の 6 パラメータ（`frequencyHz`, `q`, `thresholdDb`, `maxCutDb`, `attackMs`, `releaseMs`）に加えて **`maxBoostDb: [0, 0, 18]`** を追加する。
2. **AudioWorklet DSP 実装（`src/audio/dsp/multiband-compressor.js`, `src/audio/dsp/stereo-phaser.js`, `src/audio/dsp/dynamic-eq.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `src/audio/dsp/multiband-compressor.js`（`createMultibandCompressor(sampleRate, params, { externalSidechain = false } = {})`）:
     - **位相整合 3 帯域 Linkwitz-Riley 分割**: `stereo-imager.js` と同じ 2 次 Linkwitz-Riley（または 1 次オールパス整合付き 2 次 Butterworth LP+HP ペア：`LP2 + HP2` の和が全域通過となる位相特性を `highCrossoverHz` 側オールパスで低域にも揃える構成）により、`ratio === 1` かつ `lowGainDb === midGainDb === highGainDb === 0` のとき全周波数帯域でフラットな単位ゲイン再構成（振幅誤差 `< 0.05 dB`）を満たす。
     - `externalSidechain === false` 時は `input` の 3 帯域分割信号から、`externalSidechain === true` 時は第 2 入力 `sidechain` を別の独立した 3 帯域クロスオーバー状態に通した分割信号から、帯域ごとのステレオリンクピーク／RMS レベルを検出し、ソフトニーまたはハードニー下向き圧縮ゲイン（`attackMs` / `releaseMs` スムージング）＋各バンドメイクアップ `10 ** (bandGainDb / 20)` を入力 3 帯域に掛けて合算し、`mixPct` でドライ信号と並列ブレンドする。
     - `externalSidechain === true` で `sidechain` が無音／未接続のときは全帯域の圧縮減衰量を `0 dB`（メイクアップゲインのみ適用）とし、**絶対に `input` 自己検出へフォールバックしない**。また `mixPct === 0` 時は完全バイパスとする。
   - `src/audio/dsp/stereo-phaser.js`（`createStereoPhaser(sampleRate, params)`）:
     - 段数 `stageCount = Math.max(2, Math.min(12, Math.round(params.stages / 2) * 2))`（偶数段 `2..12`）。
     - L/R で位相差 `stereoPhaseDeg * Math.PI / 180` を持つサイン LFO により、スイープ角周波数 $\omega_c = 2\pi \cdot \text{clamp}(\text{centerHz} \cdot 2^{2.0 \cdot (\text{depthPct}/100) \cdot \text{lfo}}, 40, 0.42 \cdot \text{sampleRate}) / \text{sampleRate}$ と 1 次オールパス係数 $a = \frac{\tan(\omega_c / 2) - 1}{\tan(\omega_c / 2) + 1}$ を更新し、`stageCount` 段の縦続オールパス（前サンプル出力からの `Math.tanh` 保護付き `feedbackPct / 100` 帰還込み）を通したウェット信号を `mixPct / 100` でドライとブレンドする（`mixPct === 0` 時は完全バイパス）。
   - `src/audio/dsp/dynamic-eq.js`:
     - `params.maxBoostDb > 0` が指定された場合は上向き動的ブーストモード（検出エンベロープが `thresholdDb` を超えた分だけ最大 `+maxBoostDb` までの RBJ ピーキングブースト `gain = 10 ** (+boost / 40)` を適用；`externalSidechain && !previousBoost` 時は無加工通過）として動作し、`!params.maxBoostDb`（既定 `0`）のときは従来の `maxCutDb` 下向きカットと **1 ビットも違わない同一演算** を維持する。
   - `route-effects.worklet.js`: `processors` に `'multiband-compressor': createMultibandCompressor`, `'stereo-phaser': createStereoPhaser` を登録し、`"fx:<id>:<param>"` オートメーションに対応する。
3. **テストの追加**
   - `tests/route-effects.test.mjs` & `tests/headless-render.test.mjs`:
     - `multiband-compressor` が `ratio: 1`（または `mixPct: 0`）で低・中・高域すべてフラットに再構成し、外部キー（`externalSidechain: true`）に `80 Hz` サブキック信号を入れたとき入力の `80 Hz` 低域成分のみが `4 dB` 以上減衰して `2000 Hz` 中高域成分は `±0.25 dB` 以内で無減衰維持され、キー無音時は低域も無減衰通過し、`lowCrossoverHz >= highCrossoverHz` が拒否されること。
     - `stereo-phaser` が `mixPct: 0` で完全バイパスとなり、`stereoPhaseDeg: 90, mixPct: 50` でモノラル広帯域入力から時間変動するノッチとステレオ Side エネルギー（位相相関 `< 0.98`）を DC オフセットなしで生成すること。
     - `dynamic-eq` で `maxBoostDb: 0` が従来出力と完全一致し、`maxBoostDb: 6`（自己検出および外部キー）が対象周波数帯域のみを動的にブーストすること。

### 受け入れ条件
- [ ] 外部キー対応 3 バンド `multiband-compressor`、`stereo-phaser`、および `dynamic-eq` の `maxBoostDb` が単体・ヘッドレス実音テストともにパスする。

---

## Issue M16-5: 配信／放送ラウドネス規格テレメトリ＆プロファイル・ブラウザ Live DSP UI ＆ 52 小節実曲「Astral Convergence」

### 概要
`audio_analyze_mix({ includeDelivery: true })` による BS.1770-4 `momentaryMaxLufs` ＆主要配信／放送規格適合テレメトリと `audio_auto_master({ profile })` を導入し、ブラウザ Live DSP UI 統合および Milestone 16 の全機能を結集した **52 小節・3 拍子遷移のハイブリッド実曲「Astral Convergence」** を構築・実機検証してください。

### やること
1. **配信／放送ラウドネス規格テレメトリ ＆ マスタリングプロファイル（`src/audio/analysis/loudness.js`, `src/audio/analysis/report.js`, `mcp/auto-master.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `loudness.js`:
     - `LoudnessMeter`（Worklet 直列化互換のため標準 `class` 宣言厳守）のコンストラクタに `this.momentaryMax = -Infinity;` を追加し、`finishHop()` で 400 ms ブロックラウドネス `var loudness = this.lufs(block);` を計算した直後に（`-70 LUFS` ゲート判定の前後どちらでも一貫して；無音時は `-Infinity` を保つため `if (Number.isFinite(loudness))` で）`this.momentaryMax = Math.max(this.momentaryMax, loudness);` を記録する。
   - `report.js` & `schemas.mjs`:
     - **重要（既存テスト保護）**: `measureObjectiveAudioMetrics` および `includeDelivery` 省略／`false` 時の `buildMixAnalysisReport` 返却オブジェクト（`report` および `report.master` のキー集合）は **1 キーも変更しない**（`tests/spectrum-report.test.mjs` の `assert.deepEqual` を 100% 維持する）。
     - `audio_analyze_mix`（`toolSchemas` および `clapToolSchemas` の両方）と `buildMixAnalysisReport`（および Web/CLAP 解析経路）にオプショナルな `includeDelivery?: boolean`（既定 `false`）を追加する。
     - `includeDelivery === true` のとき、トップレベルに `delivery` オブジェクトを付与する：
       - `momentaryMaxLufs`: 400 ms 最大モメンタリ LUFS（無音時は `-Infinity`、JSON 直列化時は `null`）
       - `shortTermMaxLufs`, `integratedLufs`, `truePeakDbtp`, `lraLu`
       - `targets`: 以下の 5 規格それぞれの適合判定 `{ targetLufs, maxTruePeakDbtp, deltaLu, penaltyDb, truePeakPass, compliant }`:
         - `spotify`: `targetLufs: -14, maxTruePeakDbtp: -1`
         - `apple_music`: `targetLufs: -16, maxTruePeakDbtp: -1`
         - `youtube`: `targetLufs: -14, maxTruePeakDbtp: -1`
         - `ebu_r128`: `targetLufs: -23, maxTruePeakDbtp: -1`
         - `club_loud`: `targetLufs: -9.5, maxTruePeakDbtp: -0.8`
         - ※ `Number.isFinite(integratedLufs)` のとき、`deltaLu = integratedLufs - targetLufs`、`penaltyDb = Math.min(0, targetLufs - integratedLufs)`（配信側で下げられる量、`0` 以下）、`truePeakPass = truePeakDbtp <= maxTruePeakDbtp + 0.05`、`compliant = truePeakPass && Math.abs(deltaLu) <= (key === 'club_loud' ? 1.2 : 1.0)`（無音時は `compliant: false`）。
   - `auto-master.mjs` & `schemas.mjs`:
     - `audio_auto_master` にオプショナルな `profile?: 'streaming' | 'apple_music' | 'ebu_r128' | 'club_loud' | 'dynamic_film'` を追加する。
     - プロファイル既定値（呼び出し側で明示指定された個別引数 `targetLufs`, `ceilingDbtp`, `glueMultiband`, `warmthPct`, `sideHighpassHz` があれば必ず明示引数を優先する）：
       - `'streaming'`: `{ targetLufs: -14, ceilingDbtp: -1, glueMultiband: true, warmthPct: 18 }`
       - `'apple_music'`: `{ targetLufs: -16, ceilingDbtp: -1, glueMultiband: false }`
       - `'ebu_r128'`: `{ targetLufs: -23, ceilingDbtp: -1, glueMultiband: false }`
       - `'club_loud'`: `{ targetLufs: -9.5, ceilingDbtp: -0.8, glueMultiband: true, warmthPct: 32, sideHighpassHz: 110 }`
       - `'dynamic_film'`: `{ targetLufs: -18, ceilingDbtp: -1.5, glueMultiband: false }`
     - 応答に解決後の `profile`（指定時）も含める。
2. **ブラウザ Live DSP UI ＆ M16 バッジ（`src/main.js`, `src/ui/project-v2.js`）**
   - `src/main.js`:
     - `ROUTE_EFFECT_LABELS` および `mountRouteTrackEffects` のレンジスライダー生成対象リストに `['multiband-compressor', 'マルチバンドコンプレッサー']` と `['stereo-phaser', 'ステレオフェイザー']` を追加し、再生中のリアルタイム Worklet パラメータ操作と IR v2 / `.musepack.zip` エクスポートに対応する。
     - `mountTimelineRouteBadges` に M16 バッジ（外部キー付き `multiband-compressor` 時は `Multiband SC`、通常時は `Multiband`、`stereo-phaser` 有効時は `Stereo Phaser`、`dynamic-eq` の `maxBoostDb > 0` 有効時は `Dynamic Boost`）を追加する。
3. **52 小節変拍子ハイブリッド実曲ショーケース「Astral Convergence」（`tools/native/astral-convergence.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:astral": "node tools/native/astral-convergence.mjs"` を追加する。
   - **52 小節・120→128 BPM 線形テンポランプ・2 回転調（`C minor` → 17 小節 `Eb lydian` → 39 小節 `C major`）・3 拍子遷移（`4/4` → 25–32 小節 `3/4` ワルツ間奏 → 33–38 小節 `7/8` 変拍子ビルド → 39–52 小節 `4/4` フィナーレ）・15 トラック以上** のフラッグシップ実曲「Astral Convergence」を MCP ツール群のみで構築する：
     - **`audio_detect_tempo` 実証**: リズム／パーカッションフレーズをバウンス（またはピックアップ付きフレーズを生成）して `audio_detect_tempo` を実行し、検出された BPM とダウンビート整合を検証・ワープ同期配置する。
     - **`audio_separate_stems({ mode: '3stem' })` 実証**: アンサンブルまたはリズム＋ベース＋和音のサブミックス区間を `track_bounce` した上で `audio_separate_stems({ assetId, mode: '3stem', startBar: ... })` で `bass` / `drums` / `harmonic` の 3 本の独立オーディオトラックへ位相整合分離し、分離された `harmonic` ステムに **`stereo-phaser`**、分離された `drums` ステムに **`gate-expander`** を挿してリミックステクスチャとして楽曲に織り込む。
     - **`motif_develop`・`ostinato`・`clip_transform({ diatonicSteps: 2 })` 実証**: 主題リードモチーフから `clip_generate({ pattern: 'motif_develop', variation: 'call_response' })` で `3/4` ワルツ＆ `7/8` ビルド区間の展開旋律を生成し、さらに `clip_transform({ diatonicSteps: 2, avoidClashes: true })` で転調追従のダイアトニック 3 度ツインハーモニーパートを構築、ストリングスに `pattern: 'ostinato'` およびブラス／パッドに `voicing: 'spread' | 'quartal'` を適用する。
     - **外部キー 3 バンド `multiband-compressor`・`stereo-phaser`・動的ブースト `dynamic-eq`・階層コンソール**:
       - ドラム（キック）トラックを `sidechainSourceId` とする **`multiband-compressor`** を `synths`（またはベース＋シンセ）グループに挿入して低域（`< 160 Hz`）のみをキックでタイトにダッキングしつつ上域の煌めきを維持し、`wasm-fm-keys` に `stereo-phaser`、リードに `dynamic-eq`（`maxBoostDb > 0`）を適用する。
       - Surge XT の `"synth:*"` パラメータ（`catalog_search_sounds` で探索）への LFO／ライザー `automation_write({ generator })`、階層サブグループ＆ Group-to-Aux `sends`（`Surge XT Effects.clap` リバーブ＆ダッキング `stereo-delay`）を組み合わせる。
     - **`audio_auto_mix({ autoMonoBass: true, autoDeEss: true })` → `audio_auto_master({ profile: 'streaming', warmthPct: 24 })` → `audio_analyze_mix({ includeSections: true, includeBarMetrics: true, includeStems: true, includeDelivery: true })`**:
       - `harmony_analyze` で `avoid_b9 === 0` を確認し、成果物一式（`.muse.json` + `.assets/`、**`.musepack.zip`**、`.wav`、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`［`stemMode: "buses", includeReturns: true`］、`-analysis.json`）を書き出す。
   - `tests/hybrid.test.mjs` & `tests/musepack-bounce.test.mjs` に統合テストを追加し、以下を検証する：
     - `Astral Convergence` の `.muse.json` / `.musepack.zip` ポータビリティ（ローカルパス・Base64・`.clap` パス・`pluginId` 一切なし）、`totalBars === 52`、`3/4` ＆ `7/8` 変拍子、分離された 3 ステムオーディオトラック、外部キー `multiband-compressor`、`stereo-phaser`、`dynamic-eq`（`maxBoostDb > 0`）の存在確認。
     - `report.bars.length === 52`、`master.findings` に `phase-cancellation` およびクリッピングが `0` 件、`harmony_analyze` の `avoid_b9` が `0` 件、Section Lift `>= 4.5 LU`、全体 **`-14.0 ± 0.4 LUFS`**、True Peak **`<= -0.95 dBTP`**、`report.delivery.targets.spotify.compliant === true` かつ `report.delivery.targets.youtube.compliant === true`、`Number.isFinite(report.delivery.momentaryMaxLufs)`。
     - 新規 `SessionStore` で `Astral-Convergence.musepack.zip` を `load` して再解析した際、LUFS 差 `< 0.05 LU` で完全再現され、ブラウザ `writeMusepack` ⇔ `readMusepack` でも M16 エフェクト設定＆分離ステムアセットが欠落しないこと。
4. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - MCP 全 34 ツール（CLAP 26 ツール）一覧、`audio_detect_tempo` ＆ `autoDetectBpm`、`audio_separate_stems`、`clip_transform` のダイアトニック・対位法変換、`clip_generate` の `motif_develop` / `ostinato` / `quartal` / `spread`、外部キー `multiband-compressor` ＆ `stereo-phaser` ＆ `dynamic-eq` `maxBoostDb`、`includeDelivery` ＆ `audio_auto_master({ profile })`、および `npm run demo:astral` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティおよび `tests/spectrum-report.test.mjs` の既存レポート契約が 100% 維持される。
