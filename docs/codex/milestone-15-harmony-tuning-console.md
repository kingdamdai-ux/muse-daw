# Milestone 15 — ポリフォニック和声推論＆機能和声プランナー・転調追従ボーカル／ソロ音程補正（PSOLA）・外部キー Gate/Expander ＆ De-Esser ＆ 3 バンド自動マスタリング・階層コンソールバス＆テンポ同期 LFO・48 小節実曲「Prismatic Odyssey」（M15-1 〜 M15-5）

## 目標

Milestone 14 で完成した外部キー連動 Web サイドチェイン DSP（`dynamic-eq` / `vca-compressor`）・単音 YIN `audio_to_midi` ＆カスタムグルーヴ・CLAP v9 `"synth:*"` パラメータ探索＆ `stereo-delay` ＆カスタム Aux チェーン・等電力クロスフェード＆マルチテイク `track_comp`・双方向ブラウザ `.musepack.zip` ラウンドトリップ（全 213 テスト）を基盤に、商用フラッグシップ DAW（Ableton Live 12 / Logic Pro 11 / Melodyne / FabFilter / iZotope Ozone 11）水準の自律音楽制作を完結させる 5 大領域を実装する：

1. **ポリフォニック和声推論＆機能和声プランナー（`harmony_plan`）＋ ドラム Audio-to-MIDI 分類（`audio_to_midi` `mode: "drums"`）（`M15-1`）**: 従来の単音 YIN では扱えなかった **和音オーディオ（ギター伴奏・ピアノ・パッド WAV/FLAC）からの 12 音クロマ＋ベース根音によるコード進行＆キー推論**、**既存 MIDI トラック群（SMF インポート後など）からのコード進行＆転調推論**、および **機能和声スタイル（`pop` / 王道進行 `royal_road` / `jazz_ii_v_i` / `neo_soul` / `cinematic` / `andalusian` / `city_pop`、セカンダリードミナント、裏コード、モーダルインターチェンジ、終止形）による自動コード進行生成／リハモナイズ** を単一 1-Undo MCP ツール **`harmony_plan`**（非破壊 `dryRun: true` 対応）に統合。あわせて `audio_to_midi` に `mode: "drums"`（Kick / Snare / Sidestick / Closed・Open Hat / Tom / Crash 分類）を追加する。
2. **スケール＆転調追従タイムライン音声ピッチ補正（`$defs.clip.pitchCorrection` ＆ `audio_pitch_correct`）（`M15-2`）**: タイムラインオーディオクリップに非破壊 PSOLA ピッチ補正仕様 `pitchCorrection` を導入。子音（無声音・歯擦音・ブレス）を無加工で保護しつつ有声音区間のみを YIN + ステレオ共通ピッチマーク PSOLA で調律し、`followProjectKey: true` 時は `harmony.initialKey` と `harmony.modulations` の時間スケジュールに追従して曲中の転調境界を跨ぐボーカル／ソロテイクも自動的に正しいスケールへ補正する。補正前後の客観セント誤差とスケール外ノート数を計測・適用する 1-Undo **`audio_pitch_correct`**（`dryRun: true` 対応）を公開する。
3. **外部キー対応 `gate-expander`・スプリット帯域 `de-esser`・3 バンド Linkwitz-Riley 自動マスタリング（`M15-3`）**: 自己検出ノイズゲート／ダウンワードエキスパンダーとしても 2 入力外部キー（`sidechainSourceId`）による **リズミック・トランスゲート／ゲーテッドリバーブ** としても動作する **`gate-expander`** と、低中域の芯を損なわず歯擦音・高域の刺さりを動的ノッチ減衰する **`de-esser`** を Web M4 AudioWorklet に追加。あわせて `audio_auto_mix` のオプトイン `autoDeEss` と、`audio_auto_master` での位相整合 4 次 Linkwitz-Riley 3 バンド `glueMultiband` ＋ `warmthPct` サチュレーション連携を実装する。
4. **階層コンソールバス（サブグループ `outputBusId` ＆ Group-to-Aux `sends`）＋ テンポ同期 LFO／カーブオートメーション生成（`M15-4`）**: `buses`（`kind: "group"`）に **親グループへの階層サブミックス配線（`outputBusId`、循環検出 DAG）** と **グループから Aux へのセンド（`sends` + `"send:<auxId>"` オートメーション）** を追加し、サブツリー `track_bounce`・トップレベル `stemMode: "buses"`・Hybrid CLAP FX トポロジカル順序に対応する。同時に `automation_write` に `bar`/`beat` ポイント指定と拍同期 LFO／トランジションカーブ生成器 **`generator`**（`sine` / `triangle` / `saw_up` / `saw_down` / `square` / `ramp` / `exp_rise` / `exp_fall` / `s_curve`）を追加する。
5. **ブラウザ Live DSP UI 統合・Musepack 完全往復 ＆ 48 小節変拍子ハイブリッド実曲「Prismatic Odyssey」（`M15-5`）**: ブラウザ UI に `gate-expander` / `de-esser` のライブスライダーと M15 バッジ群を統合し、M15 新フィールドのブラウザ `.musepack.zip` 双方向ラウンドトリップを保証したうえで、Surge XT 1.3.4 ＋ 6 種の実録 CC0 SFZ ＋ `wasm-fm-keys` を駆使した 48 小節・3 拍子遷移（`4/4` → `6/8` → `7/8` → `4/4`）・2 回転調・テンポランプ実曲 `tools/native/prismatic-odyssey.mjs`（`npm run demo:odyssey`）を構築・実機検証する。

`main`（M14 統合済み `bf8b997` 以降）を起点に、**M15-1 → M15-2 → M15-3 → M15-4 → M15-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 213 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。C++ CLAP ホスト（`tools/native/*.cpp`）の再ビルドを要する変更は行わず、既存の CLAP Host v9 バイナリ上で全機能を完結させること。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs` で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワード（`type`, `const`, `enum`, `minimum`, `maximum`, `exclusiveMinimum`, `minLength`, `maxLength`, `pattern`, `format`, `minItems`, `maxItems`, `prefixItems`, `items`, `required`, `properties`, `additionalProperties`, `$ref`, `anyOf`, `oneOf`, `allOf`, `if`/`then`）のみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、`.clap` パス、`pluginId`、生 SHA-256（`muse-asset://<sha256>.<ext>` 論理 URI および `assets[*].sha256` を除く）、`bindings.native` は `MuseProject IR v2` に一切保存しない。また `.musepack.zip` 内には `data:` Base64 埋め込み音声を一切残さない。
- **客観診断と編集の分離**: `audio_analyze_mix`、`harmony_analyze`、`audio_slice({ dryRun: true })`、`audio_to_midi({ dryRun: true })`、および新規 `harmony_plan({ dryRun: true })`・`audio_pitch_correct({ dryRun: true })` は完全に非破壊の読み取り専用動作とし、プロジェクト状態や Undo 履歴を一切変更しない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M15-1 — ポリフォニック和声推論・機能和声プランナー・ドラム Audio-to-MIDI** | `src/core/harmony.js` 拡張、`src/audio/analysis/chroma.js`、`src/audio/analysis/drums.js`、1-Undo `harmony_plan`、`audio_to_midi` の `mode: "drums"`。 | 機能和声生成・MIDI 和音推論・和音 WAV クロマ推論・ドラム WAV パート分類が `dryRun` と 1-Undo 適用双方で正確に動作する。 |
| **M15-2 — スケール＆転調追従 PSOLA タイムライン音声ピッチ補正** | `$defs.pitchCorrectionSpec` ＆ `$defs.clip.pitchCorrection`、`src/audio/dsp/pitch-correct.js`、1-Undo `audio_pitch_correct`。 | 有声音のピッチ誤差（セント）とスケール外ノートが劇的に減少し、無声音子音・再生長・転調追従が破綻なく動作する。 |
| **M15-3 — 外部キー `gate-expander`・`de-esser`・3 バンド自動マスタリング** | `src/audio/dsp/gate-expander.js`、`src/audio/dsp/de-esser.js`、`audio_auto_mix({ autoDeEss })`、`audio_auto_master({ glueMultiband, warmthPct })`。 | 外部キー Trance Gate（キー無音時閉鎖）・De-Esser 高域抑制・3 バンド Linkwitz-Riley マルチバンド自動マスタリングがパスする。 |
| **M15-4 — 階層コンソールバス DAG ＆ テンポ同期 LFO／カーブ生成器** | `buses[].outputBusId`（ネスト Group）＆ `buses[].sends`（Group→Aux）、`src/core/automation.js`、`automation_write({ generator })` ＆ `bar`/`beat` 対応。 | 多段サブグループ・Group→Aux センド・サブツリーバウンス・循環拒否・変拍子対応 LFO／カーブ生成が Web / CLAP / Hybrid で一致する。 |
| **M15-5 — ブラウザ Live DSP UI・Musepack 往復 ＆ 48 小節実曲「Prismatic Odyssey」** | `gate-expander` / `de-esser` UI スライダー＆ M15 バッジ、Musepack 往復保証、48 小節変拍子実曲 `prismatic-odyssey.mjs`（`npm run demo:odyssey`）。 | 全単体・ヘッドレス・ネイティブ・Surge・Hybrid 実機テストがパスし、48 小節実曲「Prismatic Odyssey」が全客観指標を達成する。 |

---

## Issue M15-1: ポリフォニック和声推論・機能和声プランナー（`harmony_plan`）＆ ドラム Audio-to-MIDI（`audio_to_midi` `mode: "drums"`）

### 概要
機能和声に基づくコード進行生成／リハモナイズ、既存 MIDI トラックからのコード＆キー推論、および和音オーディオからの 12 音クロマコード＆キー推論を行う **`harmony_plan`** を実装し、あわせて **`audio_to_midi`** に音響ドラムパーツ分類モード `mode: "drums"` を追加してください。

### やること
1. **純粋コア：MIDI 和音／キー推論 ＆ 機能和声コード進行生成（`src/core/harmony.js`）**
   - `parseChordIntervals(quality)` で生成・推論され得るすべてのコードクオリティ（既存の `major`, `minor`, `7`, `dominant7`, `maj7`, `m7`, `dim`, `dim7`, `m7b5`, `aug`, `sus2`, `sus4`, `7sus4`, `add9`, `madd9`, `6`, `m6`, `9`, `m9`, `maj9`, `11`, `m11`, `13`, `7b9`, `7#9`, `5`）が確実に解決できることを保証する。
   - `inferHarmonyFromTracks(project, { startBar = 1, endBar = project.transport.totalBars, trackIds, harmonicRhythmBeats } = {})`:
     - `trackIds` 指定時は該当トラック群（オーディオ／ドラムトラックが混ざっていれば除外、有効な有音程 MIDI トラックが 0 本または範囲内ノートが 0 件ならエラー）、未指定時は `track.kind === 'instrument'` かつ `findRouteAPatch(track.instrument.patchId)?.kind !== 'drum'` の非ミュートトラック群を対象とする。
     - `measureMap(project)` に基づき各小節を `harmonicRhythmBeats`（省略時は各小節全体＝1 小節 1 コード、指定時は小節内を拍幅で分割した `[winStart, winEnd)` Tick 窓）に区切る。
     - 各窓に重なるノートについて `weight = (overlapTicks / windowTicks) * (0.4 + 0.6 * note.velocity / 127)` を 12 ピッチクラス `chroma[0..11]` に加算し、同時に低音域（`pitch < 55` または窓内の最低発音ノート）を `bassChroma[0..11]` に集計する。無音窓は直前コードを延長（先頭無音時は現行キーの主和音）する。
     - コードテンプレート集合（`major`, `minor`, `7`, `maj7`, `m7`, `dim`, `m7b5`, `sus4`, `sus2`, `aug`, `add9`, `m9`, `maj9`）に対し、コード構成音一致スコア − 非構成音ペナルティ（特に短 9 度衝突音）＋ ベース音一致ボーナス（または十分なエネルギーを持つ別ベース音がある場合はオンコード `bass` 付与）を計算し、隣接窓間の不自然な小刻み変化を抑える遷移ボーナス付き動的計画法（Viterbi 平滑化）で最適コード列を選び、同一 `{ root, quality, bass }` が連続する隣接窓（同一小節内、または全窓で明示合併する場合）を適切に整形して `{ tick, duration, root, quality, ...(bass !== undefined && bass !== root ? { bass } : {}), confidence }` 配列を得る。
     - 全体および 4 小節単位のピッチクラス重み分布と Krumhansl-Kessler 長短プロファイル（および `dorian` / `mixolydian` / `lydian` 特性音補正）との相関係数から `detectedKey: { root, scale, confidence }` と `modulations: [{ bar, root, scale }]`（4 小節以上持続し相関が明確に逆転した転調点のみ）を返す。
   - `generateChordProgression(project, { startBar = 1, endBar = project.transport.totalBars, style = 'pop', extensionLevel = 'sevenths', harmonicRhythmBars = 1, secondaryDominants = false, tritoneSub = false, modalInterchange = false, cadence = 'authentic', seed = 1 } = {})`:
     - `measureMap(project)` と `keyAtBar(project, bar)` に従い、`startBar..endBar` の範囲で各小節のローカルキー＆拍子に適応した `960 PPQN` コード列 `{ chords, romanNumerals }` を決定論的（`seed` 固定で完全再現）に生成する：
       - 代表スタイル度数進行（長調／短調・教会旋法に自然対応）：
         - `'pop'`: `I – V – vi – IV`（短調系では `i – bVII – bVI – V` または `i – bVI – III – bVII`）
         - `'royal_road'`（王道進行）: `IV – V – iii – vi`
         - `'jazz_ii_v_i'`: `ii7 – V7 – Imaj7 – vi7`（短調では `iiø7 – V7b9 – im7 – iv7`）
         - `'neo_soul'`: `iv9 – bVII13 – Imaj9 – vi9`
         - `'cinematic'`: `i – bVI – III – bVII`（長調では `I – bVI – bVII – I` 等のドラマチック進行）
         - `'andalusian'`: `i – bVII – bVI – V7`
         - `'city_pop'`: `IVmaj7 – III7 – vi9 – ii7/V7`（または `Gm7 – C7` 相当の `v7 – I7` トゥーファイブ挿入）
       - `harmonicRhythmBars`: `0.5`（1 小節に 2 コード：小節前半／後半で分割）、`1`（既定：1 小節 1 コード）、`2`（2 小節 1 コード）。
       - `extensionLevel`: `'triads'`（三和音中心）、`'sevenths'`（`maj7`, `m7`, `7`, `m7b5`）、`'extended'`（`maj9`, `m9`, `9`, `13`, `add9`, `7b9` 等）。
       - `modalInterchange: true`: フレーズ後半のサブドミナント等を同主短調借用和音（`iv`, `bVI`, `bVII`, `iiø7`）へ音楽的に置換。
       - `secondaryDominants: true`: 次コード（`ii`, `iii`, `iv`, `V`, `vi`）へ向かう直前拍／後半拍にセカンダリードミナント `V7/target`（短和音解決時は `7b9` も可）を挿入または置換。
       - `tritoneSub: true`: ドミナント `7` コード（またはセカンダリードミナント）を半音上から解決する裏コード `root = (targetRoot + 1) % 12, quality: '7'` へ置換。
       - `cadence`: フレーズ末尾（`endBar`）を終止形 `'authentic'`（`V7 → I`）、`'plagal'`（`IV → I` / `iv → I`）、`'deceptive'`（`V7 → vi`）、`'half'`（`→ V7`）に着地させる。
2. **DOM 非依存ポリフォニック音声クロマ和音／キー推論（`src/audio/analysis/chroma.js`）**
   - 純粋 JS（DOM / Web Audio ノード / Node 非依存）で `detectAudioHarmony(channels, sampleRate, { bpm = 120, harmonicRhythmBeats = 4 } = {})` を実装する：
     - ステレオ入力を逆相保護付きモノラル化した信号に対し、対数周波数櫛形フィルタ／Goertzel・DFT バンクで `C2 (65.41 Hz) .. B6 (1975.5 Hz)`（各半音あたり中心＋`±15 cents`、または十分な周波数分解能の Hann 窓スペクトルビン集約）から倍音減衰補正付きの 12 次元 `chroma` を算出し、同時に `E1 (41.20 Hz) .. G3 (196.0 Hz)` から低域 `bassChroma` を算出する。
     - `windowSec = (60 / bpm) * harmonicRhythmBeats` ごとにクロマベクトルを集約し、上記と同じコードテンプレート＆Viterbi 遷移平滑化および Krumhansl-Kessler キー推定を実行して、`{ detectedKey: { root, scale, confidence }, chords: [{ startSec, endSec, root, quality, ...(bass !== undefined && bass !== root ? { bass } : {}), confidence }], meanConfidence }` を返す。
3. **DOM 非依存ドラム Audio-to-MIDI 分類器（`src/audio/analysis/drums.js`）**
   - 純粋 JS で `transcribeDrumsToMidi(channels, sampleRate, { sensitivity = 0.55, minSliceMs = 45, maxHits = 256 } = {})` を実装する：
     - `detectAudioSlices(channels, sampleRate, { mode: 'transients', sensitivity, minSliceMs, maxSlices: maxHits })` でオンセット区間を検出する。
     - 各ヒットのアタック窓（先頭最大 `45 ms`）に対し、双二次または状態変数フィルタで 3 帯域 RMS パワー（`low`: `35..145 Hz`, `mid`: `150..2800 Hz`, `high`: `4500..15000 Hz`）とゼロ交差率 `zcr` を計測し、さらに後続 `45..160 ms`（次オンセット手前まで）の減衰比 `tailRatio = tailRms / (attackRms + 1e-12)` を計測する。
     - 帯域比・ZCR・減衰比から決定論的に GM ドラムピッチへ分類する：
       - 低域支配（`low` が最大かつ `low > mid * 1.25 && low > high * 2.5`）→ `36` (`'kick'`)
       - 高域支配（`high > low * 2.0 && high >= mid * 0.85 && zcr > 0.14`）：`tailRatio > 0.28` なら（中域も十分伴う大音量スプラッシュ時は `49` `'crash'`、それ以外は `46` `'open-hihat'`）、短減衰なら `42` (`'closed-hihat'`)
       - 低 ZCR の中低域ピッチ減衰（`zcr < 0.085 && high < (low + mid) * 0.12`）：低域寄りなら `45` (`'low-tom'`)、中高域寄りなら `50` (`'high-tom'`)
       - 中域＋高域スナッピー帯域の広帯域バースト → 短く硬いリム系なら `37` (`'sidestick'`)、通常は `38` (`'snare'`)
     - アタック RMS から `velocity`（`1..127`）を算出し、`{ hits: [{ startSec, durationSec, pitch, piece, velocity, confidence }], pieceCounts }` を返す。
4. **MCP ツール `harmony_plan` ＆ `audio_to_midi` `mode: "drums"` 統合（`src/core/commands.js`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - **`harmony_plan`** を `toolSchemas` および `clapToolSchemas`（`assetId` を除外）に追加する（`tests/mcp-closed-loop.test.mjs` のツール一覧も更新）：
     - 引数：`mode: 'generate' | 'infer_midi' | 'detect_audio'`（必須）、`startBar?`, `endBar?`, `replaceMode: 'replace_range' | 'replace_all'`（既定 `'replace_range'`）、`applyKey: boolean`（既定 `false`）、`dryRun: boolean`（既定 `false`）、生成用（`style`, `extensionLevel`, `harmonicRhythmBars`, `secondaryDominants`, `tritoneSub`, `modalInterchange`, `cadence`, `seed`）、MIDI 推論用（`trackIds`, `harmonicRhythmBeats`）、音声推論用（`path`, `assetId`, `sourceBpm`, `harmonicRhythmBeats`；`mode === 'detect_audio'` 時は `path` または `assetId` 必須）。
     - `replaceMode === 'replace_range'` 時は `[range.start, range.end)` 外の既存 `project.harmony.chords` を境界トリミングして温存し、範囲内の新コード列とマージ・Tick 昇順ソートする。`applyKey: true` かつ `detectedKey` が得られた場合は、`startBar === 1` なら `initialKey`（および範囲内 `modulations`）を更新し、`startBar > 1` なら `startBar` への転調点を `modulations` にマージする。
     - `dryRun: true` は完全無変更で推論／生成レポート `{ mode, startBar, endBar, chords, ...(romanNumerals && { romanNumerals }), ...(detectedKey && { detectedKey }), ...(modulations && { modulations }) }` を返し、`dryRun: false` は **1 Undo** でコミットする。
   - **`audio_to_midi`** の `mode` を `choice('melodic', 'drums', 'groove_only')` に拡張し、`maxHits` / `sensitivity` オプションを受け付ける。`mode === 'drums'` 時は `transcribeDrumsToMidi` の各ヒットを `960 PPQN` ノート（長さは `Math.min(end - tick, Math.max(60, Math.round(beatTicks * 0.25)))` 等）に変換し、`targetTrackId` 省略時は新規 `kind: 'instrument'` トラック（`patchId`: 指定値、または Web/Hybrid 既定 `'sfz-acoustic-kit'`・CLAP 既定 `'basic-sine'`、`role: 'rhythm_drums'`）を作成して **1 Undo** で書き込み、`pieceCounts` を応答に含める（`dryRun: true` および `extractGroove: true` にも完全対応）。
5. **テストの追加**
   - 新規 `tests/harmony-plan.test.mjs`（`package.json` の `test:unit` および `test` に追加）＆ `tests/audio-to-midi.test.mjs`:
     - `Dm7 → G7 → Cmaj7 → Am7` の分散和音＋ベース MIDI トラックから `harmony_plan({ mode: 'infer_midi', applyKey: true })` が C メジャー（または A マイナー）キーと 4 コードのルート・クオリティを正確に復元し、Undo 1 回で元に戻ること。
     - `Dm → Bb → F → C` の 4 小節ポリフォニック和音合成 WAV から `harmony_plan({ mode: 'detect_audio', path, dryRun: true })` が各小節のルート `[2, 10, 5, 0]` とマイナー／メジャー品質を正確に検出し、セッションが無変更であること。
     - `harmony_plan({ mode: 'generate', style: 'royal_road', extensionLevel: 'extended', secondaryDominants: true, tritoneSub: true })` が生成したコード進行上で `clip_generate`（`chords` / `bassline` / `melody`）と `harmony_analyze` がエラーなく動作すること。
     - Kick (`60 Hz` ピッチドロップ) → Closed Hat (高域短ノイズ) → Snare (`200 Hz` ボディ＋スナッピーノイズ) → Open Hat (高域長減衰ノイズ) の合成ドラム WAV に対し、`audio_to_midi({ mode: 'drums', path })` が `[36, 42, 38, 46]` を正確に分類して 1-Undo で書き込むこと。

### 受け入れ条件
- [ ] `harmony_plan`（`generate` / `infer_midi` / `detect_audio` / `dryRun`）および `audio_to_midi({ mode: 'drums' })` がすべてパスする。

---

## Issue M15-2: スケール＆転調追従 PSOLA タイムライン音声ピッチ補正（`$defs.clip.pitchCorrection` ＆ `audio_pitch_correct`）

### 概要
タイムラインオーディオクリップに非破壊 PSOLA ピッチ補正 **`$defs.clip.pitchCorrection`** を導入し、無声音子音と再生長・ステレオ位相を保ったまま曲中の転調スケジュールにも自動追従してピッチ補正・セント誤差計測を行う **`audio_pitch_correct`** を実装してください。

### やること
1. **スキーマ定義（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`）**
   - `$defs.pitchCorrectionSpec` を両ファイル完全一致で追加し、`$defs.clip.properties.pitchCorrection: { "$ref": "#/$defs/pitchCorrectionSpec" }` を追加する：
     ```json
     "pitchCorrectionSpec": {
       "type": "object",
       "required": ["enabled", "strengthPct"],
       "additionalProperties": false,
       "properties": {
         "enabled": { "type": "boolean" },
         "strengthPct": { "type": "number", "minimum": 0, "maximum": 100 },
         "retuneSpeedMs": { "type": "number", "minimum": 0, "maximum": 200 },
         "preserveVibratoPct": { "type": "number", "minimum": 0, "maximum": 100 },
         "followProjectKey": { "type": "boolean" },
         "root": { "type": "integer", "minimum": 0, "maximum": 11 },
         "scale": {
           "type": "string",
           "enum": ["chromatic", "major", "minor", "dorian", "phrygian", "lydian", "mixolydian", "harmonic_minor", "pentatonic_major", "pentatonic_minor"]
         }
       }
     }
     ```
2. **DOM 非依存 PSOLA ピッチ補正＆イントネーション計測エンジン（`src/audio/dsp/pitch-correct.js`）**
   - 純粋 `Float32Array` ベースの `correctAudioChannels(channels, sampleRate, options = {})`、`measurePitchDeviation(channels, sampleRate, options = {})`、および `WeakMap` キャッシュ付き `AudioBuffer` ラッパー `correctPitchBuffer(context, buffer, options = {})` を実装する：
     - オプション：`strengthPct = 100`, `retuneSpeedMs = 25`, `preserveVibratoPct = 35`, `keySchedule = [{ offsetSec: 0, root: 0, scale: 'chromatic' }]`, `offsetSec = 0`, `durationSec`（クリップが参照する元バッファ部分区間のみを高速処理できるよう部分区間指定に対応）。
     - **有声／無声判定と YIN 追跡**: `10 ms` ホップで YIN 周期推定（`65..1400 Hz`、明瞭度閾値 `0.8` 相当）を実行し、無音・ブレス・歯擦音・破裂音などの非周期フレーム（無声音）は**一切ピッチシフトせず原音波形をそのまま維持**する。連続する有声フレーム群（同一ノートまたは滑らかなレガート区間、`>= 30 ms`）のみを補正対象ランとする。
     - **転調スケジュール対応ターゲット算出**: 各フレーム時刻 `tSec` における有効キーを `keySchedule`（`entry.offsetSec <= tSec` を満たす最後の要素；`scale === 'off'` は `'chromatic'` として扱う）から引き、そのスケールの許容ピッチクラス集合内で検出連続 MIDI 値 `midi` に最も近い整数ターゲット `targetMidi` を選ぶ。
     - **ビブラート保持＆リチューン速度平滑化**: 同一ノートラン内の中央値ピッチ `centerMidi` からの瞬間偏差 `vibrato = midi - centerMidi`（`Math.abs(vibrato) <= 0.85` 半音の範囲）に対し、補正後目標ピッチを `desiredMidi = midi + (strengthPct / 100) * ((targetMidi - midi) + (preserveVibratoPct / 100) * vibrato)` とし、フレーム間で時定数 `retuneSpeedMs`（`0` のときは即時追従＝ハードチューン）の 1 次ローパス平滑化をかけた瞬間ピッチ比 `ratio = 2 ** ((smoothedDesired - midi) / 12)` を得る。
     - **ステレオ共通ピッチマーク PSOLA 合成**: 検出周期 `period = sampleRate / freqHz` に沿って原音上の分析ピッチマーク列を置き、合成ピッチマーク間隔 `period / ratio` で進みながら半径 `~1.1 * period` の Hann 窓グレインを全チャンネル共通の読み出しオフセットで重畳加算・重み正規化し、有声ラン両端（`5 ms`）を原音とクロスフェードする。これにより**クリップ長を 1 サンプルも変えず、ステレオ定位／位相相関も崩さずにピッチのみを調律**する。
     - `measurePitchDeviation(channels, sampleRate, { keySchedule, offsetSec, durationSec })`: 有声フレームおよびセグメントごとの最近傍スケール音からの誤差（セント）を集計し、`{ voicedFrameCount, noteCount, meanAbsCents, maxAbsCents, outOfScaleNotes }` を決定論的に返す。
3. **タイムライン音声再生・コンピング・レガシー分岐統合（`src/audio/timeline-audio.js`, `src/audio/route-project.js`, `src/audio/project-render.js`, `src/core/commands.js`, `src/core/comping.js`）**
   - `project-render.js` の `isLegacyOneShot` 条件に `&& !clip.pitchCorrection?.enabled && !clip.fadeShape` を追加し、`pitchCorrection` 付きクリップが必ず `timeline-audio.js` 経路を通るようにする。
   - `route-project.js` の `browserRouteProject` で `source` が存在する場合は `transport: source.transport, harmony: source.harmony` も引き渡し、`prepareTimelineAudio` 内で各クリップ `[clip.startTick, clip.startTick + clip.durationTicks)` に対する `keySchedule`（`followProjectKey !== false` のときは `project.harmony` の `initialKey` と区間内の `modulations` 各小節開始時刻 `secondsBetweenTicks(project, clipStart, modTick)` から構築；`followProjectKey === false` のときは `[{ offsetSec: 0, root: pc.root ?? 0, scale: pc.scale ?? 'chromatic' }]`）を事前計算してクリップ情報に持たせる。
   - `startTimelineAudio` で `pitchCorrection?.enabled && pitchCorrection.strengthPct > 0` の場合、対象ソース領域に `correctPitchBuffer` を適用してから `warpAudioRegion` / `reverse` / `pitchCents` / `fadeShape` 処理へ渡す（キャッシュにより同一設定の再生成コストはゼロ）。
   - `writeAudioClip`（`commands.js`）および `compTrack`（`comping.js`）でクリップおよびセグメントの `pitchCorrection` を保持・引き継ぎできるようにする。
4. **MCP ツール `audio_pitch_correct` ＆ 既存ツール拡張（`src/core/commands.js`, `mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `audio_clip_write` と `track_comp`（および `compSegment`）にオプショナルな `pitchCorrection` を追加する。
   - 新規 MCP ツール **`audio_pitch_correct`**（`toolSchemas` に追加；タイムラインオーディオ機能のため `clapToolSchemas` には含めない。これによりツール総数は Web/Hybrid **32 件**、CLAP **25 件** となる）を公開する：
     - 引数：`trackId?`: `string`, `clipId?`: `string`, `startBar?`: `bar`, `endBar?`: `bar`, `path?`: `string`, `assetId?`: `string`, `enabled`: `boolean`（既定 `true`）, `strengthPct`: `0..100`（既定 `85`）, `retuneSpeedMs`: `0..200`（既定 `25`）, `preserveVibratoPct`: `0..100`（既定 `35`）, `followProjectKey`: `boolean`（既定 `true`）, `root?`: `0..11`, `scale?`: `enum`, `dryRun`: `boolean`（既定 `false`）。
     - `trackId` 指定時は対象 `audio` トラック上の該当オーディオクリップ群（`clipId` または `startBar..endBar` 重複クリップ、未指定なら全オーディオクリップ；0 件ならエラー）のソース PCM と各クリップ位置の `keySchedule` を解決し、補正前後の `measurePitchDeviation` を計測する。`dryRun: true` に限り `trackId` なしの単体 `path` / `assetId` 診断も許可する。
     - `dryRun: false` 時は **1 Undo**（`ProjectSession.setAudioPitchCorrection`）で対象クリップ群へ `pitchCorrection` を書き込み、`{ trackId, clipCount, voicedFrameCount, noteCount, meanAbsCentsBefore, meanAbsCentsAfter, outOfScaleNotesBefore, outOfScaleNotesAfter, pitchCorrection }` を返す。
5. **テストの追加**
   - 新規 `tests/pitch-correct.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs`:
     - `+38 cents` / `-42 cents` ずれた有声音と無声音ノイズバースト（子音模擬）を含む合成ボーカル風 WAV に対し、`audio_pitch_correct({ strengthPct: 100, retuneSpeedMs: 5 })` で `meanAbsCentsBefore > 30` から `meanAbsCentsAfter < 6` へ改善し、無声音区間の波形 RMS・スペクトルが変化せず、Undo 1 回で元に戻ること。
     - 1〜2 小節が `C major`（`F natural` 許容）、3〜4 小節で `G lydian` / `G major`（`F#` 許容・`F natural` スケール外）へ転調するプロジェクト上の 4 小節通し `F4 + 10 cents` 持続／フレーズ音声クリップ（`followProjectKey: true`）をヘッドレス `OfflineAudioContext` でレンダリングした際、前半 1〜2 小節は `F4 (65)` に、後半 3〜4 小節は `F#4 (66)` に自動調律され、`outOfScaleNotesAfter === 0` となること。

### 受け入れ条件
- [ ] `$defs.clip.pitchCorrection` の Dual Schema Parity、転調追従 PSOLA レンダリング、および 1-Undo `audio_pitch_correct`（`dryRun` 含む）がすべてパスする。

---

## Issue M15-3: 外部キー対応 `gate-expander`・スプリット帯域 `de-esser`・3 バンド Linkwitz-Riley 自動マスタリング

### 概要
外部キー（`sidechainSourceId`）対応のノイズゲート／トランスゲート **`gate-expander`** と歯擦音・高域刺さり抑制 **`de-esser`** を Web M4 AudioWorklet に追加し、`audio_auto_mix` の `autoDeEss` と `audio_auto_master` の 3 バンド `glueMultiband` ＋ `warmthPct` を完成させてください。

### やること
1. **新規 Web M4 AudioWorklet DSP：`gate-expander` ＆ `de-esser`（`src/core/effect-params.js`, `src/audio/dsp/gate-expander.js`, `src/audio/dsp/de-esser.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `effect-params.js`:
     - `effects` および `AUX_WEB_EFFECTS` に `'gate-expander'` と `'de-esser'` を追加し（`transient-shaper` は引き続き Track/Group 専用を維持）、`SIDECHAINABLE_EFFECTS` を `new Set(['clap-fx', 'dynamic-eq', 'vca-compressor', 'gate-expander', 'de-esser'])` に拡張する：
       - `'gate-expander'`:
         - `thresholdDb`: `[-36, -80, 0]`
         - `rangeDb`: `[-40, -80, 0]`（閉鎖時の最大減衰量、負の dB 値）
         - `ratio`: `[4, 1, 20]`
         - `hysteresisDb`: `[3, 0, 12]`
         - `attackMs`: `[1.5, 0.1, 50]`
         - `holdMs`: `[40, 0, 500]`
         - `releaseMs`: `[120, 5, 1000]`
         - `lowCutHz`: `[80, 20, 4000]`
         - `highCutHz`: `[12000, 500, 20000]`
         - `mixPct`: `[100, 0, 100]`
         - ※ `normalizeEffectParams`（または `validateEffectSettings`）で `gate-expander` の `lowCutHz >= highCutHz` 指定時は明快なエラーを投げる。
       - `'de-esser'`:
         - `frequencyHz`: `[6500, 2000, 16000]`
         - `q`: `[1.6, 0.3, 8]`
         - `thresholdDb`: `[-24, -60, 0]`
         - `maxReductionDb`: `[8, 0, 24]`
         - `attackMs`: `[1.2, 0.1, 30]`
         - `releaseMs`: `[45, 5, 300]`
         - `mixPct`: `[100, 0, 100]`
   - `src/audio/dsp/gate-expander.js`（`createGateExpander(sampleRate, params, { externalSidechain = false } = {})`）:
     - `detector = externalSidechain ? sidechain : input`。`externalSidechain === true` で `sidechain` が未接続または無音のときは検出レベル `0`（閉鎖状態＝`rangeDb` 減衰）とし、**絶対に `input` 自己検出へフォールバックしない**。
     - 検出信号に 1 次ハイパス（`lowCutHz`）＋ 1 次ローパス（`highCutHz`）をかけたステレオリンクピーク／RMS から検出レベル `levelDb` を得る。
     - 開状態フラグ `open` と残りホールドサンプル数 `holdFrames` を持ち：
       - 現在閉じていて `levelDb >= thresholdDb` になったら `open = true`, `holdFrames = Math.round(holdMs * sampleRate / 1000)`。
       - 現在開いていて `levelDb >= thresholdDb - hysteresisDb` なら `holdFrames = Math.round(holdMs * sampleRate / 1000)` を更新；下回った場合は `holdFrames > 0` の間は開状態を維持し、`holdFrames === 0` になった時点で `open = false` に遷移する。
     - 目標減衰量 `targetDb` は、`open` 時は `0 dB`、閉鎖／減衰時はダウンワードエキスパンション `Math.max(rangeDb, Math.min(0, (levelDb - (thresholdDb - hysteresisDb)) * (ratio - 1)))`（無音時は `rangeDb`）とし、線形ゲイン上で `attackMs`（開く方向）／`releaseMs`（閉じる方向）の 1 次スムージングをかけてクリックゼロで開閉し、`mixPct` でドライ信号とブレンドする（`mixPct === 0` 時は完全バイパス）。
   - `src/audio/dsp/de-esser.js`（`createDeEsser(sampleRate, params, { externalSidechain = false } = {})`）:
     - `detector = externalSidechain ? sidechain : input` に対して `frequencyHz` / `q` の 2 次バンドパスフィルタで歯擦音帯域電力を検出し、`attackMs` / `releaseMs` エンベロープが `thresholdDb` を超えた分だけ最大 `maxReductionDb` までの動的 RBJ ピーキングカットフィルタを `input` に適用して `mixPct` で並列ブレンドする（低中域の位相・レベルを一切損なわないスプリット帯域相当動作；`externalSidechain && cut === 0` または `mixPct === 0` 時は無減衰通過）。
   - `route-effects.worklet.js`: `processors` に `'gate-expander': createGateExpander`, `'de-esser': createDeEsser` を登録し、`"fx:<id>:<param>"` オートメーションにも自動対応させる。
2. **`audio_auto_mix` の `autoDeEss` ＆ `audio_auto_master` の 3 バンド `glueMultiband` ＋ `warmthPct`（`mcp/auto-mix.mjs`, `mcp/auto-master.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `audio_auto_mix`:
     - スキーマにオプショナルな `autoDeEss: boolean`（実装既定値 `false`：既存呼び出しの出音・テストを 100% 不変に保つ）を追加する。
     - `autoDeEss === true` のとき、可聴ステムのうち高域突出（`Number.isFinite(stem.bandRmsDbfs?.brilliance_6k_12k)` かつ `stem.bandRmsDbfs.brilliance_6k_12k > -28` かつ `(stem.bandRmsDbfs.brilliance_6k_12k - (stem.bandRmsDbfs.mid_400_2k ?? -60) > -4 || (stem.bandRmsDbfs.presence_2k_6k ?? -60) - (stem.bandRmsDbfs.mid_400_2k ?? -60) > 2)`）を満たすトラックの `channel.inserts` に `{ id: 'auto-deess', type: 'de-esser', enabled: true, params: { frequencyHz: 6800, q: 1.6, thresholdDb: -26, maxReductionDb: 6, attackMs: 1.2, releaseMs: 45, mixPct: 100 } }` を挿入／更新する。
   - `audio_auto_master`:
     - スキーマにオプショナルな `glueMultiband: boolean`（既定 `false`）および `warmthPct: { type: 'number', minimum: 0, maximum: 100 }`（省略時は既存 `master.quality` を変更しない）を追加する。
     - `warmthPct !== undefined` のとき、`master.quality = { ...master.quality, oversample: warmthPct > 0 ? (master.quality?.oversample && master.quality.oversample !== 'none' ? master.quality.oversample : '2x') : (master.quality?.oversample ?? 'none'), saturation: { enabled: warmthPct > 0, warmth: warmthPct } }` を設定する。
     - `glueMultiband === true` のとき、`before` の測定値（`rmsDbfs` / `crestFactorDb` / `bandRmsDbfs`）に基づき `master.multiband = { enabled: true, lowHz: 160, highHz: 3200, bands: [...] }`（4 次 Linkwitz-Riley 3 バンド：低域のタイトな引き締め・中域の穏やかなグルー・高域のピーク抑制、各バンドレシオ `1.8..2.5` 程度の音楽的設定）を構成したうえで、後段の Maximizer 反復ソルバにより `targetLufs ± 0.3 LU` かつ `truePeakDbtp <= ceilingDbtp + 0.05 dB` へ収束させて **1 Undo** で適用する。
3. **テストの追加**
   - `tests/route-effects.test.mjs` & `tests/headless-render.test.mjs` & `tests/mcp-tools.test.mjs`:
     - `gate-expander` が閾値以下のノイズフロアを `rangeDb` どおり減衰させ、`holdMs` と `hysteresisDb` により境界付近の信号でチャタリングを起こさないこと。
     - 持続パッドトラックに外部 8 分音符パルスを `sidechainSourceId` とする `gate-expander`（Trance Gate）を挿した際、パルス発音区間のみパッドが開き、キートラックをミュートするとパッドが完全に閉じること。
     - `200 Hz` 基音＋`7.5 kHz` 強バーストを持つ信号に対し、`de-esser` が `200 Hz` 基音レベルを `±0.2 dB` 以内に保ったまま `7.5 kHz` バーストを `4 dB` 以上減衰させること。
     - 実ブラウザ上で `audio_auto_mix({ autoDeEss: true })` と `audio_auto_master({ targetLufs: -13, ceilingDbtp: -1, glueMultiband: true, warmthPct: 25 })` が目標ラウドネス・True Peak に 1-Undo で収束すること。

### 受け入れ条件
- [ ] `gate-expander`（自己検出＆外部キー Trance Gate）、`de-esser`、`autoDeEss`、および `glueMultiband` / `warmthPct` 自動マスタリングがすべてパスする。

---

## Issue M15-4: 階層コンソールバス（サブグループ `outputBusId` ＆ Group-to-Aux `sends`）＋ テンポ同期 LFO／カーブオートメーション生成

### 概要
Group Bus から親 Group Bus への多段サブグループ配線（`buses[].outputBusId`）と Group Bus から Aux Bus へのセンド（`buses[].sends`）を全レイヤー（スキーマ DAG 検証・Web Audio・バウンス・バスステム・Hybrid CLAP FX）で完成させ、あわせて `automation_write` に変拍子対応のテンポ同期 LFO／トランジションカーブ生成器 **`generator`** と `bar`/`beat` 指定を追加してください。

### やること
1. **階層コンソールバススキーマ＆ DAG 循環検査（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/schema-v2.js`, `src/core/effect-params.js`, `src/core/commands.js`, `mcp/tools/schemas.mjs`）**
   - `buses.items.properties` に両スキーマ完全一致で以下を追加する：
     - `outputBusId`: `{ "type": "string", "minLength": 1 }`
     - `sends`: `{ "$ref": "#/$defs/channelStrip/properties/sends" }`
   - `bus_configure`（`mcp/tools/schemas.mjs`）および `configureBus`（`src/core/commands.js`）で `outputBusId` と `sends` を受け付けて更新できるようにする。
   - `validateProjectV2` / `validateEffectSettings` で以下のコンソールルーティング不変条件を厳密検査する：
     - `bus.kind === 'aux'` のバスに `outputBusId !== undefined && outputBusId !== 'master'` または空でない `sends` が指定された場合はエラーを投げる（Aux は常に Master 直結）。
     - `bus.kind === 'group'` の `outputBusId` は省略、`'master'`、または実在する別の `kind === 'group'` バス ID のみ許可する（未定義 ID・Aux ID・自己参照はエラー）。Group の親子チェーンを深さ最大 `8` 段まで追跡し、閉路があれば `Circular bus routing` エラーを投げる。
     - `bus.kind === 'group'` の `sends` は実在する `kind === 'aux'` バス ID のみを対象とし、同一グループ内の重複 `busId` を拒否する。また `bus.automation` 上の `'send:' + auxId` / `'reverbSend'` / `'delaySend'` も許可する。
     - `validateEffectSettings` のサイドチェイン依存グラフにおいて、親グループは直接の子トラックだけでなく子グループにも依存し、Aux バスはトラックからの send だけでなく Group からの `sends`（および Group の send オートメーション）にも依存するように辺を張り、**「親グループ（または Group send 先の Aux）の出力を上流の子グループ／子トラックの `sidechainSourceId` に戻す」クロス循環**も `Circular FX sidechain` として確実に拒否する。
2. **Web Audio・マイグレーション・バウンス・バスステム・Hybrid CLAP FX 対応（`src/core/migrate-v1.js`, `src/audio/route-project.js`, `src/audio/render-engine.js`, `src/audio/project-render.js`, `mcp/backends/hybrid.mjs`）**
   - `migrate-v1.js` & `route-project.js`:
     - `folder` に `parentFolderId`（親グループの folder ID）、`sends`（レガシー `reverbSend` / `delaySend` と `preFader`）、`routeSends`（カスタム Aux センド）を持たせて V1 ⇔ V2 双方向変換で保持する。
     - `prepareProjectRouteAudio` の `auxRoutes` 構築で、`sends` マップ（トラック→センド設定）に加えて `groupSends` マップ（`folder` → `{ gain, pre, points }`）を構築する。
   - `render-engine.js`:
     - 祖先フォルダの推移的ミュート／ソロ判定ヘルパを導入する：あるフォルダまたはトラックは、自身または親以上の祖先フォルダのいずれかが `mute: true` ならミュート扱いとし、`solo` 判定ではソロされたフォルダの配下サブツリー全体（およびその信号を通す親以上の祖先バス経路）を可聴とする。
     - `syncFolderMix` で各フォルダの `dry` ストリップについて、インサート群 → EQ（`busInput`）の後・フェーダー（`dry.gain`）の手前に `dry.postInsertTap` ノードを置き、`parentFolder` が存在する場合は `dry.output`（およびレガシー `reverbSend` / `delaySend` サブバス）を `outputDestinations` ではなく `parentBuses` の入力へ接続する（バウンス対象ルートフォルダとして切り出されている場合は `c.destination`／`outputDestinations` へ出す）。
     - Group `sends`: カスタム `auxRoutes`（`syncAux`）およびレガシー `reverb` / `delay` Aux バスに対し、各送信元 `folder` の `send.pre ? dry.postInsertTap : dry.output` からゲイン＋オートメーション付きタップを Aux 入力へ接続する。
     - 外部サイドチェインの `keyOnly` 解決で、Group キーが子グループを持つ場合も配下サブツリーの非ミュート全トラックを推移的に解決する。
   - `project-render.js`:
     - `bounce?.sourceId` が Group Bus を指す場合、その Group と配下の非ミュート子孫 Group サブツリー（`subtreeFolders`）およびそこに属する非ミュート全トラックを収集してレンダリングする（対象ルート Group の `parentFolderId` はバウンス時に切り離して単体出力を得る）。
     - `stemMode === 'buses'` では Master 直下のトップレベル Group（`!bus.outputBusId || bus.outputBusId === 'master'`）のみをそれぞれ配下サブツリー込みで 1 本のバスステムとして書き出し、いずれの Group にも属さない Master 直結トラックを個別ステムとして書き出す（子サブグループと親グループの二重計上を防止）。
     - `includeReturns === true` の Aux リターン出力判定で、トラック直接センドだけでなく有効な Group `sends` によって駆動されている Aux バスも漏れなく出力する。
   - `mcp/backends/hybrid.mjs`:
     - `groups` 抽出で「直接の子トラックまたは有効な子孫サブグループに非ミュートトラックを持つ `clap-fx` 付き Group」を対象に含め、**トポロジカル順（子グループ → 親グループ）** で `processGroup` を実行する（`getKey` でグループがサイドチェインキーになる場合も配下の子トラック・子グループの `clap-fx` を先に解決する）。
     - `auxes` 抽出でもトラック直接センドに加えて非ミュート Group からの `sends`／センドオートメーションを判定対象に含める。
3. **純粋コア・テンポ同期 LFO／カーブオートメーション生成器（`src/core/automation.js`, `src/core/commands.js`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - 新規純粋コアモジュール `src/core/automation.js` に `generateAutomationPoints(project, options)` を実装する：
     - 引数：`startBar`, `endBar`, `shape`: `'sine' | 'triangle' | 'saw_up' | 'saw_down' | 'square' | 'ramp' | 'exp_rise' | 'exp_fall' | 's_curve'`, `minValue`, `maxValue`, `rateBeats`（周期 LFO 5 種 `'sine' | 'triangle' | 'saw_up' | 'saw_down' | 'square'` では正の数値、未指定時は既定 `1` 拍；トランジション 4 種 `'ramp' | 'exp_rise' | 'exp_fall' | 's_curve'` は区間全体 `[start, end]` にわたる単一スイープ）, `phaseDeg = 0`（`0..360`）, `dutyCycle = 0.5`（`0.05..0.95`, `'square'` 用）, `stepsPerCycle = 16`（`4..64`, 連続曲線のサンプル分割数）。
     - `measureMap(project)` を用いて変拍子区間でも拍位相（ローカル小節の `beatTicks` 基準の累積拍位置）を正確に積分し、`[range.start, range.end]` 内の整数 `960 PPQN` `tick` ポイント配列 `[{ tick, value, interp }]`（同一 `tick` 重複なし、昇順）を返す：
       - `'square'`: ハイ区間 `maxValue` とロー区間 `minValue` の遷移点のみを `interp: 'step'` で出力。
       - `'saw_up'` / `'saw_down'`: 各周期の始点と終点直前（`nextCycleTick - 1`）を `interp: 'linear'` で結び、垂直リセットをスルーレートなしに表現。
       - `'sine'` / `'triangle'`: 1 周期あたり `stepsPerCycle` 点の `interp: 'linear'` で滑らかに標本化。
       - `'ramp'`（線形 `minValue → maxValue`）、`'exp_rise'`（下方に溜めて終盤で急上昇：$u^3$ 等）、`'exp_fall'`（$1 - (1 - u)^3$ または $(1 - u)^3$ で `maxValue`／`minValue` 間を指数減衰；※全トランジションで `u = 0 → minValue`, `u = 1 → maxValue` に統一し、逆向き下降スイープは `minValue > maxValue` 指定で直感的に表現できるようにすること！つまり `value = minValue + (maxValue - minValue) * curve(u)` とすれば上昇・下降のどちらも一貫して扱える）、`'s_curve'`（`interp: 'bezier'` または $u^2(3 - 2u)$ 分割）。
   - `automation_write`（`mcp/tools/schemas.mjs` & `src/core/commands.js`）を拡張する：
     - `points` の各要素で `{ tick }` だけでなく `{ bar, beat }` 指定（`rangePoint` による `960 PPQN` 変換）を受け付ける。
     - `points` と `generator` の少なくとも一方を必須（`anyOf: [{ required: ['points'] }, { required: ['generator'] }]`）とする。`generator` 指定時は生成区間 `[genRange.start, genRange.end)`（または終端点を含む場合は `<= genRange.end`）の既存ポイントを自動クリアした上で生成ポイントを書き込み、さらに明示 `points` が併記されていれば後勝ちで上書きマージする。`project_batch_edit` 内でもそのまま使えるようにする。
4. **テストの追加**
   - 新規 `tests/console-routing-lfo.test.mjs`（`test:unit` および `test` に追加）＆ `tests/headless-render.test.mjs` & `tests/clap-backend.test.mjs`:
     - `Group A → Group B → Group A` のバス循環、Aux への `outputBusId` / `sends` 指定、および「親グループ `drums-master` を子トラック `kick` の `vca-compressor.sidechainSourceId` に指定する」クロス循環がいずれも `validateProjectV2` で拒否されること。
     - `kick` + `snare` → `drums-core`、`hats` → `drums-top`、両サブグループ → `drums-master`（`bus-limiter` 付き＋Aux `room` への `sends` 付き）の階層プロジェクトにおいて、`drums-master` のミュートが配下全体に効き、`track_bounce({ sourceId: 'drums-master' })` が両サブグループ合算音をバウンスし、`stemMode: 'buses', includeReturns: true` が `drums-master` と `room` を二重計上なく出力すること。
     - `4/4` と `7/8` を跨ぐプロジェクトで `automation_write({ targetId, param: 'pan', generator: { startBar: 1, endBar: 4, shape: 'sine', rateBeats: 1, minValue: -0.8, maxValue: 0.8 } })` および CLAP v9 `"synth:*"` パラメータへの `'exp_rise'` スイープが期待どおりの `960 PPQN` ポイント列を生成してレンダリングに反映されること。

### 受け入れ条件
- [ ] 階層サブグループ `outputBusId`、Group-to-Aux `sends`、サブツリーバウンス＆バスステム、および `automation_write` の `generator` / `bar`・`beat` 指定がすべてパスする。

---

## Issue M15-5: ブラウザ Live DSP UI・Musepack 完全往復 ＆ 48 小節変拍子ハイブリッド実曲「Prismatic Odyssey」

### 概要
ブラウザ UI に `gate-expander` / `de-esser` のリアルタイムスライダーと M15 ルーティング／ピッチ補正バッジを統合して `.musepack.zip` 双方向ラウンドトリップを完結させ、Milestone 15 の全機能を結集した **48 小節・3 拍子遷移・2 回転調のハイブリッド実曲「Prismatic Odyssey」** を構築・実機検証してください。

### やること
1. **ブラウザ Live DSP UI ＆ M15 バッジ ＆ Musepack 完全往復（`src/main.js`, `src/ui/project-v2.js`）**
   - `src/main.js`:
     - `ROUTE_EFFECT_LABELS` および `mountRouteTrackEffects` のレンジスライダー生成対象リストに `['gate-expander', 'ゲート / エキスパンダー']` と `['de-esser', 'ディエッサー']` を追加し、ブラウザ再生中のリアルタイムパラメータ操作と IR v2 / Musepack エクスポートに対応する。
     - `mountTimelineRouteBadges`（およびバス表示）に M15 バッジを追加する：
       - `Pitch Corrected`（`sourceTrack?.clips?.some(c => c.pitchCorrection?.enabled)` 時）
       - `Trance Gate`（外部キー付き有効 `gate-expander` 存在時）／`Gate`（自己検出有効 `gate-expander` 存在時）
       - `De-Esser`（有効 `de-esser` 存在時）
       - `Subgroup` / `Group Send`（Group Bus に親 `outputBusId` や `sends` が設定されている場合、対応トラック／グループバッジまたはステータスで確認可能にする）
   - `src/ui/project-v2.js`:
     - `exportBrowserProjectV2` でオーディオクリップの `pitchCorrection`、ならびに Group Bus の階層 `outputBusId`（削除済みバス参照時は安全に除去）と `sends` が欠落せず保持され、`writeMusepack` → `readMusepack` → MCP `project_manage({ action: 'load' })` で完全往復できることを保証する。
2. **総合実曲ショーケース「Prismatic Odyssey」（`tools/native/prismatic-odyssey.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:odyssey": "node tools/native/prismatic-odyssey.mjs"` を追加する。
   - **48 小節・124→132 BPM 線形テンポランプ・2 回転調（`E minor` → 17 小節 `G lydian` → 37 小節 `E major` ピカルディ／王道フィナーレ）・3 拍子遷移（`4/4` → 25–30 小節 `6/8` → 31–36 小節 `7/8` → 37–48 小節 `4/4`）・14 トラック以上** のフラッグシップ実曲「Prismatic Odyssey」を MCP ツール群のみで構築する：
     - **`harmony_plan` ＆ `audio_to_midi({ mode: 'drums' })`**:
       - セクションごとに `harmony_plan({ mode: 'generate', ... })`（`cinematic` / `royal_road` / `jazz_ii_v_i` 等、テンション＆セカンダリードミナント活用）で和声進行を設計して 6 種の実録 CC0 SFZ（`sfz-grand-piano`, `sfz-electric-bass`, `sfz-acoustic-guitar`, `sfz-brass-ensemble`, `sfz-strings-ensemble`, `sfz-acoustic-kit`）・`wasm-fm-keys`・Surge XT パッチ群を作曲。
       - バウンスした和音ステムに対して `harmony_plan({ mode: 'detect_audio', assetId, dryRun: true })` でポリフォニッククロマ和音検出の整合性を検証し、さらにバウンスしたドラムブレイクから `audio_to_midi({ mode: 'drums', assetId, extractGroove: true })` でパーカッション／レイヤードラムパートを自動抽出・重ね合わせする。
     - **転調跨ぎソロ音声テイクの `audio_pitch_correct` ＆ `track_comp`**:
       - 意図的に微細なピッチ揺らぎ／オフスケール経過音を含めてバウンスした複数ソロリード音声テイク（転調境界を跨ぐ区間を含む）に対し、`audio_pitch_correct({ followProjectKey: true, strengthPct: 90, retuneSpeedMs: 18 })` を適用して `meanAbsCentsAfter < meanAbsCentsBefore` かつ `outOfScaleNotesAfter === 0` を確認し、`track_comp`（`fadeShape: 'equal_power', crossfadeMs: 25, muteSources: true`）でコンピングする。
     - **外部キー Trance Gate・階層コンソールサブグループ・Group-to-Aux センド・テンポ同期 LFO**:
       - リズムトリガートラックを `sidechainSourceId` とする **`gate-expander`（Trance Gate）** を Surge XT `synth-pad` に挿入して立体的なリズミックパッドを構築する。
       - 階層サブグループ（例：`drums-core` + `drums-top` → `drums-master`、`strings` + `brass` → `orchestra` → `ensemble`）と **Group-to-Aux `sends`**（`synths` および `ensemble` グループから `sky` Surge XT Effects CLAP Reverb およびダッキング付き `tape` `stereo-delay` Aux バスへのグループ一括センド）を構成する。
       - `catalog_search_sounds` で探索した Surge XT `"synth:*"` パラメータやパン・センドに対し、`automation_write({ generator: ... })`（拍同期 `'sine'` LFO およびドロップ前の `'exp_rise'` ライザースイープ）を適用する。
     - **`audio_auto_mix({ autoMonoBass: true, autoDeEss: true })` → `audio_auto_master({ targetLufs: -13, ceilingDbtp: -1, glueMultiband: true, warmthPct: 26 })` → `audio_analyze_mix({ includeSections: true, includeBarMetrics: true, includeStems: true })`**:
       - `harmony_analyze` で `avoid_b9 === 0` を検証し、成果物一式（`.muse.json` + `.assets/`、**`.musepack.zip`**、`.wav`、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`［`stemMode: "buses", includeReturns: true`］、`-analysis.json`）を書き出す。
   - `tests/hybrid.test.mjs` & `tests/musepack-bounce.test.mjs` に統合テストを追加し、以下を検証する：
     - `Prismatic Odyssey` の `.muse.json` / `.musepack.zip` にローカルパス・Base64・`.clap` パス・`pluginId` が一切含まれず、`totalBars === 48`、`6/8` ＆ `7/8` 変拍子、階層 Group `outputBusId`、Group `sends`、外部キー `gate-expander`、`de-esser`（または `auto-deess`）、`$defs.clip.pitchCorrection`、`master.multiband.enabled === true`、および生成 LFO／スイープオートメーションが含まれること。
     - `report.bars.length === 48`、`master.findings` の `phase-cancellation` およびクリッピングが `0` 件、`harmony_analyze` の `avoid_b9` が `0` 件、Section Lift（クライマックス対イントロ）`>= 4.0 LU`、全体 `-13.0 ± 0.4 LUFS`、True Peak `<= -0.95 dBTP`。
     - 新規 `SessionStore` で `Prismatic-Odyssey.musepack.zip` を `load` して再解析した際、LUFS 差 `< 0.05 LU` で完全再現され、かつブラウザ `writeMusepack` ⇔ `readMusepack` でも M15 新フィールドが欠落しないこと。
3. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - MCP 全 32 ツール（CLAP 25 ツール）一覧、`harmony_plan`、`audio_to_midi` `mode: "drums"`、`audio_pitch_correct`、`gate-expander` ＆ `de-esser`、3 バンド `glueMultiband` マスタリング、階層コンソールバス＆テンポ同期 LFO `generator`、および `npm run demo:odyssey` の説明を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
