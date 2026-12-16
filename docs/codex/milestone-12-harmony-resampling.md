# Milestone 12 — 表現力エンジン（CC64 ペダル・奏法・チョーク/RR）・純粋コア和声＆生成作曲・EQ/DSP オートメーション＆共有 Aux CLAP FX・ポータブル `.musepack.zip` ＆リサンプリング（M12-1 〜 M12-5）

## 目標

Milestone 11 で完成した WSOLA オーディオワープ・SMF `960 PPQN` インポート・CLAP Host v8 2 入力サイドチェイン・`user-sampler`・`audio_auto_mix` → `audio_auto_master` 二段閉ループ基盤（全 174 テスト）の上に、商用 DAW 水準の演奏表現、純粋コア和声理論に基づく生成作曲、Web/CLAP 統合オートメーション＆共有 Aux CLAP 空間 FX、外部オーディオ資産の完全ポータブル永続化と内部リサンプリングを完成させる：

1. **表現力エンジンの完成（`M12-1`）**: Route A（SFZ / `user-sampler` / WASM FM / 内蔵音源）での **`CC64` サステインペダル保持・踏み替え**、`note.articulation` / `instrument.articulation` 奏法制御（Route A & CLAP v4/v5 共通）、および `user-sampler` の **チョークグループ（`group` / `offBy`）・ラウンドロビン（`seqLength` / `seqPosition`）・ベロシティ追従・リリーストリガー・ゾーン別奏法切替** 対応。
2. **純粋コア音楽理論・ボイシング・生成作曲（`M12-2`）**: `docs/architecture.md` で構想されていた Layer 1 `src/core/harmony.js` を純粋 JS で実装し、モーダルスケール・転調・拡張テンションコード解決・最小声部移動ボイシングに基づく `960 PPQN` パターン生成ツール **`clip_generate`**（`chords` / `arpeggio` / `bassline` / `drums`）と非破壊の客観和声診断ツール **`harmony_analyze`** を追加。
3. **動的 EQ / Web-FX オートメーション・新規ステレオ M4 DSP・共有 Aux バス `clap-fx`（`M12-3`）**: CLAP FX と同一記法の **`"fx:<insertId>:<paramName>"` Web Worklet オートメーション**、トラック／バス／マスターの **`"eq:<bandIndex>:freqHz|gainDb|q"` フィルタースイープ**、Route A 代替シンセでの動的 `macro1` / `macro2` オートメーション、新規ステレオ M4 Worklet **`stereo-chorus`・`saturator`**、および複数トラックからセンド共有できる **Aux バス `clap-fx`** 対応。
4. **ポータブル資産バンドル（`.assets/` ＆ `.musepack.zip`）＆ リサンプリング（`track_bounce`）（`M12-4`）**: `.muse.json` のゼロ Base64・ゼロ絶対パス原則を厳守したまま別セッション／別マシンで外部 `muse-asset://` 資産を自動復元できる **隣接 `<stem>.assets/` サイドカー＆単一ファイル `.musepack.zip` 入出力** と、任意のトラック／グループ区間を 1-Undo でタイムライン Audio トラックへ再録音する **`track_bounce`**（逆再生スウェルや再サンプラー化などのリサンプリング制作を解禁）。
5. **ブラウザ UI 統合 ＆ 36 小節ハイブリッド実曲「Luminous Cathedral」（`M12-5`）**: ライブ DSP UI への `stereo-chorus` / `saturator` 追加、ブラウザでの `.musepack.zip` 直接読込、M12 バッジ表示、および転調・生成伴奏・リサンプリング逆再生スウェル・共有 Aux `Surge XT Effects` を統合した 36 小節ショーケースの構築。

`main`（M11 統合済み `64789f4` 以降）を起点に、**M12-1 → M12-2 → M12-3 → M12-4 → M12-5** の順で 1 件ずつ段階コミット（または PR）を作成する。既存の全 174 テストおよび `tests/fixtures/demo-baseline.json` のゴールデンパリティは 100% 維持する。

---

## 共通ガードレール（全 Issue 厳守）

- **スキーマ二重定義の完全一致**: `docs/project-ir-v2.schema.json` と `src/core/schema-v2-rules.js` は `tests/migrate-v1-v2.test.mjs`（`browser validation rules match every constraint in the documented schema`）で `assert.deepEqual` 検査されている。スキーマ変更時は必ず両ファイルを同一キー・同一制約で同時更新し、`src/core/schema-v2.js` の `validateSchema` がサポートするキーワードのみを使用すること。
- **ゼロビルド ESM ＆ 4 層依存規約**: `src/**/*.js` 内はすべて `.js` 拡張子付きの相対 `import` のみとし、`node:*` や npm パッケージを一切持ち込まない。`src/core/*` は DOM / Web Audio / Node 非依存、`src/audio/*` は DOM / Node 非依存を厳守する。
- **エンジン非依存・ポータブル IR v2**: ローカルファイルパス、Base64 波形、`.clap` パス、生 SHA-256（`muse-asset://<sha256>.<ext>` 論理 URI を除く）、`bindings.native` は `MuseProject IR v2` に一切保存しない。
- **客観診断と編集の分離**: `audio_analyze_mix` および新規 `harmony_analyze` は完全に非破壊の読み取り専用ツールとし、プロジェクト状態を一切書き換えない。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M12-1 — 表現力エンジン（Route A `CC64`・奏法・`user-sampler` Choke/RR）** | `src/core/articulation.js`、Route A 全音源での `CC64` ペダル保持＆踏み替え、Route A / CLAP 共通の奏法変換、`samplerZone` の `group` / `offBy` / `seqLength` / `seqPosition` / `velTrackPct` / `trigger` / `articulation`。 | `CC64` ペダル保持で `sfz-grand-piano` の短音符がペダル解放まで持続し、`staccato` / `legato` / `marcato` と `user-sampler` の Open→Closed Hat チョーク＆ラウンドロビンが検証される。 |
| **M12-2 — 純粋コア音楽理論・ボイシング・生成作曲** | モーダルスケール拡張、`src/core/harmony.js`、生成編集ツール `clip_generate`（`chords` / `arpeggio` / `bassline` / `drums`、`project_batch_edit` 対応）、非破壊検査ツール `harmony_analyze`。 | 変拍子・転調・テンションコード進行上で 4 パターンすべてが `960 PPQN` 生成＆1-Undo 復元でき、`harmony_analyze` がスケール外／短 9 度衝突ノートを正確に検出する。 |
| **M12-3 — EQ / Web-FX オートメーション・新規ステレオ DSP・共有 Aux `clap-fx`** | `stereo-chorus` ＆ `saturator` Worklet、Web M4 `"fx:<id>:<param>"` ＆ `"eq:<band>:freqHz|gainDb|q"` ＆ Route A `macro1..2` オートメーション、Aux バス `clap-fx` 対応。 | Web Worklet エフェクトと EQ ローパススイープが時間変化し、複数トラックからセンドした共有 Aux `clap-fx`（外部サイドチェイン＆Return Stem 込み）が動作する。 |
| **M12-4 — ポータブル資産バンドル（`.assets/` ＆ `.musepack.zip`）＆ `track_bounce`** | `src/core/zip.js`、`project_manage` の `<stem>.assets/` ＆ `.musepack.zip` 保存・読込（SHA-256 検証）、1-Undo リサンプリング `track_bounce`。 | 元 WAV を削除した別セッションで `.musepack.zip` / `.muse.json` を `load` して完全同一レンダリングでき、`track_bounce` → `reverse` / `warp` のリサンプリングが 1-Undo で動作する。 |
| **M12-5 — ブラウザ UI 統合 ＆ 36 小節実曲「Luminous Cathedral」** | ライブ DSP UI への `stereo-chorus` / `saturator` 追加、ブラウザ `.musepack.zip` 読込、M12 バッジ、36 小節・124 BPM 実曲 `luminous-cathedral.mjs`。 | 全テストスイートがグリーンとなり、転調・生成伴奏・リサンプリングスウェル・共有 Aux `Surge XT Effects`・`.musepack.zip` 再読込検証を含む「Luminous Cathedral」が完走する。 |

---

## Issue M12-1: 表現力エンジン（Route A `CC64` サステインペダル・奏法 Articulation・`user-sampler` チョーク＆ラウンドロビン）

### 概要
`clip_write` で既に記述可能な `cc64`（サステインペダル）および `note.articulation` / `instrument.articulation` を Route A 音源エンジン全体で実働させ、あわせて `user-sampler`（`sampler_configure`）に SFZ エンジン相当のチョークグループ・ラウンドロビン・リリーストリガー・奏法ゾーン切替を開放してください。

### やること
1. **純粋コア奏法＆ペダル計算モジュール（`src/core/articulation.js`）**
   - DOM / Web Audio / Node 非依存で以下を実装する：
     - `STANDARD_ARTICULATIONS`: `'staccato'`, `'tenuto'`, `'legato'`, `'accent'`, `'marcato'`。
     - `resolveNoteArticulation({ durationTicks, velocity, articulation, defaultArticulation, nextOnsetTick, maxEndTick, ppqn = 960 })`:
       - 実効奏法 `act = articulation ?? defaultArticulation`。ドラムロール `'roll:2'`〜`'roll:4'` や未指定時は元の `durationTicks`, `velocity` をそのまま返す。
       - `'staccato'`: `durationTicks = Math.max(1, Math.round(durationTicks * 0.45))`
       - `'tenuto'`: `durationTicks` 維持（ゲート短縮なし）
       - `'legato'`: 次の発音 `nextOnsetTick` がある場合も含め、発音終端を `Math.round(ppqn / 24)`（960 PPQN で `40 ticks`）延長して滑らかにオーバーラップさせる（`maxEndTick` がある場合は `maxEndTick - startTick` でクランプ）。
       - `'accent'`: `velocity = Math.min(127, Math.max(1, Math.round(velocity * 1.18)))`
       - `'marcato'`: `velocity = Math.min(127, Math.max(1, Math.round(velocity * 1.22)))`, `durationTicks = Math.max(1, Math.round(durationTicks * 0.78))`
       - カスタム文字列（例：`'pizzicato'`, `'palm-mute'`）は数値変更せず `zoneArticulation: act` として返す。
     - `sustainedNoteEndTick(startTick, releaseTick, cc64Points, limitTick, nextSamePitchTick = Infinity)`:
       - `cc64Points`（昇順 `{ tick, value }[]`、初期値 `0`）を参照し、ノート発音終了 `releaseTick` 時点でペダルが踏まれている（`value >= 64`）場合、`releaseTick` より後で最初に `value < 64` となるペダル解放（踏み替え含む）時刻、`nextSamePitchTick`（同トラック・同ピッチの次ノート発音による再打鍵クリア）、および `limitTick` の最小値まで実効終了 Tick を延長する。`cc64Points` が空または `releaseTick` で `< 64` の場合は元の `releaseTick` を 1 Tick も変えずに返す。
2. **`samplerZone` スキーマ＆ `user-sampler` 拡張（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/schema-v2.js`, `src/audio/instruments/sfz.js`, `src/audio/instruments/route-a-patches.js`）**
   - `$defs.samplerZone.properties` に以下のオプショナルフィールドを両スキーマ完全一致で追加する（`mcp/tools/schemas.mjs` の `sampler_configure` にも自動反映される）：
     - `group`: `{ type: "integer", minimum: 1, maximum: 1024 }`
     - `offBy`: `{ type: "integer", minimum: 1, maximum: 1024 }`
     - `seqLength`: `{ type: "integer", minimum: 1, maximum: 32 }`
     - `seqPosition`: `{ type: "integer", minimum: 1, maximum: 32 }`
     - `velTrackPct`: `{ type: "number", minimum: 0, maximum: 100 }`
     - `trigger`: `{ type: "string", enum: ["attack", "release"] }`
     - `articulation`: `{ type: "string", minLength: 1, maxLength: 32 }`
   - `validateProjectV2`（`src/core/schema-v2.js`）で `zone.seqPosition !== undefined && zone.seqPosition > (zone.seqLength ?? 1)` の場合に明快なバリデーションエラーを投げる。
   - `route-a-patches.js` の `user-sampler` リージョン変換で上記属性を `createSfzPatch` のリージョン（`group`, `off_by`, `seq_length`, `seq_position`, `sequenceGroup`, `amp_veltrack`, `trigger`, `articulation`）へ渡す。`seqLength > 1` のゾーンが交互発音するよう、同じ `[lowPitch, highPitch, lowVelocity, highVelocity, trigger, articulation, seqLength]` を持つゾーン群に同一の `sequenceGroup` ID を割り当てる。
   - `sfz.js` の `createSfzPatch` / `select` を拡張し、呼び出し側から `articulation` が渡され、かつ候補内に `region.articulation` を持つリージョンが存在する場合は、`region.articulation === undefined || region.articulation === articulation` に合致するリージョンのみを選択する（`region.articulation` 未設定の既存 SFZ パックは従来どおり全ノートで発音する）。
3. **Route A ＆ CLAP への配線とマイグレーション保持（`src/core/migrate-v1.js`, `src/audio/render-engine.js`, `mcp/backends/clap-render.mjs`）**
   - `migrate-v1.js`: ピッチ付きトラックの `note.articulation`（`noteArticulations` マップ）および `track.instrument.articulation`（`routeArticulation` 等）を V2 ⇔ V1 変換で欠落なく保持する（未指定時は既存オブジェクト構造を変えず、`demo-baseline.json` を完全維持すること）。
   - `render-engine.js`:
     - ピッチ付きノートのスケジューリング時に `resolveNoteArticulation` と `sustainedNoteEndTick`（`track.midiAutomation?.cc64?.points` 参照）を適用し、`sfz-grand-piano`・`user-sampler`・`wasm-fm-keys`・内蔵倍音／風管／基本波形シンセのすべてで `CC64` ペダル保持・踏み替えと奏法（実効ゲート長・ベロシティ・SFZ/`user-sampler` への `articulation` 引き渡し）を反映する。
   - `clap-render.mjs`:
     - v4 / v5 レンダリングで `note.articulation` または `track.instrument.articulation` に標準奏法（`STANDARD_ARTICULATIONS`）が指定されている場合、エラーにせず `resolveNoteArticulation` でノート長とベロシティを変換してイベント出力する（v1〜v3 の従来制約は維持）。
4. **テストの追加**
   - `tests/sfz-patches.test.mjs` & `tests/headless-render.test.mjs`:
     - `sfz-grand-piano` に 8 分音符（`0.5` 拍）を置き、`cc64: [{ bar: 1, beat: 1, value: 127 }, { bar: 1, beat: 4, value: 0 }]` を与えたレンダリングでは、2〜3 拍目の RMS エネルギーがペダル無し（`cc64` 未指定）と比べて有意に大きく（`+6 dB` 以上）持続し、4 拍目のペダル解放後に減衰すること。
     - `staccato` と `tenuto` / `legato`、`marcato` の出力波形持続時間・ピーク振幅差が Route A と CLAP プランの双方で検証されること。
     - `sampler_configure` で Open Hat（`group: 2, offBy: 1, oneShot: true`）と Closed Hat（`group: 1, oneShot: true`）を構成した際、Closed Hat 発音時刻からチョーク時間（約 5 ms）後に Open Hat の持続音が確実に消音されること、および `seqLength: 2, seqPosition: 1/2` の 2 サンプルが交互に鳴ること。

### 受け入れ条件
- [ ] `demo-baseline.json` および既存の全 174 テストが 100% 維持される。
- [ ] Route A 全音源での `CC64` ペダル保持・奏法表現・`user-sampler` チョーク＆ラウンドロビンがすべてパスする。

---

## Issue M12-2: 純粋コア音楽理論・ボイシング・生成作曲（`src/core/harmony.js` ＆ `clip_generate` / `harmony_analyze`）

### 概要
`docs/architecture.md` の Layer 1 設計にある `src/core/harmony.js` を純粋 JS で実装し、`project.harmony`（`initialKey`, `modulations`, `chords`）と拍子マップに連動して音楽的な `960 PPQN` パートを生成する **`clip_generate`** と、全トラックのスケール／コード衝突を客観診断する **`harmony_analyze`** を追加してください。

### やること
1. **モーダルスケール拡張（`docs/project-ir-v2.schema.json`, `src/core/schema-v2-rules.js`, `src/core/constants.js`, `src/core/migrate-v1.js`）**
   - `harmony.initialKey.properties.scale.enum` を `["major","minor","dorian","phrygian","lydian","mixolydian","harmonic_minor","pentatonic_major","pentatonic_minor","off"]` に拡張し、`harmony.modulations.items.properties.scale.enum` にも `"off"` を除く同 9 スケールを追加する（両スキーマ完全一致）。
   - `constants.js` の `SCALES` にも追加スケールの半音インターバル配列を登録し、`migrate-v1.js` / `src/ui/project-v2.js` でモーダルスケールが欠落せずラウンドトリップできるようにする。
2. **純粋コア和声＆パターン生成エンジン（`src/core/harmony.js`）**
   - DOM / Web Audio / Node 非依存で以下を実装する：
     - `keyAtBar(project, bar)` / `keyAtTick(project, tick)` / `scalePitchClasses(root, scale)`: `initialKey` と `modulations` から任意位置の有効キーと構成ピッチクラス集合を解決する。
     - `parseChordIntervals(quality)`: 既存の `CHORD_TYPES` キー（`major`, `minor`, `dominant7`, `major7`, `minor7`, `diminished`）および標準コード記号（`maj`, `m`, `min`, `7`, `dom7`, `maj7`, `M7`, `m7`, `min7`, `m9`, `maj9`, `9`, `11`, `m11`, `13`, `add9`, `madd9`, `6`, `m6`, `sus2`, `sus4`, `7sus4`, `dim`, `dim7`, `m7b5`, `aug`, `7b9`, `7#9`, `5`）から半音インターバル配列を決定論的に返す（未知文字列には明快なエラーを投げる）。
     - `activeChordsInRange(project, startTick, endTick)`: `project.harmony.chords` から区間内のコード列を取得する（`chords` が空または該当区間にコードがない場合は、小節ごとの有効キーのトニック三和音／四和音へ安全にフォールバックする）。
     - `voiceChordProgression(chords, { voicing = 'close', registerMidi = 60 })`: `'close' | 'open' | 'drop2' | 'shell'` ボイシングを生成し、連続するコード間で前のボイシングからの総半音移動距離が最小になる転回形を選ぶ（`chord.bass` 指定時はバス音または低音構成音に反映）。
     - `generateHarmonyClip(project, options)`: `[startBar, endBar]`（変拍子 `timeSignatures` 完全対応、`960 PPQN` 整数 Tick）に対し、決定論的に `{ notes, controllers }` を生成する：
       - `pattern: "chords"`: `voicing`（`'close' | 'open' | 'drop2' | 'shell'`、既定 `'close'`）、`rhythm`（`'whole' | 'half' | 'syncopated' | 'offbeat' | 'strum'`、既定 `'whole'`）、`strumTicks`（`0..120`、既定 `0`；`'strum'` 時は未指定なら `24` ticks ずつ下からアルペジエイト発音）、`sustainPedal`（`boolean`、真のときコード境界ごとに `cc64` の `127` 保持と直前 `0` 踏み替えポイントを生成）、`registerMidi`（`24..96`、既定 `60`）、`velocity`（`1..127`、既定 `92`）、`articulation?`。
       - `pattern: "arpeggio"`: `direction`（`'up' | 'down' | 'upDown' | 'chordOrder'`、既定 `'up'`）、`rateBeats`（既定 `0.25` = 16 分音符）、`octaves`（`1..4`、既定 `1`）、`gatePct`（`10..100`、既定 `80`）、`registerMidi`（既定 `60`）、`velocity`（既定 `90`）、`articulation?`。
       - `pattern: "bassline"`: `style`（`'root' | 'octave' | 'offbeat' | 'walking' | 'syncopated'`、既定 `'root'`）、次コードのルート（または `chord.bass`）へ向かう拍末ダイアトニック／半音アプローチノート、`registerMidi`（既定 `36`）、`velocity`（既定 `100`）、`articulation?`。
       - `pattern: "drums"`: `style`（`'four_on_floor' | 'pop_rock' | 'breakbeat' | 'half_time'`、既定 `'pop_rock'`）、`fillEveryBars`（`0..32`、既定 `4`；フレーズ終端小節後半にスネア／タムフィル挿入）、`ghostNotes`（`boolean`、既定 `true`）、`velocity`（既定 `104`）。対象トラックが `drum-kit`（5 ピース）か `sfz-acoustic-kit`（10 ピース）か `user-sampler`（ゾーン定義済みピッチ）かに応じて有効なピッチ（Kick 36, Snare 38, Closed/Open Hat 42/46 または 42, Tom 45/47/50, Crash/Ride 49/51 等）へ自動マッピングする。
     - `analyzeProjectHarmony(project, { startBar = 1, endBar = project.transport.totalBars, trackIds } = {})`:
       - `kind === 'instrument'` かつ非ドラムパッチ（`findRouteAPatch(patchId)?.kind !== 'drum'`）の対象トラックを走査し、各ノートの開始位置の有効キー（`scale !== 'off'` 時）と有効コードに対して：
         - トラック別の `noteCount`, `inScaleRatio`（0〜1、`scale === 'off'` 時は `null`）, `chordToneRatio`（0〜1）、音域 `[minPitch, maxPitch]` を算出する。
         - 強い不協和候補（コード構成音から半音上＝短 9 度 `b9` で `120 ticks` 以上ぶつかる `kind: 'avoid_b9'`、および有効スケール外の持続音 `240 ticks` 以上の `kind: 'out_of_scale'`；ただし `7b9` / `7#9` 等のテンション指定コード構成音自身は正当なコードトーンとして除外）を `{ trackId, trackName, bar, beat, pitch, noteName, durationTicks, activeKey, activeChord, kind }` として重要度／時刻順で最大 50 件 `findings` に返す。
3. **セッションコマンド＆ MCP ツール公開（`src/core/commands.js`, `mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `docs/mcp-protocol.md`）**
   - `ProjectSession` に `generateClipPattern`（`generateHarmonyClip` で得た `notes` / `controllers` を指定 `mode: 'replace_range' | 'merge'` および任意の `humanize` 付きで `writeClipNotes` に渡す単一 Undo 操作）を追加し、`editingTools` に **`clip_generate`** として登録する（`project_batch_edit` 内でも利用可能、`clapToolSchemas` にも含める）。
   - `toolSchemas`（および `clapToolSchemas`）に読み取り専用の **`harmony_analyze`**（引数：`startBar?`, `endBar?`, `trackIds?`）を追加する。
   - `tests/mcp-closed-loop.test.mjs` の `tools/list` 検証配列を更新する。
4. **テストの追加**
   - 新規 `tests/harmony-compose.test.mjs`（`npm run test:unit` に含める）：
     - 全コード記号（`F#m9`, `Dmaj9`, `Bm11`, `C#7b9`, `E7sus4`, スラッシュコード `bass` 等）とモーダルスケール（`dorian`, `lydian`, `harmonic_minor` 等）・転調解決の単体テスト。
     - `drop2` ボイシングの声部移動量が単純ルートポジション平行移動より小さいことの検証。
     - 4/4 および変拍子（5/4, 6/8）上での `clip_generate`（`chords` + `sustainPedal: true`、`arpeggio`、`bassline`、`drums`）生成、1-Undo 復元、`harmony_analyze` で生成直後のダイアトニック進行パートに `avoid_b9` が 0 件であること、および意図的に混入させた `F4` over `Emaj7` 等が `avoid_b9` / `out_of_scale` として正確な `{ bar, beat }` で検出されることの検証。

### 受け入れ条件
- [ ] `src/core/harmony.js` が純粋 JS（Node 単体 `<1s`）で動作し、`clip_generate` と `harmony_analyze` が Web / CLAP / Hybrid 全バックエンドで利用できる。

---

## Issue M12-3: 動的 EQ / Web-FX オートメーション・新規ステレオ M4 DSP（`stereo-chorus`, `saturator`）・共有 Aux バス `clap-fx`

### 概要
Web M4 AudioWorklet エフェクトと CLAP FX で同一記法の **`"fx:<insertId>:<paramName>"` オートメーション** と **`"eq:<bandIndex>:freqHz|gainDb|q"` フィルタースイープ** を実現し、さらに新規ステレオ M4 DSP **`stereo-chorus`**・**`saturator`** および複数トラックでセンド共有できる **Aux バス `clap-fx`** を追加してください。

### やること
1. **新規ステレオ M4 AudioWorklet エフェクト（`src/audio/dsp/chorus.js`, `src/audio/dsp/saturator.js`, `src/core/effect-params.js`, `src/audio/dsp/route-effects.worklet.js`）**
   - `src/audio/dsp/chorus.js`（`'stereo-chorus'`）:
     - パラメータ：`rateHz: [0.8, 0.05, 8]`, `depthMs: [3.5, 0, 15]`, `delayMs: [12, 2, 35]`, `feedbackPct: [15, 0, 75]`, `widthPct: [100, 0, 100]`, `mixPct: [40, 0, 100]`。
     - L/R で位相差（`widthPct: 100` で直交 90°〜逆相ワイド変調、`0` でモノ同相）を持つ正弦波または三角波 LFO と分数サンプル補間ディレイラインを実装する。Track / Group / Master に加え、Aux バス（`kind: 'aux'`）のインサートとしても許可する。
   - `src/audio/dsp/saturator.js`（`'saturator'`）:
     - パラメータ：`driveDb: [6, 0, 24]`, `bias: [0.08, 0, 0.5]`, `toneHz: [8000, 800, 20000]`, `outputDb: [0, -24, 12]`, `mixPct: [100, 0, 100]`。
     - 2x オーバーサンプリング＋非対称ソフトサチュレーション（偶数次＋奇数次倍音）＋DC ブロッカー（10〜20 Hz HPF）＋1 次トーンローパス＋ドライ／ウェット並列ミックスを実装する。Track / Group / Master で許可する。
2. **Web M4 Worklet パラメータ・EQ バンド・Route A Macro の連続オートメーション（`src/audio/dsp/route-effects.worklet.js`, `src/audio/dsp/route-effects.js`, `src/core/migrate-v1.js`, `src/audio/render-engine.js`）**
   - `RouteEffectProcessor`（`muse-route-effect`）に各エフェクトの数値パラメータを受け取る k-rate `parameterDescriptors`（例：エフェクト種別非依存の汎用スロットまたは `"<type>.<param>"` / パラメータ名記述子）を持たせ、各オーディオブロックで最新の `AudioParam` 値を各プロセッサへ反映する（急激な変化によるクリックを防ぐ短い 1 次スムージングを含める）。
   - `migrate-v1.js` & `render-engine.js`:
     - 既存の固定キー（`vol`, `pan`, `reverbSend`, `delaySend`）に加え、トラック・グループバス・Aux バス・マスターの `automation` で以下のキーをラウンドトリップ保持し、`scheduleAutomation` で `step` / `linear` / `bezier` スケジュールする（未指定時は既存グラフを一切変えない）：
       - **`"fx:<insertId>:<paramName>"`**: 対象チャンネル／バス／マスター上の該当 ID を持つ Web M4 `AudioWorkletNode` の該当 `AudioParam` を駆動する（該当インサートが `clap-fx` の場合は Web 側では無視し Hybrid 側の `fxAutomation` が処理する）。
       - **`"eq:<bandIndex>:freqHz"` / `"eq:<bandIndex>:gainDb"` / `"eq:<bandIndex>:q"`**: 対象チャンネル／バス／マスターの有効な `eq.bands[bandIndex]` に対応する `BiquadFilterNode` の `frequency` / `gain` / `Q`（`highpass`/`lowpass` の dB Q 変換考慮）を駆動する。注意：カスタム Q のシェルフバンドは通常 `IIRFilterNode` が使われるが、当該バンドに `"eq:<bandIndex>:..."` オートメーションが存在する場合は `AudioParam` を持つ `BiquadFilterNode` を生成して安全に駆動すること。
       - **Route A 代替シンセ `macro1` / `macro2`**: トラックに外部 CLAP ステムが無い Route A 再生時、`track.automation.macro1`（フィルタカットオフ `300 * 40 ** macro1` Hz 相当）および `macro2`（リリース／エンベロープ感）の時間変化を発音ノートまたはチャンネルフィルタに反映する。
3. **共有 Aux バス `clap-fx` パイプライン（`src/core/effect-params.js`, `mcp/backends/hybrid.mjs`, `src/audio/project-render.js`, `src/audio/render-engine.js`, `tools/dev-server.mjs`）**
   - `effect-params.js`: `bus.kind === 'aux'` でも `effect.type === 'clap-fx'` を許可する。循環 `sidechainSourceId` 検査グラフにも Aux バスを含める（`sidechainSourceId` の参照先自体は引き続きトラックまたはグループバスのみ許可）。
   - `hybrid.mjs` / `project-render.js` / `render-engine.js`:
     - 非ミュートの `aux` バスに有効な `clap-fx` があり、かつ可聴トラックから当該 Aux バスへのセンド（静的 `gainDb > -120` またはセンドオートメーション）が存在する場合：
       1. 全トラックからの当該 Aux センド信号（Pre-Fader / Post-Fader 反映）＋Aux Pre-FX M/S EQ（および前段 Web Aux インサートがあれば適用）を通したプリウェット合算信号を `@aux:<busId>` として 48 kHz ドライバウンスする。
       2. `processFx`（CLAP Host v8：`tempoSegments`, `fx:<id>:<param>` オートメーション, `sidechainSourceId` 外部サイドチェイン、`fxStemKey` キャッシュ対応）で CLAP FX 処理を行い、`@aux:<busId>` ウェットステムを得る。
       3. 最終ミックス（および `previewStems`、`includeReturns: true` の Aux Return Stem 書き出し）では、該当 Aux バスの内部エフェクト生成の代わりに `@aux:<busId>` バッファを再生し（後段に Web Aux インサートがあれば通し）、Aux バスの `gainDb` / `pan` / `vol` オートメーションを通してマスターへ合算する。
   - `tools/dev-server.mjs`: `previewStems` で 32 トラック＋グループ／Aux／マスター FX ステムが同時にアップロードされても上限に当たらないよう、`stemUrl` の連番上限を `0..31` から `0..63` に拡張する。
4. **テストの追加**
   - `tests/route-effects.test.mjs` & `tests/headless-render.test.mjs`:
     - `stereo-chorus` でモノ入力からステレオサイド成分（`lowBandSideDbfs` / L-R 差）が生成され、`mixPct: 0` でドライ一致すること。
     - `saturator` で正弦波入力に倍音が付加されつつ DC オフセットが `-60 dBFS` 以下に抑えられること。
     - `"eq:0:freqHz"` でローパスを `400 Hz` → `8000 Hz` にスイープした際、後半小節の高域帯域 RMS（`presence_2k_6k` / `brilliance_6k_12k`）が前半小節より `+10 dB` 以上上昇すること、および `"fx:<id>:mixPct"` / `"fx:<id>:frequencyHz"` の Worklet オートメーションが時間変化すること。
   - `tests/clap-backend.test.mjs` & `tests/surge.test.mjs`:
     - 2 本のトラックからセンドした共有 Aux バス上の `clap-fx`（モック／`reference-delay-fx` および実機 `Surge XT Effects.clap`、`sidechainSourceId` 付き）がキャッシュ再利用込みでレンダリングされ、`stemMode: 'buses', includeReturns: true` の Return Stem にも収録されること。

### 受け入れ条件
- [ ] 新規エフェクト・EQ/FX オートメーション未指定プロジェクトの既存出力が 100% 維持される。
- [ ] `stereo-chorus`・`saturator`・EQ/Web-FX オートメーション・共有 Aux `clap-fx` がすべてパスする。

---

## Issue M12-4: ポータブル資産バンドル（`.assets/` ＆ `.musepack.zip`）＆ トラック／バス・リサンプリング（`track_bounce`）

### 概要
`.muse.json` のゼロ Base64・ゼロ絶対パス原則を守ったまま外部 `muse-asset://` 素材を別セッション／別環境へ受け渡せる **隣接 `<stem>.assets/` サイドカー保存＆単一アーカイブ `.musepack.zip` 入出力** を実装し、さらに任意のトラック／グループバスの小節区間を 1-Undo でタイムライン Audio クリップへ再録音する **`track_bounce`** を追加してください。

### やること
1. **純粋 JS ZIP パッカー＆アンパッカー（`src/core/zip.js`, `src/audio/stem-zip.js`）**
   - `src/core/zip.js`（DOM / Web Audio / Node 非依存）を作成し、以下を実装する：
     - `packZipEntries(entries)`: `[{ name, bytes }]`（`Uint8Array`）から UTF-8 ファイル名・CRC-32 付き標準 Stored ZIP（`Uint8Array`）を生成する（`src/audio/stem-zip.js` の CRC-32 ロジックと共通化可）。
     - `unpackZipBytes(uint8Array, { maxEntries = 256, maxTotalBytes = 512 * 1024 * 1024 } = {})`:
       - End of Central Directory（`0x06054b50`）と Central Directory（`0x02014b50`）を解析し、Stored（`method === 0`）および Deflate（`method === 8`、標準 `DecompressionStream('deflate-raw')` 利用）を展開して CRC-32 を照合し、`Map<string, Uint8Array>` を返す。
       - セキュリティ検査：絶対パス、`\` 区切りや `..` セグメントを含む Zip-Slip パス、重複エントリ名、`maxEntries` 超過、または実展開バイト数 `maxTotalBytes` 超過（Zip Bomb）を厳格に拒否する。
2. **`project_manage` のポータブル資産バンドル＆ `.musepack.zip` 対応（`mcp/session-store.mjs`, `mcp/tools/schemas.mjs`, `docs/mcp-protocol.md`）**
   - `project_manage` の入力スキーマにオプショナルな `bundleAssets: boolean` を追加する（`clapToolSchemas` 含む）。
   - `action: "save"`:
     - `path` が `.musepack.zip`（大文字小文字不問）で終わる場合：
       - 現在の検証済み IR v2 JSON（`project.muse.json`）と、プロジェクトが参照しているすべての `muse-asset://<sha256>.<ext>` 実ファイル（`assets/<sha256>.<ext>`）を `packZipEntries` でまとめ、一時ファイル経由でアトミックに `path` へ書き出す。戻り値は `{ path, format: 'musepack', bundledAssets: count }`。
     - 通常の JSON パス（例：`Song.muse.json`）の場合：
       - JSON ファイル本体には従来どおり純粋な IR v2 のみを書き出す。
       - `bundleAssets !== false` かつ参照中の `muse-asset://<sha256>.<ext>` が 1 件以上ある場合、隣接サイドカーディレクトリ（`Song.muse.json` → `Song.assets/`、`Song.json` → `Song.assets/`）を作成し、各素材を `<sha256>.<ext>` として未存在時コピー保存する。
   - `action: "load"`:
     - `path` が `.musepack.zip` で終わる場合：
       - アーカイブサイズ上限（512 MiB）を確認して `unpackZipBytes` で展開し、`project.muse.json` をパース・検証する。同梱された `assets/<sha256>.<ext>` は実バイト列の SHA-256 がファイル名の `<sha256>` および `project.assets[*].uri` と完全一致することを検証したうえで `SessionStore` 管理の一時ディレクトリへ書き出し、`#assetPaths` に登録する（`SessionStore` 破棄または置換時に古い一時展開ディレクトリを清掃する）。
     - 通常の `.muse.json` / `.json` の場合：
       - プロジェクト内の `muse-asset://<sha256>.<ext>` について、まだ `#assetPaths` に未登録のものがあれば隣接 `<stem>.assets/<sha256>.<ext>` を探し、`inspectAudio` で SHA-256 一致を検証できたものを `#assetPaths` に自動登録する。
3. **1-Undo リサンプリングツール `track_bounce`（`mcp/tools/schemas.mjs`, `mcp/tools/index.mjs`, `mcp/session-store.mjs`, `docs/mcp-protocol.md`）**
   - Web / Hybrid 専用 MCP ツールとして **`track_bounce`** を追加する（`clapToolSchemas` では除外）：
     - 入力スキーマ：
       - `sourceId`: `string`（必須：バウンス元のトラック ID またはグループバス ID）
       - `startBar`: `integer >= 1`（既定 `1`）
       - `endBar`: `integer >= 1`（省略時は `transport.totalBars`）
       - `targetTrackId`: `string`（省略時は新規 `kind: 'audio'` トラックを自動追加）
       - `targetStartBar`: `integer >= 1`（既定は `startBar`）
       - `mode`: `'post_fader' | 'pre_fader' | 'dry'`（既定 `'post_fader'`；グループバス指定時は `'dry'` 不可で `'post_fader'` または `'pre_fader'`）
       - `insertMode`: `'replace_range' | 'merge'`（既定 `'replace_range'`）
       - `muteSource`: `boolean`（既定 `false`；`true` のときバウンス完了と同時にバウンス元トラック／バスを `mute: true` にする）
       - `name`: `string`（新規 Audio トラック作成時のトラック名、省略時は `"<元名前> Bounce"`）
     - 動作：
       1. 対象 `sourceId` と小節範囲 `[startBar, endBar]`、`targetStartBar` からの配置区間が `totalBars` 内に収まることを検証する。
       2. バックエンド（`backend.renderExport`）を用いて、当該ソースのみの `[startBar, endBar]` を 48 kHz 24-bit WAV として `SessionStore` 管理の一時ディレクトリへレンダリングする：
          - `'post_fader'`: 対象トラック（または対象グループバスと所属子トラック）のみを可聴化し、トラック／バスの EQ・インサート（`clap-fx` 含む）・サイドチェイン・フェーダー・パン・オートメーション適用後、マスター処理前の音声を書き出す。
          - `'pre_fader'`: 対象トラック／バスの EQ・インサート適用後、フェーダー `0 dB`・パン `0`・フェーダー／パンオートメーション無効の音声を書き出す。
          - `'dry'`: 対象トラックの音源／クリップ素音（EQ・インサート・フェーダーなし、`0 dB` 中央）を書き出す。
       3. 生成された WAV を `inspectAudio` で検査し、`muse-asset://<sha256>.wav` として `#assetPaths` に登録する。
       4. `ProjectSession.applyBatch` の **単一 Undo トランザクション** 内で、（必要なら `configureTrack` `action: 'add', kind: 'audio'` →）`writeAudioClip`（クリップの `durationTicks` は `[startBar, endBar]` の音楽的小節長に正確に合わせ、余韻による次小節はみ出しを防ぐ）および `muteSource: true` 時の `setChannelStrip` / `configureBus` `mute: true` を一括適用する。失敗時は Undo/Redo 履歴を汚さない。
       5. `{ trackId, clipId, assetId, startTick, durationTicks, sampleRate: 48000 }` を返す。
   - `tests/mcp-closed-loop.test.mjs` の `tools/list` アサーションを更新する。
4. **テストの追加**
   - 新規 `tests/musepack-bounce.test.mjs`：
     - `audio_clip_write` と `sampler_configure` を使ったプロジェクトを `.musepack.zip` および `.muse.json`（`.assets/` 付き）として保存し、**元の入力 WAV ファイルを削除した状態** で新しい `SessionStore` インスタンスから `load` して `audio_analyze_mix` を実行した際、保存前と完全に同一の LUFS / True Peak / 7 帯域 RMS が得られること。
     - 改ざんされた SHA-256 アセットや `../evil.wav` を含む不正 `.musepack.zip` が確実にエラー拒否されること。
     - `track_bounce`（`muteSource: true`）でシンセトラックを Audio トラックへバウンスし、Undo 1 回で追加トラック削除＋元トラックのミュート解除まで完全に巻き戻ること、さらにバウンスした `assetId` を `reverse: true, warp: true` で逆再生配置できること。

### 受け入れ条件
- [ ] `.muse.json` にローカルパスや Base64 が一切入らないまま、`.assets/` と `.musepack.zip` でセッション横断の完全再現が成立する。
- [ ] `track_bounce` が Web / Hybrid の双方で 1-Undo アトミック操作として動作する。

---

## Issue M12-5: ブラウザ UI 統合 ＆ 36 小節ハイブリッド実曲ショーケース「Luminous Cathedral」

### 概要
ブラウザ UI に新規ステレオ M4 DSP（`stereo-chorus`, `saturator`）・`.musepack.zip` 直接読込・M12 バッジを統合し、Milestone 12 の全機能を結晶させた 36 小節・124 BPM・キー転調付きハイブリッド実曲 **「Luminous Cathedral」** を構築・実機検証してください。

### やること
1. **ブラウザ UI 統合（`src/main.js`, `src/ui/project-v2.js`, `styles/main.css`）**
   - **ライブ DSP UI**: `mountRouteTrackEffects`（Track / Group / Master）のエフェクト追加選択肢とパラメータスライダーに `stereo-chorus` と `saturator` を追加し、リアルタイム再生中に調整＆IR v2 エクスポートできるようにする。
   - **ブラウザ `.musepack.zip` 読込**: プロジェクトファイル読込入力（`accept` 属性およびファイル読込ハンドラ）で `.musepack.zip` を受け付け、`unpackZipBytes` で `project.muse.json` と同梱 `assets/<sha256>.<ext>`（Blob URL またはインメモリアセットマップとして `muse-asset://` 解決に接続）を復元し、外部オーディオクリップや `user-sampler` を含む `.musepack.zip` をスタンドアロンブラウザだけで即座に開いて再生できるようにする（不要になった古い Blob URL はプロジェクト切替時に `URL.revokeObjectURL` で解放する）。
   - **M12 バッジ＆ラウンドトリップ保護**:
     - `mountTimelineRouteBadges` 等で `CC64 Pedal`（`cc64` ポイント存在時）、`Articulation`（奏法指定ノート／パッチ存在時）、`Sampler` のチョーク／ラウンドロビン表記（例：`Sampler (4 zones · Choke · RR)`）、共有 Aux `CLAP FX`、および `EQ / FX Auto` バッジを表示する。
     - `exportBrowserProjectV2`（`src/ui/project-v2.js`）でモーダルスケール、`samplerZone` の新規属性、拡張オートメーションレーン（`fx:*`, `eq:*`, `macro*`）、Aux `clap-fx` がブラウザ編集後も欠落しないことを保証する。
2. **総合実曲ショーケース「Luminous Cathedral」（`tools/native/luminous-cathedral.mjs`, `package.json`, `docs/mcp-protocol.md`, `README.md`, `tests/hybrid.test.mjs`）**
   - `package.json` に `"demo:cathedral": "node tools/native/luminous-cathedral.mjs"` を追加する。
   - **124 BPM・36 小節・12 トラック**（`Prelude` 1–4, `Verse` 5–12, `Lift / Pre-Chorus` 13–16, `Cathedral Drop` 17–24, `Modal Interlude` 25–28, `Radiant Finale` 29–36、`F# dorian` → 17 小節目で `A major` へ転調）の新フラッグシップ実曲「Luminous Cathedral」を MCP ツール群のみで構築する：
     - `arrangement_set_structure` でモーダルキー＆転調（`dorian` → `major`）とテンションコード進行（`F#m9` – `Dmaj9` – `Bm11` – `C#7b9` ／ 転調後 `Amaj9` – `F#m11` – `Dadd9` – `E7sus4`）を設定。
     - `clip_generate` で **`sustainPedal: true`（`CC64` 踏み替え付き）の `drop2` `sfz-grand-piano`**、Surge XT アルペジオ、アプローチノート付き `sfz-electric-bass`、および `sfz-acoustic-kit` ドラムパターンを生成。
     - `sampler_configure` で Open / Closed Hi-Hat **チョークグループ（`group: 1/2, offBy: 1`）＆ 2 連ラウンドロビン（`seqLength: 2`）** を持つカスタムパーカッションキットを構成し、さらに `staccato` ストリングスと `legato` / `marcato` ブラス＆リード奏法を配置。
     - `harmony_analyze` を実行し、意図しない `avoid_b9` 衝突が `0` 件であることを客観検証。
     - **`track_bounce`** で冒頭ピアノ／パッド和音をバウンスし、`audio_clip_write`（`reverse: true, warp: true, fadeInSec: 0.2`）で 15–16 小節（Drop 直前）の逆再生リザースウェルとして配置。
     - **共有 Aux バス `clap-fx`**（複数トラックからセンドされる `Surge XT Effects.clap` 空間リターン、`sidechainSourceId` によるキック／リードからのダッキング付き）＋グループ／マスターの `stereo-chorus`・`saturator`・**`"eq:0:freqHz"` ＆ `"fx:<id>:<param>"` フィルター／エフェクトスイープ** を統合。
     - `audio_auto_mix` → `audio_auto_master`（`-13.0 LUFS` / `-1.0 dBTP` ターゲット）→ `audio_analyze_mix`（`includeStems: true, includeSections: true`）。
     - 成果物一式：`.muse.json`（`.assets/` 付き）、**`.musepack.zip`**、`.wav`（24-bit/48kHz）、`-16bit-dithered.wav`、`.flac`、`.mid`、`-stems.zip`、`-bus-stems.zip`（`stemMode: "buses", includeReturns: true`）、`-analysis.json`。
   - `tests/hybrid.test.mjs` に `Luminous Cathedral` の実機統合テストを追加し、以下を検証する：
     - `.muse.json` および `.musepack.zip` 内の `project.muse.json` にローカルパス・Base64・`.clap` パスが一切含まれないこと。
     - `harmony_analyze` の `avoid_b9` 検出が `0` 件であること。
     - Chorus/Finale Lift（`Cathedral Drop` または `Radiant Finale` と `Prelude` の LUFS 差）`> 2.5 LU`、全体 `-13.0 ± 0.4 LUFS`、True Peak `<= -0.95 dBTP`、クリッピング findings `0` 件。
     - 新しい空の `SessionStore` で出力済み `Luminous-Cathedral.musepack.zip` を `project_manage({ action: 'load' })` して再解析した際、エラーなく同一 LUFS（差 `< 0.05 LU`）で再現されること。
3. **ドキュメント更新（`docs/mcp-protocol.md`, `README.md`）**
   - 新規 MCP ツール（`clip_generate`, `harmony_analyze`, `track_bounce`、計 23 ツール）、`.musepack.zip` / `.assets/` バンドル仕様、`stereo-chorus` / `saturator` / EQ & Web-FX オートメーション / 共有 Aux `clap-fx`、および `npm run demo:cathedral` の使い方を簡潔に追記する。

### 受け入れ条件
- [ ] `node --check src/main.js`、`npm run test:unit`、`CI_REQUIRE_BROWSER=1 npm test`、`npm run test:native`、`npm run test:surge`、`npm run test:hybrid` がすべてパスする。
- [ ] `demo-baseline.json` のゴールデンパリティが 100% 維持される。
