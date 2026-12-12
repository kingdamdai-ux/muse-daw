# Route B の最初の検証案 — Windows で CLAP 音源を WAV に書き出す

Windows x64 上で IR v2 の1トラックをローカルの CLAP 音源1個に送り、既存の `audio_export` から 48 kHz・24-bit ステレオ WAV を得る。今回の設計で確かめたいのは、960 PPQN の発音位置を保てるか、同一構成で同じ音を再現できるか、音源の異常終了後も MCP セッションを使えるかの3点。

## 候補と選定

| 方式 | 導入手順 | 再現性を左右するもの | 配布時の扱い |
| --- | --- | --- | --- |
| [CLAP](https://github.com/free-audio/clap) | 公式 C ヘッダーを固定し、小さなホストと試験音源をビルドする | 音源のハッシュ、イベント時刻、処理ブロック長をこちらで固定できる | [MIT ライセンス](https://github.com/free-audio/clap/blob/main/LICENSE)。著作権表示と許諾文を保持する。外部音源の利用条件は個別に確認する |
| [VST3](https://github.com/steinbergmedia/vst3sdk) | SDK とサブモジュールを取得し、ホスト側でコンポーネント、バス、イベントを管理する | 同じ条件を固定できる。最初の試験にも SDK のビルドと初期化手順が加わる | [MIT ライセンス](https://github.com/steinbergmedia/vst3sdk/blob/master/LICENSE.txt)。許諾文を保持し、音源と商標の扱いは別途確認する |
| DAW ブリッジ（[REAPER / ReaScript](https://www.reaper.fm/sdk/reascript/reascript.php)） | 利用者が DAW と音源を導入し、スクリプトでプロジェクトを生成して書き出す | DAW のバージョン、ユーザー設定、テンプレート、書き出し設定の固定も必要 | スクリプトのみを配布し、本体は[利用者のライセンス](https://www.reaper.fm/purchase.php)で運用する |

**初回は CLAP を採用する。** DAW のインストールを前提にせず、試験音源まで同じヘッダーからビルドできる。VST3 と DAW 連携は、実際に使いたい音源が決まった時点で再評価する。任意の市販プラグインとの互換性は今回の合格条件に含めない。

## 接続先と設定

- [サーバー起動部](../../mcp/server.mjs)で `MUSE_AUDIO_BACKEND` が未指定または `web` なら従来の `WebHeadlessBackend` を使う。Windows x64 で明示的に `clap` を指定した場合だけ `ClapBackend` を生成する。未知の値や非対応環境には起動エラーを返す。ブラウザ、静的配信、既存の npm テストにネイティブビルドを要求しない。
- [AudioBackendAdapter](../../mcp/backends/backend-interface.mjs) を継承し、`super(new ClapPatchResolver(...))` で解決先を差し替える。`search` は既存のカタログから `basic-sine` の公開情報だけを返す。`resolve` は内部でのみローカル設定を参照する。IR v2、MCP の引数、ブラウザの保存データにパスやプラグイン状態を追加しない。
- `%LOCALAPPDATA%\muse-daw\native-patch-map.json` に次の形で許可する音源を登録する。ハッシュはビルド済みファイルから計算した64桁の16進数に置き換える。設定とバイナリは Git 管理外に置く。

```json
{
  "basic-sine": {
    "path": "C:\\MuseTest\\reference-sine.clap",
    "pluginId": "org.muse-daw.test.sine",
    "sha256": "<SHA-256>"
  }
}
```

## 書き出しの流れ

1. `ClapBackend.renderExport({ project, outputPath, format, stems, startBar, endBar })` で `validateProjectV2` を実行する。対象は `wav24_48k`、全曲（小節範囲は省略または先頭から末尾まで）、4/4、固定120 BPM、1〜8小節、`instrument` 1本、`basic-sine`、ノートのみとする。パンは中央、トラックとマスターは固定ゲインのみ。
   空配列や既定値は許容し、ステム、テンポ変化、スウィング、確率発音、バス、DSP、オートメーション、未対応の音源設定などは音を作る前に理由付きで拒否する。`analyzeMix` も未対応を明示し、別の音源による解析結果を混ぜない。
2. クリップ内のノートを絶対 tick に直す。開始は `clip.startTick + note.tick`、終了は開始に `note.duration` を加える。開始と終了をそれぞれ `tick * 48000 * 60 / (120 * 960)` でフレームに変換する。1 tick は正確に25フレーム。
   各ノートに一意の整数 ID を振り、同じフレームではオフをオンより先に並べる。曲末を越えるノートは拒否する。
3. 設定の絶対パス、ファイルの SHA-256、プラグイン ID を照合する。自動スキャンは行わない。Node から固定パスの `muse-clap-host.exe` をシェルを介さず1回だけ起動し、標準入力にバージョン付き JSON で音源指定、イベント列、フレーム数、ゲイン、出力用一時パスを渡す。ホストの標準出力は結果 JSON 1件、診断は標準エラーに限る。
   子プロセスはクラッシュを分離するためのもので、実行権限はユーザーと同じ。信頼できる試験用バイナリだけを登録する。
4. ホストは [CLAP 1.2.11](https://github.com/free-audio/clap/tree/e0657772aac32bb40ab383d9bc2e342ee77aab6a/include/clap) の `clap_entry`、ファクトリ、指定 ID の順で音源を初期化する。ノート入力1ポート、音声入力なし、ステレオ float32 出力1ポート、レイテンシーなしに限定する。[render 拡張](https://github.com/free-audio/clap/blob/main/include/clap/ext/render.h)がある場合はオフラインモードを要求する。
   `activate` 後、音声処理スレッドで `start_processing`、`process`、`stop_processing` を呼ぶ。処理済みフレーム数を `steady_time` に設定して最大512フレームずつ処理する。[ノートイベント](https://github.com/free-audio/clap/blob/main/include/clap/events.h)の時刻はブロック先頭からの差分とし、速度は `velocity / 127` を用いる。
   ブロック終端のイベントは次ブロックの先頭に送る。曲末のオフは必要に応じて出力対象外の最終処理ブロックで送る。メインスレッドで `deactivate`、`destroy`、エントリの解放を行う。
5. ホストが各サンプルに `10 ** ((trackGainDb + masterGainDb) / 20)` を乗算し、非有限値を拒否する。各サンプルを 2²³ 倍し、最近接整数に丸めてから符号付き24-bit PCM の範囲に制限する。左右交互、リトルエンディアン、ディザなし、曲尺ちょうどの RIFF/WAVE とする。
   Node は出力先と同じディレクトリに作った一時ファイルのヘッダー、実サイズ、フレーム数を確認し、成功時だけリネームする。[既存の応答](../../tests/headless-export.js)と同じ `{ outputPath, format, bytes, sampleRate }` を返す。
6. 読み込み失敗、異常終了、不正 PCM、30秒のタイムアウトでは MCP のツールエラーにする。子の終了を待ち、一時ファイルを片付け、既存の出力とセッションを維持する。`dispose()` でも実行中の子を終了する。

## 実装の順序と検証

| 次の PR | 対象 | 合格条件 |
| --- | --- | --- |
| M5B-1 | `mcp/backends/` の解決・イベント変換と模擬ホスト | Node 単体で範囲外入力を拒否する。イベントの順序、ブロック境界、元の IR が変化しないこと、失敗時のファイル保護を検証する。サーバーの既定動作は維持する |
| M5B-2 | `tools/native/` の C++ ホストと自作の試験用正弦波 CLAP | Windows x64、Visual Studio 2022 の C++ ツール、CMake、固定した CLAP ヘッダーで両方をビルドできる。ビルド手順と依存一覧を同梱し、単体で下記の音声試験を通す |
| M5B-3 | サーバー起動時の選択、MCP 経由の書き出し、導入手順 | Windows 用の明示実行テストで 下記の MCP 呼び出し例 を通す。ホストを異常終了させても同じセッションで再試行できる。通常起動で Route A の音声回帰が通る |

### MCP 呼び出し例

各行をツール名と引数の組として順番に実行する。`$trackId` は `track_configure` の戻り値の `trackId` に置換する。出力先には書き込み可能な試験専用ディレクトリを使う。既定のマスターゲインは 0 dB ではないため、試験では明示的に設定する。

```json
[
  ["project_manage", {"action":"create","title":"CLAP check"}],
  ["arrangement_set_structure", {"totalBars":1,"initialBpm":120}],
  ["track_configure", {"action":"add","name":"Reference","kind":"instrument","instrument":{"patchId":"basic-sine"}}],
  ["mixer_set_channel", {"trackId":"$trackId","gainDb":0,"pan":0}],
  ["master_set_chain", {"gainDb":0}],
  ["clip_write", {"trackId":"$trackId","startBar":1,"endBar":1,"notes":[{"tick":101,"duration":960,"pitch":69,"velocity":127}]}],
  ["audio_export", {"outputPath":"C:\\MuseTest\\reference.wav","format":"wav24_48k"}]
]
```

### 固定する試験データ

- 1小節、120 BPM、4/4、マスターとトラックは 0 dB。ノートは A4（MIDI 69）、速度127、開始 tick 101、長さ960。試験音源は左右同じ振幅0.25の440 Hzを、位相 π/2、アタックとリリースなしで鳴らす。乱数や外部プリセットは使わない。
- 期待値は96,000フレーム、PCM データ576,000バイト。発音区間はフレーム番号で `[2525, 26525)`。先頭ブロックから数えて5個目のブロック内オフセット477で発音する。区間外は無音、区間内の各チャンネルの RMS は `0.25 / √2` に対して誤差 0.00001 以内。同一マシン・同一ビルドで2回出力し PCM の SHA-256 が一致することを確認する。
- 別ケースで tick 512（フレーム12,800、ブロック先頭）に同音のオフとオンを重ねる。オフが先に届き、次の音が残ることを確認する。設定欠落、ハッシュ不一致、非対応の2トラック、壊れた WAV、ハングを個別に試す。
- 各 PR で `npm run test:unit`、`CI_REQUIRE_BROWSER=1` を設定した `npm test`、`node --check src/main.js` を通す。Windows 実機の検証は通常テストと分け、明示実行時に必要なバイナリがなければ失敗とする。
