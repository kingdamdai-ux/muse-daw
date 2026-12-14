# muse-daw アーキテクチャ設計書（AI-Native / Route A → Route B）

## 1. 目的と設計原則

`muse-daw` は「AIエージェントが自律的に操作して商用DAW水準の楽曲・ミックスを生み出せる音楽制作基盤」を目指します。

最初に **Route A（ブラウザ完結：Web Audio API + AudioWorklet + WASM + SFZ/マルチサンプル）** を極限まで強化し、その後に **Route B（ローカルのネイティブ CLAP / VST3 レンダリングエンジンまたは商用 DAW ブリッジ）** をバックエンドとして追加できるよう、以下の4原則を守ります。

1. **エンジン非依存のプロジェクト表現（`MuseProject IR v2`）**
   - 時間分解能は **`960 PPQN`**（現行 V1 `12 ticks/beat` のちょうど 80 倍）。丸め誤差なしで V1 から移行でき、3連・5連・6連・128分音符・繊細なマイクロタイミングを整数 tick で表現します。
   - 小節数上限（旧 256 ステップ＝16 小節）を撤廃し、フル尺楽曲を扱います。
   - **ネイティブ固有フィールド（プラグインバイナリチャンクやローカルパス等）を最初からスキーマに持ち込みません**。プロジェクトは抽象パッチ識別子（`patchId`）と正規化パラメータのみを保持し、具体的な音源実装への紐付けは各バックエンド側の `PatchResolver` が担います。
2. **フロントエンドのゼロビルド公開維持（Native ES Modules）**
   - ブラウザアプリ本体（`index.html` + `styles/` + `src/`）はバンドラ不要の標準 ES Modules で構成し、GitHub Pages へそのまま配置して公開できます。
3. **実ブラウザ音響エンジンによるヘッドレス一貫性**
   - ローカルのテストおよび Route A の MCP レンダリングには Node.js 用の疑似 Web Audio 実装を使わず、ヘッドレス Chromium（Playwright）上の本物の `OfflineAudioContext` + `AudioWorklet` + `WASM` を駆動します。これによりブラウザ試聴と AI レンダリングの出音が完全に一致します。
4. **AI の「耳（客観音響フィードバック）」による閉ループ制作**
   - AI が打ち込みだけで終わらず、「レンダリング → 客観音響計測（BS.1770 LUFS / True Peak / Crest Factor / 帯域別 RMS / ステレオ位相相関）→ ミックス修正」を自律反復できる構造を提供します。
   - ※ 偽陽性を招きやすい「周波数マスキング自動警告」は初期フェーズでは行わず、マルチサンプル音源と DSP が揃う Phase 4 で時間窓・聴覚心理モデル込みで導入します。

---

## 2. 4層ディレクトリ・レイヤー構成

```text
muse-daw/
├── index.html                      # ブラウザUIエントリ（HTML骨格 + CSS + type="module"）
├── styles/
│   └── main.css                    # UIスタイルシート
├── docs/
│   ├── architecture.md             # 本ドキュメント
│   ├── project-ir-v2.schema.json   # MuseProject IR v2 JSON Schema
│   └── mcp-protocol.md             # MCP サーバー・音響解析レポート仕様
├── src/
│   ├── main.js                     # ブラウザアプリ起動・統合エントリ
│   ├── core/                       # 【Layer 1: 純粋コア】DOM / WebAudio 非依存
│   │   ├── constants.js            # 960 PPQN / V1互換定数 / 音楽定数
│   │   ├── timeline.js             # テンポマップ時間積分・Tick⇔秒変換
│   │   ├── schema-v2.js            # IR v2 バリデーション・正規化 (M2)
│   │   ├── migrate-v1.js           # V1(12 TPB) ⇔ V2(960 PPQN) 双方向変換 (M2)
│   │   ├── harmony.js              # スケール・転調・コード進行解決
│   │   └── commands.js             # トランザクション編集・Undo/Redo (M2)
│   ├── audio/                      # 【Layer 2A: Route A WebAudio バックエンド】DOM 非依存
│   │   ├── analysis/
│   │   │   ├── loudness.js         # ITU-R BS.1770-4 LUFS & 4x FIR True Peak
│   │   │   └── diagnostics.js      # ピーク/無音/DC検査・Crest Factor・位相相関・帯域RMS
│   │   ├── dsp/
│   │   │   └── mastering-dsp.js    # Multiband, TruePeak Maximizer Worklet, Imager, Saturation, EQ
│   │   └── instruments/
│   │       └── periodic-waves.js   # 帯域制限 PeriodicWave キャッシュ（将来 sfz-sampler 等を追加）
│   └── ui/                         # 【Layer 3: ブラウザUI】段階的に src/main.js から分割
├── mcp/                            # 【Layer 4: AI 操作 MCP サーバー】(M2 で実装)
│   ├── server.mjs
│   └── backends/                   # AudioBackendAdapter + PatchResolver (web-headless / future native)
├── assets/                         # 外部音源パック(SFZ)・実録リバーブIR配置先 (M3 で拡充)
├── vendor/                         # ローカルエンコーダ (lamejs, libflac, mediabunny)
├── tools/
│   └── dev-server.mjs              # ゼロ依存ローカル開発HTTPサーバー
└── tests/
    ├── headless-runner.html        # UI非依存の音響エンジン単体検証ホスト
    ├── core-and-analysis.test.mjs  # Node 単体テスト
    └── headless-render.test.mjs    # Playwright ヘッドレス音響パリティテスト
```

### 依存方向のルール

- `src/core/*` は `src/audio/*`・`src/ui/*`・`window`・`document`・`AudioContext` のいずれにも依存してはならない（Node.js 単体でそのまま `import` 可能であること）。
- `src/audio/*` は `src/core/*` と Web Audio API（`BaseAudioContext` / `AudioWorkletNode`）のみに依存し、`document` や UI 要素（`$()` 等）に依存してはならない。
- `src/ui/*`（および移行過渡期の `src/main.js`）のみが DOM を操作する。
- `mcp/*` は `src/core/*` を直接共有し、音声レンダリング・解析時のみ `AudioBackendAdapter` 経由でバックエンド（Route A: Headless Chromium / Route B: Native Renderer）を呼び出す。

---

## 3. PatchResolver による Route A / Route B 音源抽象化

プロジェクトデータ（IR v2）内のトラック音源は以下のように抽象記述されます。

```json
{
  "patchId": "acoustic-grand-piano",
  "assetId": "optional_custom_sfz_asset",
  "articulation": "sustain",
  "params": {
    "brightness": 0.55,
    "attackMs": 8,
    "releaseMs": 320
  }
}
```

各バックエンドの `PatchResolver` がこの `patchId` と `params` を解釈します。

| バックエンド | `PatchResolver` の解決先 |
|---|---|
| **Route A (M1〜M2)** | 内蔵倍音シンセ / ドラム合成 / 既存サンプラーキーマップ |
| **Route A (M3〜M4)** | `assets/instruments/` 内の SFZ マルチサンプル（ベロシティレイヤー＋ラウンドロビン）または AudioWorklet + WASM シンセ |
| **Route B (M5)** | ローカル設定ファイル（`native-patch-map.json`）に基づき CLAP 音源とプリセットへ解決 |
| **Hybrid (M6)** | 登録済みの楽器は CLAP、それ以外は Route A。重複するIDは登録音源を優先 |

### Hybrid の音声経路

`MUSE_AUDIO_BACKEND=hybrid` では、[HybridBackend](../mcp/backends/hybrid.mjs) が非ミュートの登録楽器を最大32本まで扱い、バイナリごとにキャッシュにないトラックをまとめて48 kHzでレンダリングします。ゲイン0 dB、パン中央、マスター加算なしのドライステムだけを使います。該当トラックがなければホストを起動しません。ネイティブ側で音源パスとハッシュを使用するのはホストとの通信時だけです。

ヘッドレス Chromium は一時WAVをループバック限定のURLから取得し、元のトラック入力に接続します。ノートはサイドチェインのトリガー用に保持します。録音済みのMIDI制御は再適用せず、フェーダー・パン・EQ・インサート・センド等は Route A で処理します。ミックス、個別ステム、マスキング用レンダリングは同一のバッファを使います。処理後は失敗時もURLと参照用ファイルを破棄します。

通信v5では初期化直後にマクロのIDを確定し、プリセット読込後にIDで範囲とcookieを再取得します。IR v2には正規化値だけを保持します。セッション内の[ドライステムキャッシュ](../mcp/backends/stem-cache.mjs)は、ホスト、音源とプリセット、時間軸、イベント列からキーを作ります。ミキサー設定は含めません。既定512 MiBのLRUで管理し、終了時に削除します。

グループバスは子チャンネルの合算後、音量・パンの前にインサートを順番に通します。個別ステムとマスキング解析はこの経路を通りません。Web、CLAP、Hybridは共通の解析処理でマスターPCMからLRAと任意のセクション指標を計算します。

[デモと実機テスト](../README.md#hybrid-で実録楽器と-surge-xt-をミックスする) は `npm run demo:hybrid`、`npm run demo:skyline`、`npm run test:hybrid` で実行できます。

---

## 4. 段階的ロードマップ（Milestone 1〜8）

- **Milestone 1**: ヘッドレス音響回帰テスト基盤構築 ＋ CSS / `src/core` / `src/audio`（解析・マスタリングDSP・波形生成）の第一段階 ES Modules 分離
- **Milestone 2**: `MuseProject IR v2`（960 PPQN）マイグレータ実装 ＋ `src/audio` グラフ完全分離 ＋ `muse-daw-mcp` サーバー MVP（作曲・ミックス・レンダリング・客観音響解析ループ）
- **Milestone 3**: SFZ マルチサンプル音源エンジン（ベロシティレイヤー・ラウンドロビン・リリース・チョークグループ）・実録ドラム＆実録 IR パック・WASM シンセ統合
- **Milestone 4**: AudioWorklet / WASM による商用クラス DSP（アナログモデリング系コンプ、トランジェントシェイパー、FDN アルゴリズムリバーブ、ダイナミック EQ、時間窓ベースの精密マスキング解析）
- **Milestone 5**: Route B ネイティブレンダリングバックエンド（CLAP / VST3 ホストまたは DAW ブリッジ）の接続
  - [M5B の設計案](codex/milestone-5b-design.md) では、Windows で CLAP 音源1個を使い、IR v2 から 24-bit WAV を書き出す手順と合格条件を定める。
- **[Milestone 6](codex/milestone-6-hybrid.md)** で CLAP 通信v4、16音色と代替音源、ハイブリッドミックス、実音プレビュー、実曲デモを追加。
- **[Milestone 7](codex/milestone-7-commercial.md)** でマクロ、複数CLAP、ステム再利用、グループDSP、10ピースキットとRymer実測IR、セクション解析を「Glass Skyline」に統合。
- **[Milestone 8](codex/milestone-8-studio.md)** で Web Audio 高速化、CLAP 検査・汎用登録とマクロラベル公開、`detuneCents`、実録アコギ＆ブラス SFZ、`audio_clip_write`、マスター8バンドEQ、小節/拍診断を「Velvet Meridian」に統合。

## Milestone 8 の経路

- `npm run clap:register` は別プロセスのホストで音源を検査します。初期化時のIDとプリセット読込後の名前を対応付け、ローカルマップから割当済みマクロのラベルと初期値を公開します。`detuneCents` はCLAP v5のノート表現、SFZの再生速度、FMとシンセの周波数に反映します。
- 外部ステムと録音は内容に対応するURLで配信し、デコード済みPCMを256 MiBのLRUで共有します。直近のマスターは入力、区間、サンプルレートが同じときに再利用します。無送信のオフライン経路では空間処理を省き、ステムの長さは全体で決めます。
- `audio_clip_write` の実パスはMCPセッションで保持します。IR v2には相対パスまたは論理URIを保存します。Web Audio側で区間とフェードを計算し、通常のトラック入力からDSPとバスへ送ります。
- マスターEQは音質処理の後、コンプレッサーとリミッターの前に置きます。解析ではテンポの積分を逆算し、`findings` に小節・拍を付けます。[M8の仕様](codex/milestone-8-studio.md)に沿った `npm run demo:meridian` はアコギとブラスを含む6種類の実録SFZを使います。
