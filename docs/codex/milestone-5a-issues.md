# Milestone 5A（ルートA最終仕上げ）— Codex 実装計画 ＆ Issue 仕様書（M5A-1 〜 M5A-5）

## 目標

Milestone 3・4 でヘッドレス／MCP 側に実装した高品質音源（SFZ / WASM FM / 実測IR）と DSP（VCAコンプ / トランジェントシェイパー / FDNリバーブ / ダイナミックEQ）を、**① 実録生楽器マルチサンプル（ピアノ・ベース・ストリングス）へ拡充**し、**② ブラウザ DAW 画面（`index.html`）での IR v2 入出力・128小節フル尺編集・ライブ試聴・MCP リアルタイム画面同期（`browser_preview_sync`）まで一気通貫で統合**して、ルートA（ブラウザ完結 AI-Native DAW）を完成させる。

`main`（M4 統合済み `2ab1a78` 以降）を起点に、**M5A-1 → M5A-2 → M5A-3 → M5A-4 → M5A-5** の順で 1 件ずつ PR を作成する。

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M5A-1 — SFZ持続・ライブ発音 ＆ WASM FM ライブ対応** | `sfz.js` のサステインループ・エンベロープ/音量/音程微調整・ライブ `duration === null` ノートオフ対応。`wasm-fm.js` のライブ `AudioContext` リアルタイム発音対応。 | ループ付きSFZとWASM FMがオフライン書き出し・ライブ `AudioContext`（ノートオン→任意のノートオフ）の両方で発音し、クリックなくリリース減衰して停止する。 |
| **M5A-2 — 実録生楽器 SFZ パック 3 種同梱** | `sfz-grand-piano`、`sfz-electric-bass`、`sfz-strings-ensemble` の再配布可能な小型FLACパック（3種合計 12 MiB 以内、出典・ライセンス明記）を同梱しカタログ登録。 | MCPの `catalog_search_sounds` で3音源を検索・割り当てでき、ドラム＋ベース＋ピアノ＋ストリングス＋FMのアンサンブルを解析・24-bit WAV／ステム書き出しできる。 |
| **M5A-3 — ブラウザの IR v2 入出力 ＆ 128小節対応** | ブラウザ側の `MAX_STEPS` を `2048`（128小節）へ拡張。`index.html` で IR v2 JSON のインポート（Route A パッチ・M4インサート・960 PPQN 端数ノート位置を保持）と「IR v2 エクスポート」に対応する。 | MCPが保存した32小節・新音源/新DSP入りの IR v2 JSON を `index.html` にインポートし、切り捨てなしで保持・IR v2 再エクスポートできる。既存 V1 入出力と `demo-baseline.json` を維持する。 |
| **M5A-4 — ブラウザ UI での新音源・新DSP選択とライブ試聴** | ブラウザ画面から SFZ 音源群・`wasm-fm-keys`・`openair-patrington`・`fdn-room`・M4 トラックエフェクト（`vca-compressor` / `transient-shaper` / `dynamic-eq`）を選択・調整し、ライブ再生・鍵盤試聴・ブラウザ書き出しに反映する。 | UI上で新音源とM4エフェクトを選んでライブ試聴およびブラウザWAV書き出しができ、出音に反映されることをヘッドレスChromiumテストで検証する。 |
| **M5A-5 — MCP `browser_preview_sync` リアルタイム画面同期** | 追加 npm 依存ゼロ（`tools/dev-server.mjs` の `node:http` SSE ＋ ブラウザ標準 `EventSource`）で、MCP セッションから開いているブラウザ画面へプロジェクト反映・小節シーク・再生トリガーを行う。 | `index.html` をローカルサーバーで開いた状態で MCP の `browser_preview_sync` を呼ぶと `{ connected: true }` が返りブラウザ上の曲状態が即時更新される。未接続時や静的配信時はエラーを出さない。 |

---

## Issue M5A-1: SFZ 持続・ライブ発音拡張と WASM FM のライブ `AudioContext` 対応

### 概要
ピアノ・ベース・ストリングス等の持続生楽器とブラウザ UI でのリアルタイム鍵盤試聴（`duration === null`）を支えるため、`src/audio/instruments/sfz.js` の対応オペコードとノートオフ制御を拡張し、`src/audio/instruments/wasm-fm.js` / `fm-worklet.js` をライブ `AudioContext` でもリアルタイム発音できるようにしてください。

### やること
1. **`src/audio/instruments/sfz.js` の拡張**
   - 以下の標準 SFZ オペコードを `<global>` / `<group>` / `<region>` で継承・検証可能にする：
     - `loop_mode`: 既存の `no_loop` / `one_shot` に加え、`loop_continuous` と `loop_sustain` に対応。
     - `loop_start`, `loop_end`: `0` 以上の整数（サンプルフレーム番号）。ループ有効時は `0 <= loop_start < loop_end < buffer.length`（または再生時クランプ／検証）とし、`AudioBufferSourceNode` に `source.loop = true`、`source.loopStart = loop_start / buffer.sampleRate`、`source.loopEnd = (loop_end + 1) / buffer.sampleRate` を設定する。`loop_sustain` はノートオフ（リリース開始）後もリリース減衰完了までループを継続して滑らかにフェードアウトさせる。
     - `offset`: `0` 以上の整数（再生開始サンプルフレーム番号、`source.start(time, offset / buffer.sampleRate)` に反映）。
     - `volume`: `-60` 〜 `24`（dB、既定 `0`、振幅倍率 `10 ** (volume / 20)`）。
     - `tune`: `-100` 〜 `100`（cent、既定 `0`、`playbackRate` に `2 ** ((midi - pitch_keycenter + tune / 100) / 12)` として反映）。
     - `ampeg_attack`: `0` 〜 `10`（秒、既定 `0`、`> 0` の場合は発音開始時に `0` から目標レベルへ直線ランプ）。
     - `amp_veltrack`: `0` 〜 `100`（%、既定 `100`）。ベロシティゲインを `(1 - amp_veltrack / 100) + (amp_veltrack / 100) * (velocity / 127)` とし、既定 `100` では既存の `velocity / 127` と完全一致させつつ、マルチベロシティ音源で弱音レイヤーが過剰に小さくなるのを防げるようにする。
   - **ライブノートオフ対応（`duration === null`）**：
     - `loop_mode === 'one_shot'` または `trigger === 'release'` のリージョンは従来通りワンショット再生とする。
     - それ以外の通常持続リージョンで `duration === null`（MIDIキーボードやUI鍵盤の押下開始）が渡された場合、`playPitchedNote` の契約に合わせて **ノートオフ関数 `() => void`** を返す。その関数が呼ばれた時点 `releaseTime = Math.max(time, context.currentTime)` から `ampeg_release` 秒で減衰停止し、対応する `trigger=release` リージョンがあれば `releaseTime` に発音する（複数回呼ばれても冪等に1回だけ処理すること）。
2. **`src/audio/instruments/wasm-fm.js` ＆ `src/audio/instruments/fm-worklet.js` のライブ対応**
   - `context instanceof OfflineAudioContext`（オフライン書き出し）では、既存の `finishScheduling` によるサンプル精度バッチ発音をそのまま維持する。
   - ライブ再生（`!(context instanceof OfflineAudioContext)`）では、`destination` ごとに1つの常駐 `AudioWorkletNode`（`muse-wasm-fm`）を作成・接続し、`node.port.postMessage` でノートイベントをストリーミング送信できるようにする：
     - `duration !== null`（ライブスケジューラからの予約発音）：`startFrame = Math.round(time * context.sampleRate)` と `gateFrames` を `postMessage` で送り、指定フレームで自動発音・リリースさせる。
     - `duration === null`（鍵盤の押下試聴）：`voiceId` 付きで `noteOn` を送り、戻り値のノートオフ関数が呼ばれたら `{ type: 'noteOff', voiceId, releaseFrame: Math.round(context.currentTime * context.sampleRate) }` を送ってリリース減衰に移行する。ライブ中は無音になってもプロセッサを終了させず `return true` を維持する。
3. **単体・ヘッドレステストの追加**
   - `tests/sfz-patches.test.mjs`: 新規オペコード（`loop_sustain`, `loop_start`/`loop_end`, `offset`, `volume`, `tune`, `ampeg_attack`, `amp_veltrack`）のパース・異常値エラー・`duration === null` 時のノートオフ関数によるリリース停止＆ `trigger=release` 発火テスト。
   - `tests/wasm-fm.test.mjs`（および `tests/headless-render.test.mjs`）: ライブ `AudioContext`（または Worklet メッセージ駆動）での `noteOn` → `noteOff` 発音・減衰テストと、オフライン書き出しの既存互換テスト。

### やらないこと
- 既存の `sfz-demo` および `sfz-acoustic-kit` の出音・挙動を変えない。
- UI（`index.html` / `src/main.js`）の変更は M5A-3・M5A-4 で行うため、この PR では触らない。

### 受け入れ条件
- [ ] `src/audio/**/*` に DOM 依存（`document`, `$()`）や非相対 import が一切ない。
- [ ] `npm run test:unit`、`npm test`、`node --check src/main.js` がすべてパスする。

---

## Issue M5A-2: 再配布可能な実録生楽器 SFZ パック 3 種（ピアノ・エレキベース・ストリングス）を同梱する

### 概要
M3-2 の `sfz-acoustic-kit`（Virtuosity Drums, CC0）に続き、商用楽曲制作の核となるメロディ／ハーモニー系生楽器 **3 パック（`sfz-grand-piano`、`sfz-electric-bass`、`sfz-strings-ensemble`）** を再配布可能なオープン実録音源から小型 FLAC パックとして `assets/instruments/` に同梱し、共有パッチカタログに登録してください。

### やること
1. **同梱する3つの実録 SFZ パック（`assets/instruments/`）**
   - M3-2 / M3-3 と同様に、**CC0 1.0 Universal（パブリックドメイン）** を最優先とし（例：`github.com/sfzinstruments` 配下の CC0 音源 `karoryfer.growlybass` / `karoryfer.black-and-blue-basses` / `SplendidGrandPiano`、または `github.com/sgossner/VCSL` の CC0 実録サンプル。やむを得ず CC BY 3.0/4.0 素材を使う場合も改変可・商用再配布可の確立されたオープン音源に限りライセンス全文と帰属を同梱すること）、リポジトリ肥大化を防ぐため **3パック合計で 12 MiB 以下**（FLAC 圧縮、短3度〜完全4度間隔程度のゾーン選抜）に収める：
   - **`assets/instruments/sfz-grand-piano/`**:
     - アコースティック・グランドピアノ（少なくとも C2〜C6 以上をカバーする複数ピッチゾーン × 弱音・強音の 2 ベロシティレイヤー以上、`amp_veltrack` と自然な `ampeg_release` を設定）。
   - **`assets/instruments/sfz-electric-bass/`**:
     - フィンガー（またはクリーン）エレキベース（E1〜D3 以上をカバーする複数ピッチゾーン × 2 ベロシティレイヤー × `seq_length=2` ラウンドロビン）。
   - **`assets/instruments/sfz-strings-ensemble/`**:
     - ストリングス・アンサンブル（C2〜C6 以上をカバーする複数ピッチゾーン × `loop_mode=loop_sustain` + `loop_start` / `loop_end` によるロングトーン持続 × 滑らかな `ampeg_attack` / `ampeg_release`）。
   - 各フォルダに `instrument.sfz`、`LICENSE*.txt`、および `SOURCES.md`（上流リポジトリURL・コミットハッシュまたはリリース版・録音者/作者クレジット・ライセンス・選抜/トリム/ループ点設定等の加工有無）を必ず記録する。
2. **カタログ登録（`src/core/patch-catalog.js`）**
   - `routeAPatches` に以下の 3 エントリを追加する：
     - `patchId: 'sfz-grand-piano'`, `kind: 'instrument'`, `category: 'piano'`, `name: 'SFZ Grand Piano'`
     - `patchId: 'sfz-electric-bass'`, `kind: 'instrument'`, `category: 'bass'`, `name: 'SFZ Electric Bass'`
     - `patchId: 'sfz-strings-ensemble'`, `kind: 'instrument'`, `category: 'strings'`, `name: 'SFZ Strings Ensemble'`
3. **ドキュメント更新と統合テスト追加**
   - `README.md` の「SFZ音源」節に 3 パックの概要と出典リンクを追記する。
   - `tests/sfz-patches.test.mjs` および `tests/mcp-closed-loop.test.mjs` に検証を追加：
     - 3 パックすべての `instrument.sfz` と参照音声ファイルが実在・パース可能であること。
     - ピアノのベロシティレイヤー切替、エレキベースのラウンドロビン切替と再現性、ストリングスの `loop_sustain` による長音（例：4拍〜8拍全音符）の途切れない持続を検証。
     - MCP から「実録ドラム＋実録エレキベース＋実録グランドピアノ＋実録ストリングス＋WASM FM＋実測/FDNリバーブ＋M4 DSP」を使ったアンサンブルを作成・音響解析・24-bit WAV 書き出しできることを検証。

### やらないこと
- 合成波形（オシレータ生成WAV）を実録と偽って同梱しない（必ず本物の実録オープン素材を使用し `SOURCES.md` に出典を明記すること）。
- 3 パック合計で 12 MiB を大きく超える巨大ファイルをコミットしない。

### 受け入れ条件
- [ ] 3 パックすべてに正確な `SOURCES.md` とライセンスファイルが含まれている。
- [ ] `git status` 上、追加アセット容量がコンパクト（合計 ~12 MiB 以下目安）である。
- [ ] `npm run test:unit`、`npm test`、`node --check src/main.js` がすべてパスする。

---

## Issue M5A-3: ブラウザ DAW の IR v2 JSON 入出力と 128 小節フル尺アレンジメント対応

### 概要
MCP が保存する `MuseProject IR v2`（`960 PPQN`・フル尺・新音源パッチ・M4 エフェクト設定）をブラウザ画面（`index.html`）で切り捨てなくインポート・保持・再エクスポートできるようにし、ブラウザ UI の最大曲尺を従来の 16 小節（256 ステップ）から **128 小節（2048 ステップ）** へ拡張してください。

### やること
1. **曲尺上限の 128 小節（2048 ステップ）拡張**
   - `src/core/constants.js`: `MAX_STEPS` を `2048`（`128 * DEFAULT_STEPS`）に拡張する。
   - **重要（既存マイグレーション互換）**：`src/core/migrate-v1.js` の `migrateV2ToV1(doc, v1Extras, options)` で `clampToLegacyMaxSteps: true`（既定値）が指定された際の従来 V1 上限（`256` ステップ）定数は `LEGACY_V1_MAX_STEPS = 256` として分離維持し、既存の `tests/migrate-v1-v2.test.mjs`（「既定では 256 ステップにキャップし、`clampToLegacyMaxSteps: false` でフル尺を保持する」契約）を壊さないこと。
   - `index.html` / `src/main.js` のステップ数選択 UI・バリデーション・テイク／アレンジメント／オートメーション範囲判定が最大 2048 ステップ（128 小節）まで破綻なく動作するようにする（ステップ数 `<select>` には 384 / 512 / 1024 / 2048 またはインポート曲の任意ステップ数オプションを動的に扱えるようにする）。
2. **ブラウザでの IR v2 JSON 自動判別インポート**
   - `src/main.js` の `importProject`（`#projectFile` 読込）で、読み込んだ JSON が `isProjectV2(raw)` の場合に `validateProjectV2(raw)` → `migrateV2ToV1(raw, null, { clampToLegacyMaxSteps: false })` でブラウザ状態へ変換する（外部 URI の `audio` アセットがある場合は `fetch` で Base64 解決してから渡す）。
   - その際、V1 構造だけでは落ちてしまう以下の **Route A 拡張設定** を各トラックおよびプロジェクト状態にメタデータとして保持し、Undo/Redo・ブラウザ保存（IndexedDB）・再エクスポートで失われないようにする：
     - トラックの抽象音源指定（`routePatch: { patchId, assetId, params }` — SFZ 音源や `wasm-fm-keys` 等）
     - トラックの M4 インサート配列（`routeEffects` — `vca-compressor`, `transient-shaper`, `dynamic-eq`）
     - 共有リバーブバスの Route A 設定（`openair-patrington` / カスタム `audio-ir` アセット / `fdn-room` とそのパラメータ）
     - トラックの `role` や `meta`（`id`, `title`, `genre`, `mixTarget`）
3. **ブラウザからの「IR v2 JSON エクスポート」追加**
   - `index.html` のプロジェクト設定エリア（既存の `#btnProjectExport` の隣）に `<button id="btnProjectExportV2">IR v2をエクスポート</button>` を追加する。
   - 現在のブラウザ `state` を `migrateV1ToV2(serializeProject())` で変換した上で、上記で保持している `routePatch`・`routeEffects`・実測/FDN リバーブ・`meta` を正確に書き戻し、`validateProjectV2` を通した `MuseProject IR v2` JSON（`.muse.json` または `.json`）としてダウンロードする。
   - ※ 既存の `#btnProjectExport`（従来 V1 JSON エクスポート）は後方互換のためそのまま残す。
4. **テストの追加**
   - `tests/headless-render.test.mjs`:
     - MCP（または `ProjectSession`）で作成した **32小節（512ステップ）・`sfz-acoustic-kit`・新SFZ音源・`wasm-fm-keys`・`vca-compressor`・`fdn-room`・960 PPQN 端数ノート入り** の IR v2 JSON を `index.html` の `#projectFile` にインポートし、コンソールエラー 0 件で 512 ステップ全トラックが読み込まれることを検証。
     - 続けて `#btnProjectExportV2` でダウンロードした JSON が `validateProjectV2` を通過し、32小節・パッチID・M4 インサート・FDN 設定・ノート位置が欠落なく往復（ラウンドトリップ）することを検証。

### やらないこと
- 既存の V1 JSON インポート／エクスポートや `demo-baseline.json` のゴールデン WAV 出音パリティを壊さない。

### 受け入れ条件
- [ ] `index.html` で V1 JSON と IR v2 JSON の両方を `#projectFile` からインポートできる。
- [ ] 16小節超（最大128小節）の IR v2 プロジェクトが切り捨てられずに読み込まれ、`#btnProjectExportV2` で無劣化再出力できる。
- [ ] `npm run test:unit`、`npm test`、`node --check src/main.js` がすべてパスする。

---

## Issue M5A-4: ブラウザ UI での M3/M5A 音源・実測/FDN リバーブ・M4 DSP 選択とライブ試聴

### 概要
M5A-3 でブラウザ `state` に保持できるようになった Route A 音源（SFZ 実録パック群・WASM FM）と M4 DSP（VCA コンプレッサー・トランジェントシェイパー・ダイナミック EQ・実測教会 IR・FDN リバーブ）を、**ブラウザのライブ再生・鍵盤試聴・ブラウザ音声書き出しの全経路に接続し、画面 UI から直接選択・調整できるようにしてください。**

### やること
1. **ライブ音声グラフ＆ブラウザ書き出し経路への Route A 音源・DSP 統合**
   - ブラウザ内のオフライン書き出し（WAV / MP3 / FLAC / ステム ZIP / トラックフリーズ / 動画書き出し / 書き出し前診断）で、`prepareRouteAPatches`・`prepareRouteAReverb`・`prepareTrackEffects`（および `instrument` トラックからのサイドチェイン `triggerPitch`）が有効になるように統合する。
   - ライブ再生（`ensureCtx()` / `graph`）でも、トラックに `routePatch` や `routeEffects`、プロジェクトに `openair-patrington` / `fdn-room` が設定されている場合に非同期でアセットと AudioWorklet（`fm-worklet.js`, `route-effects.worklet.js`）をロードしてライブグラフへ接続し、再生ボタン・ピアノロールクリック試聴・Web MIDI キーボード演奏のすべてで実際の新音源・新エフェクトが鳴るようにする。
2. **UI コントロールの追加（`index.html` / `src/main.js`）**
   - **トラック音源選択**:
     - ピッチ系トラック（シンセ／ベース）で、従来の波形／内蔵プリセットに加え、カタログ上の Route A パッチ（`sfz-grand-piano`, `sfz-electric-bass`, `sfz-strings-ensemble`, `sfz-acoustic-kit`, `sfz-demo`, `wasm-fm-keys`）を選択できるようにする。
     - `wasm-fm-keys` 選択時は `ratio`、`modulationIndex`、`attackMs`、`releaseMs` を UI から調整できるようにする。
   - **共有リバーブ選択**:
     - エフェクト／マスターのリバーブプリセット選択肢に `openair-patrington`（実測教会 IR）と `fdn-room`（FDN ルーム：`decaySec`, `dampingHz`, `preDelayMs` 調整欄付き）を追加する。
   - **トラック M4 エフェクト設定**:
     - 各トラックのエフェクト設定欄（既存のディストーション／ビットクラッシャー／フェイザーの下または隣）で、`vca-compressor`・`transient-shaper`・`dynamic-eq` の有効／無効と各パラメータ（`src/core/effect-params.js` の定義値・範囲に準拠）を編集できるようにする。
   - すべての UI 変更が Undo/Redo、ブラウザ保存（IndexedDB）、および `#btnProjectExportV2`（IR v2 エクスポート）に反映されるようにする。
3. **ドキュメント更新とヘッドレス UI テスト追加**
   - `README.md` にブラウザ画面からの SFZ / WASM FM / 実測・FDN リバーブ / 新トラックエフェクトの使い方を追記する。
   - `tests/headless-render.test.mjs`:
     - ヘッドレス Chromium で `index.html` を開き、UI 操作でトラック音源を `sfz-grand-piano`（または `wasm-fm-keys`）に切り替え、`vca-compressor` と `fdn-room`（または `openair-patrington`）を有効にしてブラウザの WAV 書き出しを実行し、無音やエラーにならずエフェクト前後の音響指標が変化すること、かつ Undo/Redo と IR v2 エクスポートに反映されることを検証する。
     - デモプロジェクト初期状態での `demo-baseline.json` 出音パリティが 100% 維持されていることを検証する。

### やらないこと
- デモプロジェクトの初期音色や既定エフェクト値を変更しない（`demo-baseline.json` パリティ厳守）。

### 受け入れ条件
- [ ] ブラウザ UI 上で全 SFZ パック・`wasm-fm-keys`・実測 IR・`fdn-room`・M4 トラックエフェクト 3 種を選択・調整・試聴・WAV 書き出しできる。
- [ ] `npm run test:unit`、`npm test`、`node --check src/main.js` がすべてパスする。

---

## Issue M5A-5: 追加依存ゼロの MCP `browser_preview_sync` リアルタイム画面同期

### 概要
現在 `{ connected: false }` のスタブとなっている MCP ツール `browser_preview_sync` を本実装し、ユーザーがローカル開発サーバー（`npm run dev`）で `muse-daw` を開いているときに、AI が MCP で編集した楽曲・音色・ミックスがその場でブラウザ画面にリアルタイム反映・シーク・再生されるようにしてください。

### やること
1. **`tools/dev-server.mjs` への軽量 SSE 同期エンドポイント追加（外部 npm 依存ゼロ）**
   - Node.js 標準 `node:http` のみを使い、`createDevServer` に以下のローカル同期ルートを追加する：
     - `GET /__muse_sync/events`: `Content-Type: text/event-stream` で接続中ブラウザタブを保持し、切断時にクリーンアップする（心拍コメント `: ping\n\n` 等も含めリークしないこと）。
     - `POST /__muse_sync/push`: リモートアドレスがループバック（`127.0.0.1`, `::1`, `::ffff:127.0.0.1`）であることを確認の上、JSON ボディ（上限 16 MiB：`{ project, play, seekBar }`）を受け取り、接続中の全 SSE クライアントへ `event: sync\ndata: ...\n\n` を送信して `{ connected: clientCount > 0, clientCount }` を JSON で返す。
2. **ブラウザ側同期クライアント（`src/ui/live-sync.js` 新規 ＋ `src/main.js` 接続）**
   - `location.hostname` が `'localhost'` または `'127.0.0.1'` または `'[::1]'` のときのみ `new EventSource('/__muse_sync/events')` を開始する（**GitHub Pages 等の本番静的サーバー上では一切リクエストを発行せず、エラーも出さないこと**）。
   - `sync` イベントを受信したら：
     - `payload.project`（IR v2）が含まれる場合、M5A-3/M5A-4 の IR v2 適用経路を使ってブラウザの `state`・トラック表示・音源／エフェクトグラフを非破壊更新する（Undo 履歴にも積むか安全に同期状態を表示する）。
     - `payload.seekBar`（1始まり整数）が指定された場合、再生位置またはループ／表示位置を該当小節へ移動する。
     - `payload.play === true` の場合、`AudioContext` が稼働可能（`running` または `resume()` 成功）なら再生を開始し、ブラウザの自動再生ポリシーでユーザー操作待ち（`suspended`）の場合はステータス欄に「MCPから同期しました（▶ 再生を押すと試聴できます）」と案内を表示する。`payload.play === false` の場合は再生停止する。
3. **MCP サーバー側の `browser_preview_sync` 実装（`mcp/tools/index.mjs`）**
   - `process.env.MUSE_DEV_SERVER_URL ?? 'http://127.0.0.1:3000'` の `/__muse_sync/push` に対して、現在の `store.session.getProject()` と `{ play: args.play, seekBar: args.seekBar }` を `fetch`（タイムアウト 3 秒程度）で POST する。
   - 開発サーバーが起動していない（`ECONNREFUSED` 等）またはブラウザタブが開いていない場合は、ツールエラーにせず `{ connected: false, clientCount: 0 }` を正常返却する。ブラウザタブが受信した場合は `{ connected: true, clientCount }` を返す。
4. **ドキュメント更新と E2E テスト追加**
   - `README.md` と `docs/mcp-protocol.md` に `browser_preview_sync` の使い方（`npm run dev` でブラウザを開いたまま MCP 操作するとリアルタイム同期される旨と `MUSE_DEV_SERVER_URL` 環境変数）を追記する。
   - `tests/mcp-closed-loop.test.mjs`:
     - サーバー未接続時に `browser_preview_sync` が `{ connected: false }` をエラーなく返すことを検証。
     - `createDevServer()` 上でヘッドレス Chromium が `index.html` を開いている状態に対し、`MUSE_DEV_SERVER_URL` を向けた MCP サーバーから曲編集＋ `browser_preview_sync({ seekBar: 2 })` を呼ぶと、`{ connected: true, clientCount: 1 }` が返り、開いているブラウザタブ側のトラック数・BPM・ノートが即座に更新されることを E2E 検証する。

### やらないこと
- `ws` などの外部 WebSocket パッケージを `package.json` に追加しない。
- GitHub Pages などの静的ホスティング上で 404 エラーやコンソールエラーを出さない。

### 受け入れ条件
- [ ] 追加 npm パッケージなしで MCP ⇔ 開いているブラウザ DAW タブ間のリアルタイム同期が動作する。
- [ ] 静的ホスティング時および開発サーバー未起動時にエラーが一切発生しない。
- [ ] `npm run test:unit`、`npm test`、`node --check src/main.js` がすべてパスする。
