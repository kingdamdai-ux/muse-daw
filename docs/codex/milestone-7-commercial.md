# Milestone 7 — 商用水準シンセ音色造形・高速ステムキャッシュ・バスグルーDSP・32小節フルアレンジ制作（M7-1 〜 M7-5）

## 目標

Milestone 6 で完成した `MUSE_AUDIO_BACKEND=hybrid`（Route A × Route B 統合パイプライン）をさらに引き上げ、AI エージェントが商用レコード水準のフルアレンジ楽曲を**「自在な音色変化・サブグループバスのまとまり（Glue）・10ピース実録ドラム表現・セクション間の抑揚設計・高速な反復速度」**で自律制作できるようにする。

具体的には以下の 5 つの天井を順に解消する：

1. **CLAP 通信 v5（`M7-1`）**: シンセマクロパラメータ制御（`macro1`〜`macro8` の静的設定＆時間オートメーション via `CLAP_EXT_PARAMS`）、1曲内の複数 `.clap` バイナリ混在、および CLAP トラック上限の `8` → `32` 拡張。
2. **コンテンツアドレス型 CLAP ドライステムキャッシュ（`M7-2`）**: ミックス／バス／マスタリング調整のみの反復で C++ ホスト再実行を `0 ms`（キャッシュヒット）にし、1 トラック編集時も当該トラックのみ再レンダリングすることで、AI 閉ループ反復を 5〜8 倍高速化＆ `audio_ab_compare` を完全決定論化する。
3. **サブグループバス DSP 解放（`M7-3`）**: `bus_configure`（`kind: "group"`）の `inserts` に `vca-compressor`・`transient-shaper`・`dynamic-eq` を開放し、Drum Bus / Synth Bus / Acoustic Bus のグルーコンプや帯域整理を実現する。
4. **10 ピース実録ドラム拡張 ＆ タイトなスタジオ実測 IR 追加（`M7-4`）**: `sfz-acoustic-kit`（CC0 Virtuosity Drums）を Sidestick・Snare 3vel×2RR・Pedal HH・Mid/High Tom・Crash・Ride を含む 11 ピッチ GM 編成へ拡張し、現代ポップス／エレクトロ向けのタイトな実測ステレオ IR（OpenAIR）を追加する。
5. **セクション別ダイナミクス＆LRA 解析と 32小節・10トラック実曲「Glass Skyline」（`M7-5`）**: `audio_analyze_mix` に EBU R128 `master.lraLu` と `includeSections: true`（追加レンダリングなしのセクション別 LUFS / True Peak / Crest / 7帯域RMS 計測）を追加し、32 小節・10 トラック＋3 グループバスの実曲ショーケースで統合検証する。

`main`（M6 統合済み `d485210` 以降）を起点に、**M7-1 → M7-2 → M7-3 → M7-4 → M7-5** の順で 1 件ずつ PR（または段階コミット）を作成する。既存の `web` / `clap` / `hybrid` テストおよび `demo-baseline.json` のゴールデンパリティはすべて維持する。

---

## 実装順序サマリ

| PR | 成果物 | そのPRの完了条件 |
|---|---|---|
| **M7-1 — CLAP通信v5（Macroパラメータ制御・複数CLAP混在・32トラック解放）** | C++ `muse-clap-host.exe` v5（`CLAP_EXT_PARAMS` による `macro1`..`macro8` 初期値＆連続オートメーション送信、最大32トラック）、`reference-sine.clap` への `CLAP_EXT_PARAMS` 追加、`HybridBackend` の複数 `.clap` バイナリ別バッチ実行。 | `reference-sine.clap` と Surge XT 実機で `macro1`..`macro8` の静的値・時間変化が出音に反映され、9トラック以上および複数 `.clap` バイナリ混在が動作する。IR v2 にネイティブ ID を一切含めない。 |
| **M7-2 — コンテンツアドレス型 CLAP ドライステムキャッシュ** | `mcp/backends/stem-cache.mjs`（SHA-256 入力キー・LRU 容量制限・アトミック書込・`dispose()` 削除）を実装し `HybridBackend` に統合。 | ミキサー・バス・マスタリング変更のみの `audio_analyze_mix` / `audio_ab_compare` / `browser_preview_sync` / `audio_export` でホスト起動回数が `0回` になり、1トラック編集時はその1トラックのみ再レンダリングされる。 |
| **M7-3 — サブグループバス DSP 解放（Drum / Synth Bus Glue）** | `bus_configure`（`kind: "group"`）で `vca-compressor`・`transient-shaper`・`dynamic-eq` を許可し、`render-engine.js` の `folderBuses`・V1/V2 変換・ブラウザ UI に統合。 | グループバス上の VCA コンプ・トランジェントシェイパー・Dynamic EQ がマスターミックス（およびライブ再生）に効き、個別トラックステム（`stem` / `masking`）はバス合算前のトラック音を維持する。 |
| **M7-4 — 10ピース実録ドラム（`sfz-acoustic-kit` GM拡張）＆スタジオ実測IR追加** | CC0 `Virtuosity Drums` から Sidestick(`37`)、Snare 3vel×2RR(`38`)、Pedal HH(`44`)、Mid/High Tom(`47`,`50`)、Crash(`49`)、Ride(`51`) を追加。OpenAIR からタイトな実測 IR を 1 種同梱。 | 16分スネア連打で RR が交互発音し、Pedal/Closed HH で Open HH がチョークされ、全11ピッチが発音する。新実測 IR が検索・選択・残響計測できる。 |
| **M7-5 — セクション別ダイナミクス＆LRA解析と 32小節・10トラック実曲「Glass Skyline」** | `audio_analyze_mix` に `master.lraLu` と `includeSections: true` を追加。32小節・10トラック＋3グループバスの実曲 `glass-skyline.mjs` と実機テストを追加。 | 1回のレンダリングからセクション別指標と LRA が得られ、「Glass Skyline」で `Chorus LUFS >= Verse LUFS + 2.0 LU`、マスター `-13.0 ± 1.0 LUFS`、`True Peak <= -1.0 dBTP` を満たす WAV / FLAC / 10本ステム ZIP が高速出力される。 |

---

## Issue M7-1: CLAP 通信 v5 — シンセマクロ制御（`CLAP_EXT_PARAMS`）・複数 CLAP バイナリ混在・32 トラック解放

### 概要
CLAP 音源の音色造形（フィルタ開閉、倍音変化、ビルドアップのスイープ等）をエンジン非依存の正規化マクロ **`macro1` 〜 `macro8`（`0.0` 〜 `1.0`）** として開放し、同時に CLAP トラック数上限を `8` → **`32`** へ引き上げ、`HybridBackend` で 1 曲内に複数の異なる `.clap` プラグインバイナリを混在できるようにしてください。

### やること
1. **エンジン非依存の正規化マクロ仕様（`src/core/` & `docs/`）**
   - `MuseProject IR v2` には生の CLAP `param_id` やプラグイン固有情報を持ち込まない。
   - `track.instrument.params` に `macro1` 〜 `macro8`（数値 `0.0` 〜 `1.0`）を指定可能とする。
   - `track.automation`（`automation_write` で `targetId: trackId, param: "macro1" .. "macro8"`）に `0.0` 〜 `1.0` の時間変化ポイント（`step` / `linear` / `bezier`）を記録可能にする（必要に応じて `src/core/commands.js` / `mcp/tools/schemas.mjs` の許可パラメータ一覧に `"macro1"`..`"macro8"` を追加すること）。
   - **Route A フォールバック対応（`src/core/patch-catalog.js`, `src/core/migrate-v1.js`）**:
     - `synthFallbacks` パッチの `parameters` に `macro1`..`macro8`（`{ min: 0, max: 1 }`）を公開する。
     - Route A（Web / ブラウザ代替音源）で変換する際、`instrument.params.macro1` が指定されていればシンセフィルタ `cutoff`（例：`300 * (40 ** macro1)` Hz 等の自然な対数マッピング）へ、`instrument.params.macro2` が指定されていれば `release` スケーリングへ反映し、ネイティブ未導入環境でもマクロ設定の音楽的意図が反映されるようにする。
2. **C++ ホスト通信プロトコル v5 と `reference-sine.clap` 拡張（`tools/native/`）**
   - `version == 5` を追加（`version` 1〜4 の既存挙動・エラーメッセージは完全維持）：
     - `tracks.size()` の上限を `version == 5` では **`32`** とする（v2〜v4 は従来通り `8`）。
     - トラックイベントに `{ "frame": <uint32>, "type": "param", "key": "macro1".."macro8", "value": <0.0..1.0> }` を追加する。同フレームのイベント順序は `off` → `cc` / `pitch` / `param` → `on` とする。
     - **重要（Surge XT のプリセット読込と Macro ID 解決の注意点）**：
       - Surge XT 1.3.4 のファクトリー `.fxp` プリセットは、ロード後に `Macro 1`〜`Macro 8` の表示名（`clap_param_info_t.name`）を `"Filter"` や `"Timbre"` 等へ書き換える場合がある一方、CLAP 仕様により **`clap_id` はプリセットロード前後で不変** である。
       - したがって、`p->init(p)` 直後（`loader->from_location(...)` を呼ぶ前の初期パッチ状態）に `CLAP_EXT_PARAMS`（`clap_plugin_params_t`）を走査して `name` が `"Macro 1"` 〜 `"Macro 8"` に一致する 8 個の `clap_id` を確定し、`from_location(...)` 完了後に各 `clap_id` の最新 `clap_param_info_t`（`cookie`, `min_value`, `max_value`, `flags`）を再取得して `min_value + value * (max_value - min_value)` へ変換し、`clap_event_param_value_t`（`CLAP_EVENT_PARAM_VALUE`, `note_id = -1, port_index = -1, channel = -1, key = -1`）として `process()` に渡すこと。
       - トラックに `param` イベントが含まれるにもかかわらずプラグインが `CLAP_EXT_PARAMS` を持たない、または対象マクロ解決に失敗した場合は明快なエラーで失敗させる。
     - **`tools/native/reference-sine.cpp` への `CLAP_EXT_PARAMS` 実装**:
       - `Macro 1`（例：倍音／波形ブレンド `0..1` で純粋サイン波から倍音豊かな音へ連続変化）および `Macro 2`（例：ステレオデチューンまたは振幅変調深さ `0..1`）を公開し、Surge XT なしの `npm run test:native` でも `v5` パラメータ制御と時間オートメーションを決定論的に検証できるようにする。
     - `muse-clap-host.exe` と `reference-sine.clap` を再ビルドして動作確認する。
3. **Node 側 v5 プラン生成と複数 CLAP バイナリ混在対応（`mcp/backends/`, `tools/dev-server.mjs`）**
   - `clap-render.mjs`: `prepareClapRenderV5` を追加（最大 32 トラック、`instrument.params.macro1..8` を `frame: 0` の `param` イベントへ、`track.automation.macro1..8` を `960` フレーム＝`20 ms` 刻み補間の `param` イベントへ変換）。
   - `HybridBackend`（`mcp/backends/hybrid.mjs`）:
     - 非ミュートの登録 CLAP トラックを **プラグインバイナリ（`pluginId + path + sha256`）ごとにグルーピング** し、バイナリグループごとに `withDryStems`（v5）を実行して全ドライステムを統合する。これにより 1 曲内で `Surge XT.clap` と `reference-sine.clap`（および将来の別 `.clap` 音源）を自由に混在でき、かつ最大 32 本の CLAP トラックを扱えるようにする。
   - `tools/dev-server.mjs`: `/__muse_sync/stems/<uuid>/<index>.wav` の `<index>` 許可範囲を `0..7` から `0..31` へ拡張する。
4. **テストの追加**
   - `tests/clap-backend.test.mjs`: v5 の 32 トラック上限、`macro1`..`macro8` 初期値＆ `linear`/`bezier` オートメーション補間、複数 `.clap` バイナリ混在バッチの単体テスト。
   - `tests/native-clap.test.mjs`: `reference-sine.clap` で `macro1` 変化により倍音スペクトルが明確に変化することの実機検証。
   - `tests/surge.test.mjs`: Surge XT 実機プリセット（マクロ名がカスタム改名されているファクトリーパッチを含む）で `macro1` の初期値変更およびオートメーションスイープが出音（帯域別 RMS）を明確に変化させること、および `reference-sine.clap` + `Surge XT.clap` 混在プロジェクトが `hybrid` でレンダリングできることの実機検証。

### 受け入れ条件
- [ ] v1〜v4 の既存テストが 100% そのままパスする。
- [ ] IR v2 JSON に生の CLAP `param_id` やファイルパスが一切含まれない。
- [ ] `npm test`, `npm run test:native`, `npm run test:surge`, `npm run test:hybrid` がすべてパスする。

---

## Issue M7-2: コンテンツアドレス型 CLAP ドライステムキャッシュ（閉ループ反復の高速化 ＆ A/B 比較の決定論化）

### 概要
`HybridBackend` で `audio_analyze_mix`・`audio_ab_compare`・`browser_preview_sync`・`audio_export` を繰り返す際、ノートやマクロが変わっていない CLAP トラックのドライ WAV をセッション内コンテンツアドレスキャッシュから即座に再利用し、AI のミックス／マスタリング反復を数倍高速化してください。

### やること
1. **`ClapStemCache` の実装（`mcp/backends/stem-cache.mjs`）**
   - セッション専用の一時ディレクトリ（`mkdtemp(join(tmpdir(), 'muse-stem-cache-'))`）にドライユニティ WAV を保持する LRU キャッシュを実装する。
   - **キャッシュキー（SHA-256）の構成要素**:
     - トラックのドライ出力を完全に決定する入力のみを含める：
       `protocolVersion`、ホストバイナリ識別子（`mtimeMs` + `size` 等）、`pluginSha256`、`pluginId`、`presetSha256`（存在時）、`sampleRate`、`frames`、`tempoSegments`、および対象トラックの `events`（`on`/`off`/`cc`/`pitch`/`param` 全イベント列）。
     - **絶対に含めてはならないもの**：トラックの `gainDb`、`pan`、`mute`、`solo`、`eq`、`inserts`、`sends`、`sidechain`、`outputBusId`、バス設定、マスター設定、トラック名（これらを変えてもキャッシュが 100% ヒットするようにするため）。
   - **安全性・容量管理**:
     - アトミック書込（`.tmp` に書き出し＋44バイト WAV ヘッダ/サイズ検証後に `rename`）を行い、失敗時や中断時の破損ファイルを残さない。
     - 合計バイト数上限（既定 `512 * 1024 * 1024` バイト、`maxBytes` オプションでテスト用小容量指定可）を超えたら最終参照の古いエントリから LRU 削除する（現在進行中のレンダーで参照中の一時パスを消さないよう参照カウントまたはコピー/ハードリンク保護を行うこと）。
     - `dispose()` でキャッシュディレクトリ全体を削除する。
2. **`HybridBackend` への統合（`mcp/backends/hybrid.mjs`, `mcp/backends/clap.mjs`）**
   - `withStems` 実行時、各 CLAP トラックのキャッシュキーを計算して `ClapStemCache` を照会する：
     - **全トラック Hit**: `muse-clap-host.exe` を一切起動せず（起動回数 `+0`）、キャッシュ済み WAV をそのまま供給する。
     - **部分 Miss**: Miss したトラック群のみを（バイナリグループ単位で）`muse-clap-host.exe` に渡してドライ WAV を生成し、キャッシュへ登録したうえで Hit トラックと結合して供給する。
   - テスト検証用に `backend.cacheStats()`（`{ hits, misses, hostRuns, bytes, entries }` 等）を参照できるようにする。
3. **テストの追加**
   - `tests/clap-backend.test.mjs`:
     - ミキサー（`gainDb`, `pan`, `eq`, `vca-compressor`）・バス・マスター変更後の `analyzeMix` および `audio_ab_compare` で `hostRuns` が増えず全トラック `hits` になること。
     - 3 トラック中 1 トラックのノートまたは `macro1` を変更した際、変更した 1 トラックだけが再レンダリング（`misses +1`, 他 2 トラックは `hits +2`）されること。
     - `maxBytes` 上限超過時の LRU 退避と `dispose()` 後のディレクトリ消去が正しく動作すること。

### 受け入れ条件
- [ ] ミックス・マスタリング反復時に無駄な C++ ホスト起動が発生しない。
- [ ] ノート・テンポ・曲尺・プリセット・マクロ・CC のいずれかが 1 箇所でも変わったトラックは確実にキャッシュミスして最新音で再レンダリングされる。
- [ ] 全テストスイートがパスし、`npm run test:hybrid` の実行時間も大幅に短縮される。

---

## Issue M7-3: サブグループバス DSP 解放（Drum / Synth / Acoustic Bus への VCA コンプ・トランジェント・Dynamic EQ 適用）

### 概要
`bus_configure` で作成するサブグループバス（`kind: "group"`）の `inserts` に `vca-compressor`・`transient-shaper`・`dynamic-eq` を設定できるようにし、複数トラックを束ねた **Drum Bus Glue（バスコンプ）** や **Synth Bus Dynamic EQ** をオフラインレンダリング・音響解析・ブラウザライブ試聴のすべてで機能させてください。

### やること
1. **バリデーションとマイグレーション対応（`src/core/effect-params.js`, `src/core/migrate-v1.js`, `src/ui/project-v2.js`）**
   - `validateEffectSettings(project)`: `bus.kind === 'group'` の `bus.inserts` に対して `isTrackEffect(effect.type)`（`vca-compressor`, `transient-shaper`, `dynamic-eq`）を許可し、`normalizeEffectParams` でパラメータ範囲を検証する（`fdn-room` リバーブは引き続き `bus.kind === 'aux'` 専用、逆に `bus.kind === 'aux'` へのトラックエフェクト指定はエラーのままでよい、または明確に仕様化する）。
   - V2 ⇔ V1 変換およびブラウザの IR v2 インポート／エクスポート／Undo 履歴で、グループバス（`folders`）の `inserts` が欠落せず保持されるようにする。
2. **Web Audio グループバスへの M4 DSP 配線（`src/audio/dsp/route-effects.js`, `src/audio/route-project.js`, `src/audio/render-engine.js`, `src/main.js`）**
   - `prepareBusEffects(project, folders)` を追加し、有効なグループバスインサートを正規化して `audioProject.busEffects`（`Map<Folder, NormalizedEffect[]>`）として渡す。
   - `render-engine.js` の `syncFolderMix()` において、`buses.dry`（子トラックのドライ出力合算経路）にバス用 `createRouteEffectNode` チェーンを挿入する：
     - 信号順：**子トラック `channel.output` 合算 → バス `routeEffects`（`transient-shaper` / `vca-compressor` / `dynamic-eq` 配列順） → バス `gain`（`folder.vol` / `folder.mute`） → バス `pan`（`folder.pan`） → `outputDestinations.dry`（マスター入力）**。
     - ライブ再生中にバスインサート設定が変更された場合も、トラックインサート同様にノード再接続で即時反映されるようにする。
     - `renderWav` の `routeEffectsReady` 条件にグループバスインサートの存在を含め、トラックインサートが 0 件でバスインサートのみ存在する曲でも `loadRouteEffects(off)` が必ず実行されるようにする。
   - **ルーティング一貫性**：
     - `routing === 'mix'`（マスター書き出し・全体解析・ライブ再生）では `folderRouting` が有効なためグループバス DSP が適用される。
     - `routing === 'stem'` および `routing === 'masking'` では従来通り `folderRouting` を使わず、バス合算前の個別トラック音声（トラック自身のインサート適用後）を出力する。
3. **テストの追加**
   - `tests/route-effects.test.mjs` & `tests/mcp-closed-loop.test.mjs`:
     - MCP の `bus_configure({ kind: "group", name: "Drum Bus", inserts: [{ id: "glue", type: "vca-compressor", enabled: true, params: { thresholdDb: -24, ratio: 6, attackMs: 5, makeupDb: 0 } }] })` に 2 トラックをルーティングし、`audio_ab_compare` でマスターのピーク／クレストファクターが確実に圧縮され、個別ステム（`includeStems: true`）はバス圧縮前のトラックレベルを保ち、`.muse.json` の保存・再読込・ブラウザインポート/再エクスポートでバス `inserts` が完全保持されることを検証。
     - 不正なバスエフェクトパラメータ指定時にロールバックされることを検証。

### 受け入れ条件
- [ ] `src/core/*` と `src/audio/*` のレイヤー規約（DOM 非依存・ゼロビルド相対 ESM）を完全遵守している。
- [ ] グループバス上の `vca-compressor`・`transient-shaper`・`dynamic-eq` がオフライン・ライブ双方で正確に動作する。
- [ ] 全テストスイートがパスし、`demo-baseline.json` のパリティが維持される。

---

## Issue M7-4: フル編成 10 ピース実録ドラム（`sfz-acoustic-kit` GM 拡張）＆ タイトなスタジオ実測 IR 追加

### 概要
現在 5 ピッチのみの `sfz-acoustic-kit` を、同じ上流 CC0 音源（`Virtuosity Drums`）から **General MIDI 準拠の 11 ピッチ・10 ピースフル編成（スネア複数 RR・リム・ペダル HH・3 タム・クラッシュ・ライド追加）** へ拡張し、併せて現代的なタイトミックス向けの **実測ステレオルーム／ホール IR** を 1 種同梱してください。

### やること
1. **`assets/instruments/sfz-acoustic-kit/` の 10 ピース GM 拡張**
   - 上流 `Virtuosity Drums`（`https://github.com/sfzinstruments/virtuosity_drums`、CC0 1.0、リビジョン `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`）から実録サンプル（FLAC、48 kHz または元サンプルレート、過度な余韻無音があれば自然な減衰末まで軽量トリムしても未改変でも可。ただしキット全体で **8 MiB 以下** に収めること）を選抜し、以下の 11 ピッチをサポートする：
     - `36` (`kick`): Kick — 既存互換（2 vel × `seq_length=2` RR、サイドチェイントリガー互換維持）
     - `37` (`sidestick`): Sidestick / Rim — 2 vel × `seq_length=2` RR（Verse 等の繊細なリム刻み用）
     - `38` (`snare`): Snare — **3 vel レイヤー × `seq_length=2` RR**（ゴーストノート〜強打の表現力強化と 16 分スネアロールのマシンガン効果解消）
     - `42` (`closed-hihat`): Closed Hi-Hat — 既存互換（2 vel × 2 RR, `group=1`）
     - `44` (`pedal-hihat`): Pedal / Foot Hi-Hat — 2 vel × 2 RR, `group=1`（Open HH をチョーク）
     - `45` (`low-tom`): Low Tom — 2 vel × 2 RR
     - `46` (`open-hihat`): Open Hi-Hat — 既存互換（2 vel × 2 RR, `off_by=1`）
     - `47` (`mid-tom`): Mid Tom — 2 vel × 2 RR
     - `49` (`crash`): Crash Cymbal — 2 vel × 2 RR（サビ頭等のアクセント用）
     - `50` (`high-tom`): High Tom — 2 vel × 2 RR
     - `51` (`ride`): Ride Cymbal — 2 vel × 2 RR（サビ・ブリッジのライド刻み用）
   - `src/core/patch-catalog.js` の `sfz-acoustic-kit.notes` メタデータを上記 11 ピッチ一覧に更新し、AI が `catalog_search_sounds({ kind: "drum" })` で全ドラムピースの MIDI ノート番号を即座に参照できるようにする。
   - `assets/instruments/sfz-acoustic-kit/SOURCES.md` に追加ファイルの正確な上流パスと加工有無を追記する。
2. **タイトな実測ステレオ IR の追加（`assets/ir/` & `src/core/patch-catalog.js`）**
   - OpenAIR（University of York、CC BY 4.0、または CC0 の実測音響 IR）から、教会 `openair-patrington`（長い残響）と明確にキャラクターが異なる **タイトなスタジオ／講堂／チェンバー空間（目安 RT60 `0.4〜1.0 秒` 前後、ファイルサイズ 2 MiB 以下）** のステレオ IR を 1 種同梱する（例：`openair-rymer` 等、実空間名に基づく明快な `patchId`）。
   - `SOURCES.md`（出典 URL・クレジット・ライセンス・SHA-256）を同梱し、`routeAPatches` に `kind: 'ir', category: 'reverb'` として登録する。
3. **テストの追加**
   - `tests/sfz-patches.test.mjs`:
     - `sfz-acoustic-kit` の全 11 ピッチが非無音で発音し、スネア（`38`）の連打で RR1 / RR2 が異なる波形を返し、3 段階ベロシティでレベルと音色が変化し、Pedal HH（`44`）および Closed HH（`42`）が Open HH（`46`）を確実にチョークし、3 タム（`45 < 47 < 50`）のピッチ重心またはスペクトル期待順が成立することを検証。
     - 新規実測 IR が `catalog_search_sounds({ kind: "ir" })` で見つかり、`bus_configure` のリバーブプリセットとして設定して `openair-patrington` より短いタイトな残響テールを生成することを検証。

### 受け入れ条件
- [ ] 追加アセットすべてに正確な `SOURCES.md` とライセンス帰属が含まれ、合計追加サイズがコンパクト（~10 MiB 以下）である。
- [ ] 既存の `sfz-acoustic-kit` 使用テスト（サイドチェイン検証や `Midnight Circuit` 等）がすべてグリーンでパスする。

---

## Issue M7-5: セクション別ダイナミクス＆LRA 解析（`includeSections`）と 32 小節・10 トラック実曲「Glass Skyline」

### 概要
AI がフル尺アレンジの「セクション間の盛り上がり（Verse → Build → Chorus の音圧・帯域リフト）」と「楽曲全体のダイナミクス幅（LRA）」を客観数値で設計・検証できるよう `audio_analyze_mix` を拡張し、Milestone 7 の全機能を結集した **32 小節・10 トラック＋3 サブグループバスの実曲ショーケース「Glass Skyline」** を実装してください。

### やること
1. **EBU R128 Loudness Range (`lraLu`) とセクション別解析（`includeSections`）の実装**
   - `src/audio/analysis/loudness.js` / `report.js`:
     - EBU Tech 3342 / ITU-R BS.1770 に準拠した **Loudness Range (`lraLu`)**（3 秒ショートターム K-weighted 窓、100 ms ステップ、絶対ゲート `-70 LUFS`、相対ゲート `-20 LU`、10%〜95% パーセンタイル差。有効窓不足の短尺信号では `null`）を実装し、`report.master.lraLu` に含める。
   - `audio_analyze_mix` への `includeSections?: boolean`（既定 `false`）追加（`src/audio/project-render.js`, `mcp/backends/clap-analysis.mjs`, `mcp/tools/schemas.mjs`）:
     - `includeSections: true` のとき、**追加の音声レンダリングは一切行わず**、すでにレンダリングしたマスター PCM から、`project.sections` のうち分析対象小節範囲 `[startBar, endBar]` と重なる各セクションのサンプルフレーム区間（`secondsBetweenTicks` ベース）を切り出して計測し、`report.sections` 配列として返す：
       - 各要素：`{ id, name, startBar, endBar, durationSec, integratedLufs, shortTermMaxLufs, truePeakDbtp, samplePeakDbfs, rmsDbfs, crestFactorDb, bandRmsDbfs }`（要求範囲でクリップされた場合は実測対象の `startBar` / `endBar`）。`project.sections` が空または未設定なら `sections: []`。
     - Web / Hybrid / CLAP の全バックエンドで同じ `lraLu` と `sections` 構造を返す。
2. **32 小節・10 トラック＋3 グループバス実曲ショーケース「Glass Skyline」（`tools/native/glass-skyline.mjs`）**
   - `package.json` に `"demo:skyline": "node tools/native/glass-skyline.mjs"` を追加する。
   - `MUSE_AUDIO_BACKEND=hybrid`（MCP ツール経由）で、**32 小節・124 BPM**・5 セクション構成（`Intro` 1–4、`Verse` 5–12、`Build` 13–16、`Chorus` 17–28、`Outro` 29–32）の楽曲 **「Glass Skyline」** を構築する：
     - **サブグループバス 3 本 ＋ Aux バス 2 本**:
       1. `Drum Bus`（`kind: "group"`、`transient-shaper` + `vca-compressor` バスグルー）：10 ピース `sfz-acoustic-kit`（Verse は Sidestick `37` + Closed HH、Build は 2-RR 16 分スネアロール `38` + Low/Mid/High タムフィル `45/47/50`、Chorus は Crash `49` + Ride `51` + Open/Pedal HH `46/44` チョーク）。
       2. `Acoustic Bus`（`kind: "group"`、`vca-compressor`）：`sfz-grand-piano`（`cc64` ペダル）＋ `sfz-electric-bass` ＋ `sfz-strings-ensemble`（Build〜Chorus で厚み追加）。
       3. `Synth Bus`（`kind: "group"`、`dynamic-eq` で中域の混雑を整理）：Surge XT 5 トラック以上（例：`synth-sub-bass`、`synth-poly` / `synth-chords`、`synth-arp`、`synth-warm-pad`、`synth-bright-lead`）＋もう 1 トラック（計 10 トラック編成、例：`wasm-fm-keys` または追加パーカッション／Surge パート）。Surge XT パートには **`macro1` / `macro2` の Build → Chorus オートメーションスイープ**、`cc1` / `pitch` 表現、および実録キックからのサイドチェインダッキングを活用する。
       4. 空間 Aux：M7-4 で追加したタイトなスタジオ実測 IR（ドラム＆アコースティックのまとまり用）＋ `fdn-room` または BPM 同期ディレイ（シンセ空間用）。
   - **AI Closed-Loop ミックス＆マスタリング**:
     - ラフミックスでスナップショット取得 → `audio_analyze_mix({ includeStems: true, includeMasking: true, includeSections: true })` でマスキング帯域とセクション間 LUFS 差を診断 → バス/チャンネル調整＆ True-Peak マキシマイザー追い込み（この反復で **M7-2 のステムキャッシュがヒットし Surge XT の再レンダリングが発生しない** こと！） → `audio_ab_compare` → `.muse.json`・`-analysis.json`・`-comparison.json`・24-bit WAV・24-bit FLAC・10 トラック `-stems.zip` を書き出す。
3. **テストとドキュメント総仕上げ**
   - `tests/core-and-analysis.test.mjs` & `tests/mcp-closed-loop.test.mjs`: `lraLu` の単体精度テスト（定常サイン波で `~0 LU`、2段階レベル信号で理論 LRA 値に一致）および `includeSections: true` の区間スライス精度テスト。
   - `tests/hybrid.test.mjs`: 「Glass Skyline」の統合検証（または専用テスト）を追加し、以下をすべてアサートする：
     - ポータブル IR v2 検証通過（全 10 トラック、`macro` パラメータ・グループバス `inserts`・5 セクション保持、ネイティブパス混入ゼロ）。
     - `Chorus` セクションの `integratedLufs` が `Verse` セクションより **`+2.0 LU` 以上高い** こと（音楽的なサビの盛り上がりの客観証明）。
     - 最終マスターが Integrated LUFS **`-13.0 ± 1.0 LUFS`**、True Peak **`<= -0.95 dBTP`**、位相相関 **`> 0.3`** に収まり、全 10 ステムが非無音・非 NaN であること。
     - ミックス追い込み・A/B 比較・WAV/FLAC/Stems 書き出し反復において `ClapStemCache` がヒットし、Surge XT ホスト起動が初回レンダーの 1 回のみであること。
   - `README.md`, `docs/architecture.md`, `docs/mcp-protocol.md` に M7 の新機能（v5 マクロ制御・複数 CLAP・ステムキャッシュ・グループバス DSP・10 ピースドラム・`lraLu` / `includeSections`・`npm run demo:skyline`）を簡潔に追記する。

### 受け入れ条件
- [ ] `CI_REQUIRE_BROWSER=1 npm test`, `npm run test:native`, `npm run test:surge`, `npm run test:hybrid` の全 4 スイートがすべてパスする。
- [ ] `node --check src/main.js` がパスし、`src/` 配下のゼロビルド ESM・4層依存規約が 100% 維持されている。
