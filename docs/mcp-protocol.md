# `muse-daw-mcp` プロトコル ＆ 客観音響解析仕様書

## 1. 概要

`muse-daw-mcp` は、AI エージェントが DOM 操作や生 JSON 全体の書き換えを行わずに、`muse-daw` の楽曲構造・打ち込み・音色・ミキシング・オフラインレンダリング・音響解析を精密に扱うための Model Context Protocol (MCP) サーバー仕様です（Milestone 2 で実装）。

- **内部時間基準**: `960 PPQN`（4/4拍子 1小節 = `3840 ticks`、16分音符 = `240 ticks`）。ただし AI が直感的に指定できるよう、`clip_write` 等では `{ bar, beat, durationBeats }` 形式と生 `tick` 形式の両方を受け付けます。
- **バックエンド選択** — 起動時に `MUSE_AUDIO_BACKEND` が未指定または `web` なら、従来の Route A（ヘッドレス Chromium）を使います。`clap` は Windows x64 と x64 版 Node.js でのみ有効です。未知の値や非対応環境では起動に失敗します。

### Route B の試験モード

[CLAP の導入手順](../tools/native/README.md)を参照してください。下記のツール一覧は既定の Route A を基準にしています。`clap` の場合は同じツール名を維持し、`tools/list` に次の制限を反映します。

- `catalog_search_sounds` はローカルに登録された `basic-sine` や [Surge XT の音色](codex/milestone-5e-surge.md)（`synth-bass`、`synth-chords`、`synth-lead`、`synth-pad`）を返します。`track_configure` の `instrument.patchId` で選択します。音源とプリセットはレンダリングごとに照合し、パスやハッシュは IR v2 やツール引数に含めません。
- 1曲で使える CLAP バイナリは1つです。Surge XT の場合はトラックごとに登録プリセットを選べます。未登録音色、試験音源との混在、追加パラメータはレンダリング時にエラーになります。外部音源では解析と書き出しで発音にばらつきが生じるため、A/B 比較では同じ登録のまま複数回測った変動幅も考慮してください。
- `audio_export` の音声形式は `wav24_48k` のみです。固定120 BPM、4/4、1〜8小節、1〜8本の楽器トラック、全曲に対応します。標準 MIDI の書き出しも利用できます。DSP、バス、オートメーションは非対応です。
- `mixer_set_channel` の固定ゲイン、パン（−1〜1）、ミュート、ソロを反映します。ソロ指定が1本でもあれば、マスターに含めるのはミュートされていないソロトラックだけです。該当トラックがなければ無音です。
- `audio_export` に `stems: true` と `format: "wav24_48k"` を指定すると、マスターを除くステムの ZIP を作り、応答の `stems` に `trackId` と `name` の一覧を返します。全トラックがミュートの場合は ZIP を作らずエラーを返します。
- `audio_analyze_mix` は上記の条件で全曲を一時 WAV に書き出し、24-bit 量子化後のマスターを第3節の形式で計測します。`startBar` と `endBar` は1始まりで両端を含み、省略時はそれぞれ先頭と末尾です。前小節からの持続音を含めて指定区間を切り出し、検出位置は区間先頭を基準に返します。一時 WAV は解析後に削除します。
- `includeStems: true` ではマスターと同じ区間のステム指標も返します。ZIP と個別解析はソロに関係なく非ミュートのトラックをプロジェクト順で扱い、トラックゲインとパンを反映したマスターゲイン適用前の音を使います。省略時・`false`・全ミュート時は `stems: []` です。`includeMasking: true` は非対応です。無音などで計測できないレベルは JSON では `null` です。
- `audio_ab_compare` はスナップショットと現在の曲を順に CLAP で計測します。既定では両方に存在する小節を対象とし、指定範囲がどちらかの曲を超える場合はエラーになります。`delta` は現在値からスナップショットの値を引いた差です。比較には現在登録されている同じ音源を使ってください。
- 未対応の操作やホストの失敗はツールエラーとして返り、同じセッションで編集や再試行ができます。`browser_preview_sync` の試聴にはブラウザの Route A が使われます。

---

## 2. MCP ツールセット（全16ツール）

### 2.1 プロジェクト・楽曲構成（Project & Arrangement）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `project_manage` | `action: "create" \| "load" \| "save" \| "snapshot" \| "restore"`, `path?`, `snapshotId?` | プロジェクトの新規作成・読込（V1/V2自動判別）・保存、ミックスA/B比較用スナップショット管理 |
| `project_get_overview` | `includeBarSummary?: boolean` | ノート全件を除外した軽量サマリ（BPM、拍子、キー、セクション一覧、コード進行、トラック一覧・パッチID・ミックス値・小節別発音密度） |
| `arrangement_set_structure` | `totalBars?`, `initialBpm?`, `tempoMap?`, `initialKey?`, `modulations?`, `sections?`, `chords?` | 曲全体の骨格・テンポ変化・転調・コードトラックを一括更新 |

### 2.2 音源カタログ・トラック設定（Sound & Tracks）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `catalog_search_sounds` | `query?`, `category?`, `kind?: "instrument" \| "drum" \| "ir"` | 利用可能な `patchId`（内蔵音源・SFZマルチサンプル・WASM音源・実録リバーブIR）と調整可能パラメータ一覧を検索 |
| `track_configure` | `trackId?`, `action: "add" \| "update" \| "remove"`, `name?`, `kind?`, `role?`, `outputBusId?`, `instrument?` | トラック作成・更新・削除、音楽的役割（`kick`, `sub_bass`, `lead` 等）と抽象 `instrument` パッチの割り当て |

### 2.3 作曲・表現・オートメーション（Composition & Expression）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `clip_read` | `trackId`, `startBar`, `endBar` | 指定小節範囲のノート・CC（サステインペダル CC64・ピッチベンド・モジュレーション等）を取得 |
| `clip_write` | `trackId`, `startBar`, `endBar`, `mode: "replace_range" \| "merge"`, `notes`, `controllers?`, `humanize?` | 指定小節範囲へノートとCCを書き込み。`tick`（960 PPQN）または `{ bar, beat, durationBeats }` 指定に対応 |
| `automation_write` | `targetId`, `param`, `points`, `clearRange?` | トラック／バス／マスターの連続オートメーション（step / linear / bezier）を設定 |
| `project_batch_edit` | `operations: Operation[]` | 複数トラックへの打ち込みやミックス変更を1トランザクション（1 Undo単位）でアトミック実行 |

### 2.4 ミキシング・マスタリング（Mixing & Mastering）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `bus_configure` | `busId?`, `kind: "group" \| "aux"`, `name`, `gainDb?`, `pan?`, `inserts?` | グループバス（Drum Bus 等）およびセンドエフェクトバス（リバーブ／ディレイ）の構成 |
| `mixer_set_channel` | `trackId`, `gainDb?`, `pan?`, `mute?`, `solo?`, `eq?`, `inserts?`, `sends?`, `sidechain?` | チャンネルストリップ一式（8バンドEQ、コンプ、歪み/空間インサート、センド、サイドチェイン）の設定 |
| `master_set_chain` | `gainDb?`, `quality?`, `multiband?`, `maximizer?` | マスターバス（オーバーサンプリング、サチュレーション、M/Sイメージャー、3バンドマルチバンド、True-Peakマキシマイザー）の設定 |

`mixer_set_channel` の `inserts` に `{ "id": "comp", "type": "vca-compressor", "enabled": true, "params": { "thresholdDb": -18, "ratio": 4 } }` を渡すと、トラックにVCAコンプを適用します。指定できるパラメータは `thresholdDb`（−60〜0 dBFS、既定 −18）、`ratio`（1〜20、既定4）、`kneeDb`（0〜24 dB、既定6）、`attackMs`（0.1〜100 ms、既定10）、`releaseMs`（10〜1000 ms、既定120）、`makeupDb`（−12〜24 dB、既定0）、`driveDb`（0〜12 dB、既定0）です。設定はIR v2に保存され、MCPの解析と書き出しで使われます。`inserts` を更新するときは保持したいインサートも配列に含めます。

`type: "transient-shaper"` は発音直後を `attackDb`、減衰部を `sustainDb` で増減します。両方とも範囲は −12〜12 dB、既定値は 0 dB です。

`bus_configure` で `kind: "aux"` を選び、`inserts` に `{ "id": "room", "type": "reverb", "enabled": true, "preset": "fdn-room" }` を設定すると、共有リバーブにFDNを使用します。調整値は `decaySec`（0.2〜8 秒、既定1.6）、`dampingHz`（1000〜12000 Hz、既定6000）、`preDelayMs`（0〜120 ms、既定20）です。既存のトラックセンドで残響を加え、バスの `gainDb` と `mute` で戻りを調整します。

`type: "dynamic-eq"` は1バンドの動的ピーキングカットです。調整値は `frequencyHz`（20〜18000 Hz、既定250）、`q`（0.2〜12、既定1.4）、`thresholdDb`（−60〜0 dBFS、既定−24）、`maxCutDb`（0〜18 dB、既定6）、`attackMs`（0.1〜100 ms、既定10）、`releaseMs`（10〜1000 ms、既定120）です。

### 2.5 レンダリング・客観音響解析（Render & Objective Ear）

| ツール名 | 主な引数 | 戻り値・役割 |
|---|---|---|
| `audio_analyze_mix` | `startBar?`, `endBar?`, `includeStems?: boolean`, `includeMasking?: boolean` | マスターとステムの音響指標を返し、指定時は帯域が重なる区間も報告 |
| `audio_ab_compare` | `baselineSnapshotId`, `startBar?`, `endBar?` | スナップショット時点の音響計測値と現在値の差分（LUFS変化、帯域別エネルギー差、ダイナミクス変化）を返却 |
| `audio_export` | `outputPath`, `format: "wav16" \| "wav24_48k" \| "wav32f" \| "flac24" \| "mp3" \| "midi"`, `stems?: boolean`, `startBar?`, `endBar?` | マスター音声・ステムZIP・標準MIDIファイルを書き出し |
| `browser_preview_sync` | `play?: boolean`, `seekBar?: number` | 開いているブラウザ DAW 画面へ編集状態をリアルタイム反映（任意接続時） |

`npm run dev` でローカルのDAWを開いている間、`browser_preview_sync` は現在のIR v2を接続中の全タブに反映します。反映前のプロジェクトはUndoで復元できます。`seekBar` は1始まりで、`play: true` は再生、`play: false` は停止です。自動再生が保留された場合はブラウザ上の再生ボタンから続けられます。

戻り値は `{ connected, clientCount }` です。`MUSE_DEV_SERVER_URL` でMCP側のループバック接続先を指定でき、既定は `http://127.0.0.1:3000` です。開発サーバーや接続中のタブがない場合は `{ connected: false, clientCount: 0 }` を返します。

---

## 3. `audio_analyze_mix` 客観音響解析レポート仕様

初期フェーズ（Milestone 1〜3）では、偽陽性によって AI のミックス判断を誤らせるヒューリスティックなマスキング警告を含めず、**物理的・標準規格的に確定した客観計測値**のみを返します。

```json
{
  "range": {
    "startBar": 1,
    "endBar": 16,
    "sampleRate": 48000,
    "durationSec": 32.0
  },
  "master": {
    "integratedLufs": -12.3,
    "shortTermMaxLufs": -10.4,
    "truePeakDbtp": -1.02,
    "samplePeakDbfs": -1.08,
    "rmsDbfs": -13.9,
    "crestFactorDb": 12.82,
    "dcOffsetDb": -96.4,
    "stereo": {
      "phaseCorrelation": 0.78,
      "lowBandSideDbfs": -34.2
    },
    "bandRmsDbfs": {
      "sub_20_60": -19.4,
      "bass_60_150": -15.8,
      "lowMid_150_400": -18.9,
      "mid_400_2k": -17.2,
      "presence_2k_6k": -19.6,
      "brilliance_6k_12k": -23.1,
      "air_12k_20k": -31.0
    },
    "findings": []
  },
  "stems": [
    {
      "trackId": "trk_drums",
      "name": "ドラム",
      "role": "rhythm_drums",
      "integratedLufs": -15.6,
      "truePeakDbtp": -2.4,
      "crestFactorDb": 16.1,
      "bandRmsDbfs": {
        "sub_20_60": -21.0,
        "bass_60_150": -18.2,
        "lowMid_150_400": -24.5,
        "mid_400_2k": -22.1,
        "presence_2k_6k": -23.0,
        "brilliance_6k_12k": -24.2,
        "air_12k_20k": -29.8
      }
    }
  ]
}
```

### 周波数マスキング候補（M4）

`includeMasking: true` で `masking: { windowMs: 100, hopMs: 50, findings: [...] }` が応答に加わります。既定値は `false` です。各候補には `tracks`（2トラックのID、名前、役割）、`lowHz`、`highHz`、`startSec`、`endSec`、`score`（0〜1）が含まれます。秒数は要求範囲の開始小節からの経過時間です。

インサート後・共有FX前の発音中のトラックを比較します。各ERB帯域で両トラックが −48 dBFS以上かつ各フレームの最大帯域から20 dB以内にあり、帯域パワーの重複度が0.5以上で3窓続いた区間を候補とします。曲の範囲内でスコアの高い順に最大10件を返します。ミックス設定の判断に使う診断で、EQや音量の変更は手動または別のMCP編集操作で行います。
