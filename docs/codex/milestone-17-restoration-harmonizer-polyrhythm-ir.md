# Milestone 17 — スペクトル音声レストア・フォルマント保持／多声ボーカルハーモナイザー・ユークリッドポリリズム＆トランジション・カスタム音響 IR 合成＆シマー／フランジャー DSP・セクション連動ダイナミックオートミックス＆56 小節実曲「Elysian Resonance」（M17-1 〜 M17-5）

## 目標

Milestone 16 で完成した音声テンポ・拍グリッド＆ダウンビート検出 `audio_detect_tempo`・位相整合 COLA STFT 2/3/4 ステム分離 `audio_separate_stems`（再構成 SNR > 150 dB）・ダイアトニック動機変奏 `motif.js`・外部キー 3 バンド `multiband-compressor` ＆ `stereo-phaser` ＆ 双方向 `dynamic-eq`・配信ラウドネス規格テレメトリ＆プロファイル（全 248 テスト）を基盤に、商用ポストプロダクション／ボーカル制作／空間音響設計／大編成ダイナミックミキシングを完結させる 5 大領域を実装する：

1. **スペクトル音声レストア＆テイク浄化エンジン（`audio_clean`）（`M17-1`）**: 外部録音やリサンプリング素材に含まれる DC オフセット・低域ランブル（ゼロ位相双方向 2 次 Butterworth HPF）・デジタルクリップ平坦部（3 次エルミート補間再構成）・局所クリック／ポップノイズ（2 階差分 MAD 外れ値補間）・定常ヒス／空調ノイズ（50% 正弦窓 COLA STFT ＋ 3×3 時間周波数平滑化ソフト Wiener スペクトルデノイズ）・頭末不要無音（コサイン・マイクロフェード付きトリム）を客観前後指標付きで診断・1-Undo 浄化する **`audio_clean`** を追加する。
2. **フォルマント保持／シフト（`clip.formantCents` / `preserveFormants`）＆転調追従ダイアトニック多声オーディオ・ハーモナイザー（`audio_harmonize`）（`M17-2`）**: `$defs.clip` に `formantCents`（`-1200..1200`）および `preserveFormants`（`boolean`）を追加し、COLA STFT 対数振幅リフタリングによるスペクトル包絡分離・ワーピングでピッチと尺を変えずに声質（フォルマント）を制御、またはピッチシフト時のチップマンク現象を自動補償する。さらに YIN 単音ピッチ追跡＋ステレオ共通クロック PSOLA＋フォルマント包絡補償＋`project.harmony` 転調・コード追従（`avoid_b9` 自動回避）により、1 本の単音オーディオから 1〜4 声のポータブル `muse-asset://` コーラス／ハーモニートラック群を 1-Undo 生成する **`audio_harmonize`** を実装する。
3. **Bjorklund ユークリッド・ポリリズム、変拍子ドラム拡張＆セクショントランジション自動設計（`src/core/rhythm.js`）（`M17-3`）**: 純粋コア `src/core/rhythm.js` を新設し、`clip_generate` に均等パルス配分ポリリズム **`pattern: "euclidean"`**（打楽器およびコード構成音巡回の両方に対応）、変拍子（`4/4`, `3/4`, `5/4`, `6/8`, `7/8`）適応の新規ドラムスタイル（`dnb`, `trap_halftime`, `jazz_ride`, `cinematic_taiko`）＆フィル様式 `fillStyle`、およびセクション境界を音楽的に接続する **`pattern: "transition"`**（`snare_buildup`, `riser_swell`, `crash_impact`, `harmonic_pickup`）を追加する。
4. **物理音響カスタム畳み込み IR シンセサイザー＆ポータブル `audio-ir`（`ir_configure` ＆ `convolution-reverb`）＋ `stereo-flanger` ＆ `shimmer-reverb` DSP（`M17-4`）**: 5 種の空間モデル（`hall` / `plate` / `chamber` / `cathedral` / `spring`）を初期反射タップ＋ベルベット拡散＋周波数依存減衰で決定論合成し Schroeder RT60 / EDT を計測する `src/audio/dsp/ir-synth.js` と 1-Undo **`ir_configure`** を実装。ネイティブ `ConvolverNode` 駆動の **`convolution-reverb`** インサートにより、ポータブル `muse-asset://<sha256>.wav`（`kind: "audio-ir"`）を複数の Aux / Track / Group / Master および `.musepack.zip` で完全往復可能にする。あわせて 3 次ラグランジュ分数遅延 **`stereo-flanger`** とピッチ帰還拡散タンク **`shimmer-reverb`** の 2 種の AudioWorklet DSP を追加する。
5. **セクション連動ダイナミック・オートミックス（`autoSectionRide`）、ブラウザ Live DSP UI ＆ 56 小節変拍子ハイブリッド実曲「Elysian Resonance」（`M17-5`）**: `audio_auto_mix` にオプトイン `autoSectionRide: true`（セクションごとの密度と役割優先度に応じた滑らかな `automation.vol` フェーダーライディング自動生成）を導入し、ブラウザ Live DSP UI・Musepack `audio-ir` 往復・56 小節 3 拍子遷移（`4/4` → `5/4` → `7/8` → `4/4`）実曲 `tools/native/elysian-resonance.mjs`（`npm run demo:elysian`）で全機能を実機証明する。

`main`（M16 統合済み `6a15c4c` 以降）を起点に、**M17-1 → M17-2 → M17-3 → M17-4 → M17-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 248 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。C++ CLAP ホスト（`tools/native/*.cpp`）の再ビルドを要する変更は行わず、既存の CLAP Host v9 バイナリ上で全機能を完結させること。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。スキーマを変更する場合は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワードのみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。また `src/audio/analysis/loudness.js` の `truePeakPhases` および `LoudnessMeter` は AudioWorklet Blob への `.toString()` 直列化に使われるため、必ず標準の `function` / `class` 宣言を維持すること。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、`.clap` パス、`pluginId`、`bindings.native` は `MuseProject IR v2` に一切保存しない。また `.musepack.zip` 内には `data:` Base64 埋め込み音声を一切残さない。
- **客観診断と編集の分離**: 既存のレポート契約（`tests/spectrum-report.test.mjs` の `report` および `report.master` キー集合）を一切壊さないこと。`dryRun: true` 指定時の `audio_clean` / `audio_harmonize` / `ir_configure` は完全に非破壊の読み取り専用動作とし、一時ファイル残置・プロジェクト状態・Undo 履歴を一切変更しない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M17-1 — スペクトル音声レストア＆テイク浄化（`audio_clean`）** | `src/audio/dsp/audio-clean.js`、MCP `audio_clean`（Web/Hybrid 1-Undo 適用＆`dryRun`、CLAP `path`+`dryRun: true`）。 | DC・低域ランブル・クリップ平坦部・クリック・定常ノイズ（`>= 12 dB` 低減）・頭末無音が浄化され、1-Undo 復元できる。 |
| **M17-2 — フォルマント制御＆多声ボーカル・ハーモナイザー（`audio_harmonize`）** | `$defs.clip.formantCents` / `preserveFormants`、`src/audio/dsp/formant.js`、`timeline-audio.js` 連携、1-Undo `audio_harmonize`。 | ピッチ不変でスペクトル包絡がシフトし、単音テイクから転調追従・`avoid_b9 === 0` の多声ハーモニー WAV トラック群が 1-Undo 生成される。 |
| **M17-3 — ユークリッド・ポリリズム、変拍子ドラム拡張＆トランジション** | `src/core/rhythm.js`、`clip_generate`（`euclidean`, `transition`, 新規ドラムスタイル＆`fillStyle`）。 | Bjorklund 均等配分・変拍子ドラム＆フィル・4 種のセクショントランジションが 960 PPQN で決定論生成される。 |
| **M17-4 — カスタム畳み込み IR 合成（`ir_configure`）＆ `stereo-flanger` / `shimmer-reverb`** | `src/audio/dsp/ir-synth.js`、`convolution-reverb`（ポータブル `audio-ir`）、`ir_configure`、`stereo-flanger.js`、`shimmer-reverb.js`。 | 合成／外部 IR が複数 Aux で畳み込み再生＆Musepack 同梱往復でき、フランジャーとシマーリバーブが全ストリップで動作する。 |
| **M17-5 — セクション連動 `autoSectionRide`、Live UI ＆ 56 小節実曲「Elysian Resonance」** | `audio_auto_mix({ autoSectionRide })`、ブラウザ Live DSP UI ＆ M17 バッジ、56 小節実曲 `elysian-resonance.mjs`。 | 全テストスイートがパスし、56 小節・3 拍子遷移実曲「Elysian Resonance」が Spotify/YouTube 配信規格準拠＆Musepack 再読込一致で完走する。 |

---

## Issue M17-1: スペクトル音声レストア＆テイク浄化エンジン（`audio_clean`）

### 概要
録音テイクや外部サンプルに含まれる DC・低域ランブル・クリップ歪み・クリックノイズ・定常背景ノイズ・頭末無音を一括診断し、ポータブルな 24-bit `muse-asset://` WAV として非破壊プレビュー（`dryRun`）または 1-Undo 適用できる **`audio_clean`** を実装してください。

### やること
1. **DOM 非依存・音声レストア DSP モジュール（`src/audio/dsp/audio-clean.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存、`createRealFft` を `../analysis/spectrum.js` から相対 `.js` import）で `cleanAudioChannels(channels, sampleRate, { removeDc = true, highpassHz = 0, declip = false, clipThreshold = 0.985, declick = false, clickSensitivity = 0.5, denoiseDb = 0, noiseProfileSec, trimSilenceDb, padMs = 15 } = {})` を実装する：
     - バリデーション：空でない 1〜2 チャンネル `Float32Array[]`、`sampleRate > 0`、`highpassHz === 0 || (highpassHz >= 20 && highpassHz <= 400)`、`clipThreshold` `0.7..1`、`clickSensitivity` `0..1`、`denoiseDb` `0..30`、`trimSilenceDb === undefined || (trimSilenceDb >= -90 && trimSilenceDb <= -20)`、`padMs` `0..250` を検証する（範囲外は `RangeError`）。
     - **Step 1 — DC オフセット除去 ＆ ゼロ位相ローカット**:
       - 処理前の最大チャンネル平均絶対値から `dcOffsetDbBefore = 20 * Math.log10(maxAbsMean)`（ゼロ時は `-Infinity`）を計測。
       - `removeDc: true` 時は各チャンネルから平均値を減算する。
       - `highpassHz >= 20` 時は 2 次 Butterworth ハイパス双二次フィルタを順方向＋逆方向（`filtfilt` ゼロ位相 4 次相当）に適用し、ドラムやボーカル子音のアタック位相を一切鈍らせずに低域ランブルを除去する。
     - **Step 2 — 3 次エルミート補間デクリップ（`declip: true`）**:
       - 各チャンネルで `Math.abs(x[i]) >= clipThreshold` が 2 サンプル以上連続する飽和プラトー区間 `[a, b]`（最大幅 `Math.round(sampleRate * 0.008)` 以内）を検出し、直前サンプルの勾配 $m_0 = x[a - 1] - x[a - 2]$ と直後サンプルの勾配 $m_1 = x[b + 2] - x[b + 1]$ を用いた 3 次エルミート曲線で滑らかなピーク山を再構成し（修復ピークが `±0.995` を超えれば全体または局所ソフト飽和でクランプ）、修復サンプル総数 `clippedSamplesRepaired` を記録する。
     - **Step 3 — 局所 MAD 外れ値デクリック（`declick: true`）**:
       - 2 階差分 $d[i] = x[i] - 2 x[i - 1] + x[i - 2]$ を計算し、約 `12 ms` 窓の局所中央値絶対偏差（MAD、または高速分位点推定）に対して閾値 $k = 11 - 6 \cdot \text{clickSensitivity}$ 倍を超える孤立スパイク区間（連続幅 `<= Math.max(3, Math.round(sampleRate * 0.0015))` サンプル以内；それより長いドラム打撃等はクリックとみなさず保護）を検出し、前後正常サンプルから 3 次（または線形）補間して修復イベント数 `clicksRepaired` を記録する。
     - **Step 4 — COLA STFT ソフト Wiener スペクトルデノイズ（`denoiseDb > 0`）**:
       - `stem-separate.js` と同じ `N = sampleRate >= 32000 ? 2048 : 1024`、`H = N / 2`、50% オーバーラップ正弦窓 $w[n] = \sin(\frac{\pi (n + 0.5)}{N})$ を使用する。
       - **ノイズ床プロファイル推定**: `noiseProfileSec: [startSec, endSec]`（`0 <= startSec < endSec`）が指定された場合はその区間内のフレーム平均パワースペクトル $N(f)$ を、未指定の場合は全フレームのうち完全無音（`< -85 dBFS`）を除いたエネルギー下位 15%（最低 2 フレーム）のビン別中央値／平均パワースペクトル $N(f)$ をノイズ床と推定する（あわせて `noiseFloorDbfsBefore` を算出）。
       - **ミュージカルノイズ抑制付きソフトゲイン**: 各フレーム・各ビンでオーバーサブトラクション係数 $\beta = 1 + 0.8 \cdot (\text{denoiseDb} / 15)$ と最小フロアゲイン $g_{\min} = 10^{-\text{denoiseDb} / 20}$ を用いた Wiener ゲイン $G(t, f) = \max(g_{\min}, \frac{P(t, f)}{P(t, f) + \beta N(f) + 10^{-20}})$ を求め、時間 3 フレーム × 周波数 3 ビンの移動平均平滑化を施してから `fft.inverseMasked` で COLA 重畳合成する。同じノイズ区間（または下位フレーム）で処理後の `noiseFloorDbfsAfter` を計測する。
     - **Step 5 — コサイン・マイクロフェード付き無音トリム（`trimSilenceDb !== undefined`）**:
       - `10 ms` 窓のチャンネル最大 RMS が `10 ** (trimSilenceDb / 20)` を超える最初と最後のサンプル位置を探し（全体が閾値未満ならエラーを投げて無音破壊を防ぐ）、前後へ `padFrames = Math.round(sampleRate * padMs / 1000)` の余白を残して切り出し、切り詰めた端のみに `Math.min(padFrames, Math.round(sampleRate * 0.005))` の半コサインフェードイン／フェードアウトを施す。`trimmedLeadSec` と `trimmedTailSec` を記録する。
     - 処理後の `dcOffsetDbAfter` を計測し、`{ channels: cleaned, sampleRate, frames: cleaned[0].length, durationSec: cleaned[0].length / sampleRate, metrics: { dcOffsetDbBefore, dcOffsetDbAfter, clippedSamplesRepaired, clicksRepaired, noiseFloorDbfsBefore, noiseFloorDbfsAfter, trimmedLeadSec, trimmedTailSec } }` を返す。
2. **MCP ツール `audio_clean`（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `toolSchemas`（Web / Hybrid）および `clapToolSchemas`（CLAP：`path` 必須かつ `dryRun: { type: 'boolean', const: true }` の読み取り専用診断スキーマ）に追加する：
     - 引数：`path?`: `string`, `assetId?`: `string`, `trackId?`: `string`, `clipId?`: `string`, `startBar?`: `bar`, `endBar?`: `bar`, `removeDc?`: `boolean`, `highpassHz?`: `0 | 20..400`, `declip?`: `boolean`, `clipThreshold?`: `0.7..1`, `declick?`: `boolean`, `clickSensitivity?`: `0..1`, `denoiseDb?`: `0..30`, `noiseProfileSec?`: `[number, number]`, `trimSilenceDb?`: `-90..-20`, `padMs?`: `0..250`, `mode?`: `'replace_range' | 'merge'`, `dryRun?`: `boolean`。
     - ソース解決：
       - `path` または `assetId` が指定された場合：その単一音声ソースを読み込む。`dryRun === true`（または `!trackId` で `dryRun !== false` ではなく、スタンドアロンで `!trackId` の場合は `audio_pitch_correct` と同様に `!dryRun` ならエラー `'Standalone audio requires trackId or dryRun'` とすると安全・明確）のときはファイル書き出しも履歴変更も行わず `{ sampleRate, durationSecBefore, durationSecAfter, ...metrics }` を返す。
       - `trackId` が指定され `path` / `assetId` も与えられた場合（新規クリーン配置）：浄化した 24-bit WAV を一時領域に書き出して `muse-asset://<sha256>.wav` として登録し、`trackId`（未存在 ID なら新規 `kind: 'audio'` トラック自動作成、既存なら `kind === 'audio'` 検証）の `startBar`（既定 `1`）へ **1-Undo `applyBatch`** で `writeAudioClip` する。
       - `trackId` のみが指定された場合（既存タイムラインクリップ浄化）：対象オーディオトラック上の `clipId` または `startBar..endBar` に重なるオーディオクリップ群の各ソースを浄化し、新しい `muse-asset://<sha256>.wav` へ差し替える（`trimSilenceDb` で短くなった場合はクリップの `audioOffsetSec` / `durationTicks` も整合更新）編集を **1-Undo** で適用する。
3. **テストの追加**
   - 新規 `tests/audio-clean.test.mjs`（`package.json` の `test:unit` および `test` に追加）：
     - `0.08` の DC オフセット、`0.99` で頭打ちさせたサイン波クリップ区間、単発インパルスクリック 3 箇所、`-38 dBFS` 白色定常ノイズ、先頭 `0.25s`・末尾 `0.3s` 無音を含む合成ステレオ音声に対し、`audio_clean({ path, dryRun: true, removeDc: true, declip: true, declick: true, denoiseDb: 18, noiseProfileSec: [0, 0.2], trimSilenceDb: -45 })` が `dcOffsetDbAfter < -80`、`clippedSamplesRepaired > 0`、`clicksRepaired >= 3`、`noiseFloorDbfsBefore - noiseFloorDbfsAfter >= 12`、`trimmedLeadSec > 0.15` を返し、プロジェクトが無変更であること。
     - `trackId` への適用が `muse-asset://` 24-bit WAV を生成して 1 回の Undo で完全復元されること。

### 受け入れ条件
- [ ] `cleanAudioChannels` の 5 段階レストア精度、非破壊 `dryRun`、および 1-Undo `audio_clean` がすべてパスする。

---

## Issue M17-2: フォルマント保持／シフト（`$defs.clip.formantCents` / `preserveFormants`）＆転調追従多声ボーカル・ハーモナイザー（`audio_harmonize`）

### 概要
`$defs.clip` にフォルマント制御フィールドを追加してタイムライン再生／書き出しでの声質維持・声質変換を実現するとともに、1 本の単音オーディオから楽曲の調・転調・コード進行に沿った 1〜4 声のハーモニーオーディオトラック群を 1-Undo 生成する **`audio_harmonize`** を実装してください。

### やること
1. **IR v2 スキーマ二重更新 ＆ クリップ配線（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/commands.js`, `src/audio/project-render.js`, `mcp/tools/schemas.mjs`）**
   - `$defs.clip.properties`（両スキーマファイル完全一致）に以下を追加する：
     - `formantCents`: `{ type: "number", minimum: -1200, maximum: 1200 }`
     - `preserveFormants`: `{ type: "boolean" }`
   - `writeAudioClip`（`src/core/commands.js`）、`audio_clip_write` および `track_comp` セグメント（`mcp/tools/schemas.mjs` & `src/core/comping.js`）で `formantCents` と `preserveFormants` を受け取り保存する。
   - `src/audio/project-render.js` の `isLegacyOneShot` 条件に `!clip.formantCents && !clip.preserveFormants` を加え、V1 単純ワンショット埋め込みへ誤フォールバックしないようにする。
2. **DOM 非依存フォルマント包絡ワーピング ＆ 多声ハーモナイザー DSP（`src/audio/dsp/formant.js`, `src/audio/timeline-audio.js`）**
   - `src/audio/dsp/formant.js`（純粋 JS、DOM / Node 非依存）を新設する：
     - **`shiftAudioFormants(channels, sampleRate, { formantCents = 0 } = {})`**:
       - `!(formantCents >= -1200 && formantCents <= 1200)` は `RangeError`。`Math.abs(formantCents) < 1e-6` のときは入力チャンネルのコピーを無加工で返す。
       - 50% 正弦窓 COLA STFT（`N = sampleRate >= 32000 ? 2048 : 1024`, `H = N / 2`）上で、各フレーム・各チャンネル（またはステレオ共通包絡比により L/R 位相・定位バランスを厳密保持）の振幅 $|X(f)|$ に対し、倍音間隔（`~350..500 Hz` 幅相当のビン半径 `lifterBins = Math.max(6, Math.round(450 * N / sampleRate))`）の対数振幅移動平均で滑らかなスペクトル包絡 $\ln E(f)$ を抽出する。
       - シフト倍率 $\alpha = 2^{\text{formantCents} / 1200}$ に対し、ワープ後の包絡 $E_{\text{shifted}}(f) = E(\text{clamp}(f / \alpha, 0, H))$（線形補間；高域端はロールオフ減衰）を求め、実数ゲインマスク $M(f) = \text{clamp}(\frac{E_{\text{shifted}}(f)}{E(f) + 10^{-12}}, 0.05, 20)$（エネルギー正規化によりフレーム全体の RMS が暴れないよう調整）を元の複素スペクトルに掛けて `fft.inverseMasked` で COLA 再合成する。**位相と基本周波数（ピッチ）および再生長は一切変化せず、フォルマント共鳴ピーク周波数のみが $\alpha$ 倍に移動する**。
     - **`timeline-audio.js` 統合**:
       - `startTimelineAudio` において、クリップの実効フォルマントシフト量 `netFormantCents = (clip.formantCents ?? 0) + (clip.preserveFormants ? -(clip.pitchCents ?? 0) : 0)`（`-1200..1200` にクランプ）が非ゼロのとき、`WeakMap` キャッシュ付きの `shiftFormantBuffer(context, buffer, options)` を適用してから既存のワープ／ピッチ再生へ渡す。これにより `pitchCents: 700, preserveFormants: true` でピッチだけ完全 5 度上がりつつ元の声道フォルマントが維持される。
     - **`harmonizeAudioChannels(project, channels, sampleRate, { startTick = 0, voices, voicing = 'thirds', avoidClashes = true } = {})`**:
       - `voices` 未指定時は `voicing` プリセットから声部配列を展開する：
         - `'thirds'`: `[{ diatonicSteps: 2, formantCents: -60, pan: -0.35, gainDb: -3.5, detuneCents: -4 }]`
         - `'triad'`: `[{ diatonicSteps: 2, formantCents: -75, pan: -0.45, gainDb: -4, detuneCents: -5 }, { diatonicSteps: 4, formantCents: -130, pan: 0.45, gainDb: -4.5, detuneCents: 5 }]`
         - `'choir_4part'`: `[{ diatonicSteps: 2, formantCents: -70, pan: -0.35, gainDb: -4.5, detuneCents: -5 }, { diatonicSteps: 4, formantCents: -140, pan: 0.35, gainDb: -5, detuneCents: 6 }, { diatonicSteps: -2, formantCents: 70, pan: -0.55, gainDb: -5, detuneCents: -4 }, { diatonicSteps: -4, formantCents: 130, pan: 0.55, gainDb: -5.5, detuneCents: 4 }]`
         - `'octave_double'`: `[{ semitones: 12, formantCents: 0, pan: -0.3, gainDb: -5 }, { semitones: -12, formantCents: 0, pan: 0.3, gainDb: -5 }]`
       - `voices` は 1〜4 要素（各要素：`diatonicSteps?: -14..14`, `semitones?: -24..24`, `formantCents?: -1200..1200`, `gainDb?: -36..12`, `pan?: -1..1`, `detuneCents?: -50..50`, `timingMs?: -40..40`）。
       - ソース音声の有声区間と瞬時 MIDI ピッチ列を YIN（`pitch-correct.js` と同じ `10 ms` ホップ）で検出し（有声フレームが 0 件なら明快なエラー）、各フレームのプロジェクト時刻 `tick` における `keyAtTick(project, tick)` と `activeChordsInRange` から目標ピッチを決定する：
         - `diatonicSteps !== undefined` のときは `motif.js` の度数変換と同じ規則でローカルスケール度数をシフトし、`avoidClashes !== false` ならアクティブコード構成音に対する `avoid_b9` 衝突を隣接スケール安全音へ自動回避する。
         - `semitones !== undefined` のときは元の有声ピッチ＋`semitones` とする（`detuneCents / 100` も加算）。
       - ステレオ共通クロック PSOLA（`pitch-correct.js` のグレイン再合成と共通原理）で目標ピッチ軌跡へ滑らかにシフトした上で、ピッチ移動に伴うフォルマント変位を自動補償しつつ声部固有の `formantCents` を適用し、`timingMs` のマイクロタイミングオフセット（ゼロパディング／シフト）を加えた各声部の PCM と診断サマリ `{ voicedFrameCount, meanSourceMidi, voices: [{ index, label, meanTargetMidi, formantCents, pan, gainDb, channels }] }` を返す。
3. **MCP ツール `audio_harmonize`（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `toolSchemas` に **`audio_harmonize`** を追加する（タイムラインオーディオ生成のため `clapToolSchemas` には含めない）：
     - 引数：`sourceTrackId?`: `string`, `path?`: `string`, `assetId?`: `string`（いずれか 1 つ指定）, `startBar?`: `bar`（既定 `1`）, `endBar?`: `bar`, `voicing?`: `'thirds' | 'triad' | 'choir_4part' | 'octave_double'`, `voices?`: `array(1..4)`, `avoidClashes?`: `boolean`（既定 `true`）, `outputBusId?`: `string`, `namePrefix?`: `string`（既定 `'Harmony'`）, `dryRun?`: `boolean`（既定 `false`）。
     - `sourceTrackId` 指定時は対象オーディオトラックの `startBar..endBar` 内の先頭（または結合）オーディオクリップからソース PCM と開始 `startTick` を取得する。
     - `dryRun: true` 時はファイル書き出しも履歴変更も行わず、検出有声フレーム数と各声部の平均ターゲット MIDI・設定サマリのみを返す。
     - 通常実行時は各声部の 24-bit WAV を一時領域に書き出して `muse-asset://<sha256>.wav` 化し、**単一 Undo トランザクション（`applyBatch`）** で各ハーモニー声部の `kind: 'audio'` トラック作成（`role: 'vocal'`, `outputBusId`, `channel.pan`, `channel.gainDb`）＋ `writeAudioClip` を行い、`{ voicedFrameCount, voiceCount, tracks: [{ trackId, clipId, assetId, meanTargetMidi, pan, gainDb }] }` を返す。
4. **テストの追加**
   - 新規 `tests/formant-harmonize.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `220 Hz` の倍音豊かなノコギリ／フォルマント合成母音信号に対し、`shiftAudioFormants`（`+500 cents` および `-500 cents`）を適用した際、YIN 推定基本周波数が `220 Hz`（`±5 cents` 以内）と不変のまま、スペクトル重心（または 7 帯域高域／中域エネルギー比）がそれぞれ明確に上昇・下降すること。
     - `C minor`（1〜2 小節）→ `Eb lydian`（3〜4 小節）へ転調するプロジェクト上の単音メロディ音声に対し、`audio_harmonize({ voicing: 'triad' })` が 2 本のハーモニーオーディオトラックを **1 Undo** で生成し、生成された各トラックを YIN `audio_to_midi({ dryRun: true })` → `harmony_analyze` で検証した際、スケール適合かつ `avoid_b9 === 0` であること。

### 受け入れ条件
- [ ] Dual Schema Parity（`clip.formantCents` / `preserveFormants`）、`shiftAudioFormants` のピッチ不変フォルマント移動、および 1-Undo `audio_harmonize` がすべてパスする。

---

## Issue M17-3: Bjorklund ユークリッド・ポリリズム、変拍子ドラム拡張＆セクショントランジション自動設計（`src/core/rhythm.js`）

### 概要
Layer 1 純粋コア `src/core/rhythm.js` を新設し、`clip_generate` に均等パルス配分ポリリズム **`euclidean`**、変拍子適応のモダン／シネマティックドラム様式＆フィル **`fillStyle`**、およびセクション境界演出 **`transition`** を追加してください（Web / Hybrid / CLAP 全バックエンド共通で動作）。

### やること
1. **純粋コア・リズム＆トランジション生成器（`src/core/rhythm.js`, `src/core/harmony.js`, `mcp/tools/schemas.mjs`）**
   - Layer 1 純粋 JS モジュール `src/core/rhythm.js`（`src/core/*` のみ import）を新設する：
     - **`euclideanPattern(pulses, steps, rotation = 0)`**:
       - `!(Number.isInteger(steps) && steps >= 1 && steps <= 64 && Number.isInteger(pulses) && pulses >= 1 && pulses <= steps && Number.isInteger(rotation))` は `RangeError`。
       - Bjorklund / Bresenham 均等配分（例：`E(3, 8)` → `[true, false, false, true, false, false, true, false]`、`E(5, 8)` → `[true, false, true, true, false, true, true, false]` と同等の最大均等間隔サイクル）を生成し、`rotation` ステップ分だけ循環シフトした長さ `steps` のブール配列を返す。
     - **`pattern: 'euclidean'`（`clip_generate`）**:
       - 引数：`pulses`（既定 `3`、`1..64`）, `steps`（既定 `8`、`1..64`）, `rotation`（既定 `0`、`0..63`）, `stepBeats`（既定 `0.25`＝16 分音符、任意の正数で 3 連符 `1/3` 等も可）, `accentPct`（既定 `20`、`0..100`：サイクル先頭パルスと強拍を強調）, `pitches?: integer[]`（`0..127` の明示ピッチ配列）。
       - `pitches` 省略時は：対象トラックがドラム／ドラムキット（`kind === 'drum'` または `patchId` が `drum-kit` / `sfz-acoustic-kit`）なら `[registerMidi ?? 42]`（指定 `registerMidi` に最近傍の有効キットピッチ）、通常のメロディ／シンセ／サンプラートラックなら発音時刻のアクティブコード構成音（`voiceChordProgression` またはルート・5 度・3 度・7 度巡回）をパルスごとに巡回選択し、ポリメトリックに小節・変拍子を跨いで `start..end` 区間の 960 PPQN ノートを生成する。
     - **変拍子対応ドラムスタイル拡張 ＆ `fillStyle`（`drumPart`）**:
       - `clip_generate` の `style` 列挙に `'dnb' | 'trap_halftime' | 'jazz_ride' | 'cinematic_taiko'` を追加し、`fillStyle?: 'tom_cascade' | 'snare_roll' | 'syncopated_kick' | 'none'`（既定 `'tom_cascade'`）を追加する：
         - `'dnb'`: 高速シンコペーションキック（1 拍目＋後半裏拍）＋ 2/4 拍（変拍子時は中間強拍）スネア＋16 分ゴースト刻み。
         - `'trap_halftime'`: 重心の低い頭拍キック＋後半ハーフタイムスネア＋3 連／32 分ハイハットロール装飾。
         - `'jazz_ride'`: ライドシンバル（pitch `51`）のスウィング・レガートパターン＋2/4 拍ペダルハイハット（`44`）＋コンピングゴーストスネア。
         - `'cinematic_taiko'`: 低域タム（`45`, `47`, `50`）とキック（`36`）の重層アンサンブル強拍打撃＋クレッシェンド装飾（`5/4` や `7/8` でも拍子グループ `3+2` / `2+2+3` に自然に追従）。
         - `fillStyle`: `fillEveryBars` 周期の最終小節後半で `'tom_cascade'`（高→中→低タム下降）、`'snare_roll'`（16 分→32 分加速クレッシェンドスネア）、`'syncopated_kick'`（キック＆スネア掛け合い）、`'none'`（フィルなし）を切り替える。
     - **`pattern: 'transition'`（`clip_generate`）**:
       - 引数：`transitionKind?: 'snare_buildup' | 'riser_swell' | 'crash_impact' | 'harmonic_pickup'`（既定：ドラムトラックなら `'snare_buildup'`、楽器トラックなら `'riser_swell'`）。
       - `'snare_buildup'`: `start..end` 区間を 4 分割し、ステップ間隔を `1 拍 → 1/2 拍 → 1/4 拍 → 1/8 拍` へと段階的に倍速化させながらベロシティを `45 → 124` へ単調増加させるスネア（または指定 `registerMidi`）ビルドアップを生成する。
       - `'riser_swell'`: 区間全体を貫くローカルキー主音＋完全 5 度＋オクターブの持続ノートを生成し、ノート表現 `brightness: 0.85, pressure: 0.75` とともに `controllers.cc11`（エクスプレッション `24 → 127`）および `controllers.cc74`（ブライトネス `20 → 124`）の滑らかな上昇ポイント列を同時出力する。
       - `'crash_impact'`: 区間先頭 `start` に強ベロシティのクラッシュ（ドラム時は `36 + 49` 同時打撃、楽器時はローカルコード根音の低域オクターブ重音アクセント）を配置する。
       - `'harmonic_pickup'`: 区間終端 `end`（次セクション先頭和音、または区間末尾和音）の根音／第 3 音へ向かって、ローカルスケール音を最終拍群で駆け上がる 4〜8 音のアナクルーシス走句を `avoid_b9 === 0` で生成する。
2. **テストの追加**
   - 新規 `tests/rhythm-transitions.test.mjs`（`test:unit` および `test` に追加）：
     - `euclideanPattern(3, 8)`、`euclideanPattern(5, 8)`、`euclideanPattern(5, 16, 2)` のパルス数・均等間隔・回転不変性と不正引数の `RangeError` を検証。
     - `4/4` → `5/4` → `7/8` を跨ぐプロジェクトで `pattern: 'euclidean'`（ドラムおよびシンセ和音巡回）、新規ドラム 4 スタイル（`dnb`, `trap_halftime`, `jazz_ride`, `cinematic_taiko`）＋各 `fillStyle`、および `pattern: 'transition'` の 4 種すべてが決定論的に生成され、`riser_swell` が上昇 `cc11`/`cc74` レーンを含み、`harmonic_pickup` がスケール内ノートで解決すること。

### 受け入れ条件
- [ ] `euclideanPattern`、変拍子ドラム 4 スタイル＆`fillStyle`、およびセクショントランジション 4 種が全バックエンドでパスする。

---

## Issue M17-4: 物理音響カスタム畳み込み IR シンセサイザー＆ポータブル `audio-ir`（`ir_configure` ＆ `convolution-reverb`）＋ `stereo-flanger` ＆ `shimmer-reverb` DSP

### 概要
アルゴリズム空間合成または外部 WAV/FLAC からポータブルな `muse-asset://<sha256>.wav`（`kind: "audio-ir"`）を生成・計測し、任意の Aux / Track / Group / Master でネイティブ `ConvolverNode` 駆動の **`convolution-reverb`** として扱える **`ir_configure`** を実装するとともに、AudioWorklet 空間／モジュレーション DSP **`stereo-flanger`** と **`shimmer-reverb`** を追加してください。

### やること
1. **物理音響カスタム IR シンセサイザー ＆ 残響時間計測（`src/audio/dsp/ir-synth.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存）で以下を実装する：
     - **`synthesizeImpulseResponse({ sampleRate = 48000, space = 'hall', decaySec = 2.4, preDelayMs = 18, sizePct = 65, dampingHz = 6500, lowDecayRatio = 1.15, widthPct = 100, seed = 1 } = {})`**:
       - バリデーション：`['hall', 'plate', 'chamber', 'cathedral', 'spring'].includes(space)`、`decaySec` `0.15..12`、`preDelayMs` `0..200`、`sizePct` `10..100`、`dampingHz` `800..18000`、`lowDecayRatio` `0.4..1.8`、`widthPct` `0..100`、`sampleRate >= 8000 && sampleRate <= 192000`。
       - シード付き決定論 PRNG を用い、以下の 2 層構造でステレオ `Float32Array[2]`（長さは `preDelayMs / 1000 + decaySec * Math.max(1, lowDecayRatio) * 1.15` 秒相当、末尾コサインフェードアウト付き、ピーク `-1 dBFS` 正規化・DC ゼロ）を生成する：
         1. **空間別初期反射（Early Reflections）**: `preDelayMs` 直後から `sizePct` に比例する時間窓（`15..110 ms`）に、`hall` / `cathedral` は広間隔・左右非対称な鏡像反射タップ群、`chamber` は密な近接木質反射、`plate` は超高速立ち上がりの高密度金属拡散、`spring` はチャープ分散（全域通過オールパス連鎖による高域遅延分散）タップを生成。
         2. **周波数依存減衰拡散テール（Diffuse Late Tail）**: ベルベット／ガウス拡散ノイズ列を低域クロスオーバー（`~250 Hz`）と高域空気吸収 1 次ローパス（時間経過に伴い `dampingHz` から減衰するプログレッシブ・ダンピング）に通し、指数減衰包絡 $\exp(-6.9078 \cdot t / T_{60}(f))$（基本帯域は `decaySec`、低域は `decaySec * lowDecayRatio`）を掛け、`widthPct`（`0%` で L=R モノラル、`100%` で左右独立無相関拡散）でステレオ合成する。
     - **`measureImpulseResponse(channels, sampleRate)`**:
       - チャンネル平均パワーの後方累積 Schroeder 積分曲線 $E(t) = \int_t^T h^2(\tau)\,d\tau$（dB 変換）から、`-5 dB` → `-25 dB` 区間の線形回帰傾きを 3 倍外挿した **`rt60Sec`**（T20 法）、`0 dB` → `-10 dB` を 6 倍外挿した **`edtSec`**、`80 ms` 境界の初期／後期エネルギー比 **`earlyToLateDb`**（$C_{80}$）、および `durationSec`, `peakDbfs` を算出して返す。
2. **エフェクト定義・ポータブル `audio-ir` ローダー・ネイティブ `ConvolverNode` サブグラフ（`src/core/effect-params.js`, `src/audio/dsp/stereo-flanger.js`, `src/audio/dsp/shimmer-reverb.js`, `src/audio/dsp/route-effects.worklet.js`, `src/audio/instruments/route-a-patches.js`, `src/audio/route-project.js`, `src/audio/render-engine.js`, `mcp/session-store.mjs`, `mcp/audio-files.mjs`）**
   - `src/core/effect-params.js`:
     - `AUX_WEB_EFFECTS` および `effects` に以下 3 種を追加する：
       - `'convolution-reverb'`: `{ preDelayMs: [0, 0, 200], lowCutHz: [60, 20, 1000], highCutHz: [16000, 1000, 20000], mixPct: [100, 0, 100] }`（`normalizeEffectParams` で `lowCutHz >= highCutHz` を拒否。`validateEffectSettings` で `effect.assetId` が指定されていれば `project.assets?.[effect.assetId]?.kind === 'audio-ir'`、未指定なら `findRouteAPatch(effect.preset)?.asset?.kind === 'audio-ir'` であることを検証する）。
       - `'shimmer-reverb'`: `{ decaySec: [3.2, 0.4, 12], shimmerPct: [45, 0, 100], pitchSemitones: [12, -12, 12], dampingHz: [5500, 1000, 14000], preDelayMs: [24, 0, 150], mixPct: [100, 0, 100] }`
       - `'stereo-flanger'`: `{ delayMs: [2.2, 0.2, 12], depthMs: [1.8, 0, 8], rateHz: [0.35, 0.02, 8], feedbackPct: [55, -92, 92], stereoPhaseDeg: [90, 0, 180], lowCutHz: [100, 20, 1000], mixPct: [45, 0, 100] }`
   - **`src/audio/dsp/stereo-flanger.js`（`createStereoFlanger(sampleRate, params)`）**:
     - L/R で `stereoPhaseDeg` 位相差を持つサイン LFO により遅延時間 $d_c(t) = \text{clamp}(\text{delayMs} + \text{depthMs} \cdot \sin(\phi + c \Delta\phi), 0.1, 20)\text{ ms}$ を変調し、リングバッファから 3 次ラグランジュ分数遅延補間で読み出す。前サンプルウェット出力からの `Math.tanh` 保護付き帰還（`feedbackPct / 100`、負値でのホロー・サブトラクティブフランジにも対応）とウェット 1 次ハイパス（`lowCutHz`）を通し、`mixPct / 100` でドライとブレンドする（`mixPct === 0` 時は完全バイパス、DC オフセットなし）。
   - **`src/audio/dsp/shimmer-reverb.js`（`createShimmerReverb(sampleRate, params)`）**:
     - プリディレイリングバッファ（`preDelayMs`）＋ 4 本の互いに素な遅延長を持つ拡散コム／オールパスのステレオ残響タンク（`decaySec` に応じたループゲイン＋`dampingHz` 1 次ローパス）を構築し、帰還ループ内に **デュアルオーバーラップ Hann 窓グレイン・ピッチシフタ**（グレイン長 `~45 ms`、レート比 $2^{\text{pitchSemitones} / 12}$、`shimmerPct / 100` で非シフト帰還とブレンド）を組み込むことで、フィードバック周回ごとに倍音が天上へ広がるシマー残響を生成する（`mixPct === 0` 時は完全バイパス、自己発振しない安定帰還ゲイン上限を保証）。
   - `route-effects.worklet.js`: `'stereo-flanger'` と `'shimmer-reverb'` を `processors` に登録する。
   - **ポータブル `audio-ir` デコード ＆ ネイティブ `ConvolverNode` サブグラフ**:
     - `timeline-audio.js` の `audioAssetLoader`（または共通ローダー）で `kind === 'audio' || kind === 'audio-ir'` の `muse-asset://` ＆ `assets/` URI をデコード・SHA-256 検証できるようにし、`prepareRouteAReverb` および新規 `prepareConvolutionImpulses(project, sampleRate, assetBase)` でプロジェクト内の全有効 `convolution-reverb` インサートが参照する `AudioBuffer` マップを事前解決する。
     - **重要（Web Audio `AudioNode.connect` 互換パターン）**: `render-engine.js` の直列インサート配線（`upstream.connect(node)` および `node.connect(downstream)`）では、`upstream.connect(...)` の引数 `node` 自体が本物のネイティブ `AudioNode` インスタンスでなければならない。したがって `effect.type === 'convolution-reverb'` 時の `effectNode(effect, lanes)` は：
       1. `const input = c.createGain(), output = c.createGain();` を作り、`AudioNode.prototype.connect.call(input, ...)` を用いて内部でドライ経路（`input -> dryGain(1 - mix) -> output`）とウェット経路（`input -> preDelay(DelayNode) -> lowCut(BiquadFilter highpass) -> highCut(BiquadFilter lowpass) -> convolver(ConvolverNode, buffer = irBuffer) -> wetGain(mix) -> output`）を結線する。
       2. `registerParam` で `fx:<id>:preDelayMs`（`v => v / 1000`）、`fx:<id>:lowCutHz`、`fx:<id>:highCutHz`（および必要に応じて `mixPct`）を登録する。
       3. その上で `input.connect = (...args) => output.connect(...args);` および `input.disconnect = (...args) => { ... };` を設定して `input`（本物の `GainNode`）を返すこと。これにより Track / Group / Aux / Master の全既存 `.connect()` ループが 1 行も壊れずにネイティブ C++ `ConvolverNode` で高速動作する。
     - `wavDuration`（`render-engine.js`）で、有効な Aux / Track / Group / Master の `convolution-reverb`（`irBuffer.duration`）および `shimmer-reverb`（`decaySec`）の残響テール秒数を書き出し長さに反映する。
     - `mcp/session-store.mjs` の `audioPaths(project)` で、`tracks[].channel.inserts`・`buses[].inserts`・`master.inserts`（およびレガシー `reverb`）が参照する `effect.assetId` の `muse-asset://` も漏れなく収集する（これにより `.assets/`、`.musepack.zip`、ヘッドレスレンダリング、ライブ `browser_preview_sync` がすべて自動連携する）。
3. **MCP ツール `ir_configure`（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `toolSchemas` に **`ir_configure`** を追加する（`clapToolSchemas` には含めない。これにより M17 のツール総数は Web/Hybrid **37 件**、CLAP **27 件** となる。`tests/mcp-closed-loop.test.mjs` を更新）：
     - 引数：`busId?`: `string`（省略時 `'ir-aux'` 等、または `trackId` ではなく Aux バスへの構成を既定とし、必要なら `targetId` / `busId` で既存または新規 Aux バスを構成）, `name?`: `string`, `gainDb?`: `number`（既定 `-10`）, `path?`: `string`（外部 WAV/FLAC IR を読み込む場合）, `space?`: `'hall' | 'plate' | 'chamber' | 'cathedral' | 'spring'`（既定 `'hall'`；`path` 未指定時はアルゴリズム合成）, `decaySec?`: `0.15..12`, `preDelayMs?`: `0..200`, `sizePct?`: `10..100`, `dampingHz?`: `800..18000`, `lowDecayRatio?`: `0.4..1.8`, `widthPct?`: `0..100`, `lowCutHz?`: `20..1000`, `highCutHz?`: `1000..20000`, `mixPct?`: `0..100`（Aux 既定 `100`）, `seed?`: `integer`, `dryRun?`: `boolean`（既定 `false`）。
     - `dryRun: true` のときは一時ファイルも履歴変更も残さず、合成またはデコードした IR 波形の客観音響指標 `{ sampleRate, channels, ...measureImpulseResponse(...) }` を返す。
     - 通常実行時は 24-bit WAV（合成時）または検証済み外部音声ファイルを `kind: 'audio-ir'`、`uri: 'muse-asset://<sha256>.wav'`（`assets/` 配下ファイルなら相対パス）として準備し、**単一 Undo トランザクション** で `project.assets[assetId]` 登録＋対象 Aux `bus_configure`（`kind: 'aux'`, `inserts: [{ id: 'convolver', type: 'convolution-reverb', enabled: true, assetId, params: { preDelayMs: 0, lowCutHz, highCutHz, mixPct } }]`）を適用し、`{ busId, assetId, ...metrics }` を返す。
4. **テストの追加**
   - 新規 `tests/ir-and-spatial-fx.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `synthesizeImpulseResponse` が 5 空間すべてで決定論的・DC ゼロ・有限 PCM を出力し、`decaySec: 0.8` vs `decaySec: 3.2` で `measureImpulseResponse` の `rt60Sec` が単調増加かつ目標近傍に収まること。
     - `stereo-flanger` が `mixPct: 0` で完全バイパス、正負 `feedbackPct` で安定動作し、`stereoPhaseDeg: 90` でモノラル入力からステレオ広がりを生成すること。
     - `shimmer-reverb` が `mixPct: 0` で完全バイパス、`440 Hz` バースト入力に対して `shimmerPct: 65, pitchSemitones: 12` の残響テール中に 1 オクターブ上の `880 Hz`（および `1760 Hz`）倍音エネルギーを有意に生成すること。
     - `ir_configure` で合成したカスタム `cathedral` IR Aux バスへトラックセンドを送ってヘッドレスレンダリング→`.musepack.zip` 保存→新規セッション読込→再レンダリングした際、SHA-256 検証付きで完全一致再生され、1-Undo で取り消せること。

### 受け入れ条件
- [ ] `ir-synth.js`、ポータブル `audio-ir` `convolution-reverb`、`ir_configure`、`stereo-flanger`、`shimmer-reverb` が単体・ヘッドレス実音・Musepack 往復テストすべてでパスする。

---

## Issue M17-5: セクション連動ダイナミック・オートミックス（`autoSectionRide`）、ブラウザ Live DSP UI ＆ 56 小節実曲「Elysian Resonance」

### 概要
`audio_auto_mix` にセクション構成に応じた動的フェーダーライディング（`autoSectionRide`）を導入し、ブラウザ Live DSP UI ＆ Musepack `audio-ir` 双方向往復を統合した上で、Milestone 17 の全技術を結集した **56 小節・3 拍子遷移のハイブリッド実曲「Elysian Resonance」** を構築・実機検証してください。

### やること
1. **セクション連動ダイナミック・オートミックス（`mcp/auto-mix.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `audio_auto_mix` の入力スキーマにオプショナルな `autoSectionRide?: boolean`（既定 `false`）および `maxRideDb?: number`（`minimum: 0.5, maximum: 6`、既定 `2.5`）を追加する：
     - **後方互換厳守**: `autoSectionRide` 省略または `false` のときは従来の静的オートミックスと **100% 同一の動作・返却形式** を保つ。
     - `autoSectionRide === true` かつ `project.sections?.length >= 2` のとき：
       - 各セクション `[section.startBar, section.endBar]` において実際に発音している（ノートまたはオーディオクリップが重なる）非ミュートトラック数（アレンジ密度）と各トラックの役割優先度（`priority === 5` の `vocal` / `lead` vs `priority <= 2` の `pad` / `chords` / `strings` / `arp`）を評価する（必要に応じてセクション別ステム／マスター密度を併用）。
       - 既にユーザーが手動で `track.automation?.vol?.points?.length` を書いているトラックは上書きせずスキップする。
       - 対象トラックの決定済み基準ゲイン `baseLinear = 10 ** (channel.gainDb / 20)`（またはトラック `channel.gainDb` を基準 `0 dB` オフセットに保った相対 `vol` オートメーション：※ `render-engine.js` / `migrate-v1.js` のトラック `automation.vol` が `channel.gainDb` を置き換えるか乗算するかを既存コードで必ず確認し、基準音量からの意図通りの `±maxRideDb` 変化になるよう正確に換算すること！）に対し、高密度トゥッティセクションではリード／ボーカルを `+0.8..+maxRideDb` 持ち上げ・伴奏パッド／コード群を `-0.6..-maxRideDb * 0.7` 控えめに引き、疎なイントロ／ブレイクセクションでは自然な基準バランスへ戻す滑らかなセクション境界ランプ（境界前後 `1 拍` の `'linear'` 遷移ポイント）を生成する。
       - すべての `setChannelStrip` と `writeAutomation` を **同一の 1-Undo `session.applyBatch`** で適用し、事後測定 `after` にライディング反映後の実測マスター指標を格納し、応答に `sectionRides: [{ trackId, minDb, maxDb, pointCount }]` を追加する。
2. **ブラウザ Live DSP UI・M17 バッジ ＆ Musepack `audio-ir` 往復（`src/main.js`, `src/ui/project-v2.js`）**
   - `src/main.js`:
     - `ROUTE_EFFECT_LABELS` および `mountRouteTrackEffects` のライブスライダー生成対象に `['stereo-flanger', 'ステレオフランジャー']`、`['shimmer-reverb', 'シマーリバーブ']`、`['convolution-reverb', '畳み込みリバーブ']` を追加する。
     - バッジ表示に M17 要素（`Stereo Flanger`、`Shimmer Reverb`、`Custom IR`、およびオーディオクリップで `formantCents` / `preserveFormants` が有効なときの `Formant` バッジ）を追加する。
   - `src/ui/project-v2.js`:
     - `exportBrowserProjectV2` で Track / Bus / Master インサートの `assetId` が参照する `project.assets`（`kind: 'audio-ir'`）およびオーディオクリップの `formantCents` / `preserveFormants` が編集後も一切欠落しないことを保証し、ブラウザの `writeMusepack` → `readMusepack` → 新規 MCP セッション読込でカスタム合成 IR WAV・浄化 WAV・ハーモニー WAV が完全往復できるようにする。
3. **56 小節変拍子ハイブリッド実曲ショーケース「Elysian Resonance」（`tools/native/elysian-resonance.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:elysian": "node tools/native/elysian-resonance.mjs"` を追加する。
   - **56 小節・118→126 BPM テンポ展開・3 回転調（`F minor` → 17 小節 `Ab lydian` → 33 小節 `Db major` → 43 小節 `F major`）・3 拍子遷移（`4/4` → 25–32 小節 `5/4` ポリリズミック間奏 → 33–40 小節 `7/8` 変拍子クライマックスブリッジ → 41–56 小節 `4/4` グランドフィナーレ）・16 トラック以上** のフラッグシップ実曲「Elysian Resonance」を MCP ツール群のみで構築する：
     - **`audio_clean` ＆ `audio_harmonize` 実証**: 単音ソロリード（またはボーカル風フォルマントシンセ／管弦バウンスに微小 DC／背景ノイズ／先頭余白を付与したテイク）に対し **`audio_clean`** を適用してノイズ床低減・DC 浄化・トリムを検証したのち、**`audio_harmonize({ voicing: 'triad', avoidClashes: true })`** で転調追従・フォルマントシフト付きの多声コーラス／ハーモニーオーディオトラック群を 1-Undo 生成してアンサンブルに統合する。
     - **`euclidean` ポリリズム・新規ドラム＆`transition` 実証**: `5/4` および `7/8` 区間を含むパーカッション／アルペジオに `clip_generate({ pattern: 'euclidean', pulses: 5, steps: 8 })` 等のポリリズムと新規ドラムスタイル（`cinematic_taiko` / `dnb` + `fillStyle: 'tom_cascade'`）、さらにセクション直前に **`pattern: 'transition'`**（`snare_buildup` および `riser_swell` / `harmonic_pickup`）を配置する。
     - **カスタム合成 IR `ir_configure`・`shimmer-reverb`・`stereo-flanger`・外部キー `multiband-compressor`**:
       - **`ir_configure({ busId: 'cathedral-ir', space: 'cathedral', decaySec: 3.4, preDelayMs: 28 })`** で合成したポータブル `audio-ir` Aux バスと、**`shimmer-reverb`** Aux バス（＋`Surge XT Effects.clap` Aux / ダッキング `stereo-delay` Aux）、エレピ／ギターまたはステムへの **`stereo-flanger`**、シンセバスへの外部キー **`multiband-compressor`**、Surge XT `"synth:*"` 名前付きパラメータの LFO／カーブ `automation_write({ generator })` を組み合わせる。
     - **`audio_auto_mix({ autoMonoBass: true, autoDeEss: true, autoSectionRide: true })` → `audio_auto_master({ profile: 'streaming', warmthPct: 22 })` → `audio_analyze_mix({ includeSections: true, includeBarMetrics: true, includeStems: true, includeDelivery: true })`**:
       - `harmony_analyze` で `avoid_b9 === 0` を確認し、成果物一式（`.muse.json` + `.assets/`、**`.musepack.zip`**、`.wav`、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`［`stemMode: "buses", includeReturns: true`］、`-analysis.json`）を書き出す。
   - `tests/hybrid.test.mjs` & `tests/musepack-bounce.test.mjs` に統合テストを追加し、以下を検証する：
     - `Elysian Resonance` の `.muse.json` / `.musepack.zip` ポータビリティ（ローカルパス・Base64・`.clap` パス・`pluginId` 一切なし）、`totalBars === 56`、`5/4` ＆ `7/8` 変拍子、`kind: 'audio-ir'` の `muse-asset://` アセット同梱、ハーモナイズされたオーディオトラック群、`convolution-reverb` / `shimmer-reverb` / `stereo-flanger`、`autoSectionRide` による `vol` オートメーションの存在確認。
     - `report.bars.length === 56`、`master.findings` に `phase-cancellation` およびクリッピングが `0` 件、`harmony_analyze` の `avoid_b9` が `0` 件、Section Lift `>= 4.5 LU`、全体 **`-14.0 ± 0.4 LUFS`**、True Peak **`<= -0.95 dBTP`**、`report.delivery.targets.spotify.compliant === true` かつ `report.delivery.targets.youtube.compliant === true`。
     - 新規 `SessionStore` で `Elysian-Resonance.musepack.zip` を `load` して再解析した際、カスタム `audio-ir` を含め LUFS 差 `< 0.05 LU` で完全再現され、ブラウザ `writeMusepack` ⇔ `readMusepack` でも `audio-ir`・`formantCents`・新規エフェクト設定が欠落しないこと。
4. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - MCP 全 37 ツール（CLAP 27 ツール）一覧、`audio_clean`、`clip.formantCents` / `preserveFormants` ＆ `audio_harmonize`、`clip_generate` の `euclidean` / `transition` / 拡張ドラムスタイル、`ir_configure` ＆ `convolution-reverb` / `shimmer-reverb` / `stereo-flanger`、`audio_auto_mix({ autoSectionRide })`、および `npm run demo:elysian` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティおよび `tests/spectrum-report.test.mjs` の既存レポート契約が 100% 維持される。
