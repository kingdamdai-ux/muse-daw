# M5E — Windows x64 での Surge XT 1.3.4 実機検証

[公式リリース](https://github.com/surge-synthesizer/releases-xt/releases/tag/1.3.4) の
`surge-xt-win64-1.3.4-portable-install.zip` を専用の作業フォルダに展開する。
検証した ZIP の SHA-256 は `a5f2376702ad218c0382640ed0c7b9ebb222ba2410a210879899c0f726859d8e`。
バイナリとパッチは再配布しない。[ネイティブホスト](../../tools/native/README.md) を Release でビルド後、PowerShell で以下を実行する。

```powershell
$env:MUSE_SURGE_ROOT = Join-Path $env:TEMP 'muse-m5e-134'
# 展開先の直下に Surge Synth Team フォルダを置く
[System.IO.Directory]::CreateDirectory((Join-Path $env:MUSE_SURGE_ROOT 'Surge Synth Team/SurgeXTUserData'))
npm run test:surge
```

音源の隣に `SurgeXTData` と `SurgeXTUserData` を置く。ホストはプリセットの絶対パスを UTF-8 で255バイト以内に制限しているため、展開先は短いパスにする。テストは [固定したハッシュ](../../tools/native/surge.mjs) を検証する。
音源、プリセット、専用環境のいずれかが欠けた場合は失敗する。通常のテストでは外部音源を使用しない。

## 実測結果

- 音源IDは `org.surge-synth-team.surge-xt`。ステレオ入力1組、出力3組、CLAPノート入力1ポート。入力は無音、追加出力は独立バッファに送り、先頭のステレオ出力を採用した。
- `preset-load`、`state`、`render` の拡張を検出。初期化後・有効化前のファイル指定で発音し、オフラインモードで報告遅延は0フレーム。メインスレッドのコールバック要求あり。再起動要求なし。状態の保存・復元は今回使用しない。
- `--probe-surge` で MIDI 60、ベロシティ0.8を1秒発音し、後半1秒を含む2秒の48 kHz・24-bit WAVを測定した。トラックゲインは −6 dB。下表は3回の Integrated LUFS の例。

| patchId | ファクトリー音色 | 1回目 | 2回目 | 3回目 |
| --- | --- | ---: | ---: | ---: |
| synth-bass | Basses/Bass 1 | −19.991 | −19.991 | −19.991 |
| synth-chords | Chords/Maj-Min Saw | −20.453 | −20.464 | −20.454 |
| synth-lead | Leads/Butter | −19.124 | −19.124 | −19.125 |
| synth-pad | Pads/Bell Pad | −32.174 | −32.174 | −32.174 |
| synth-sub-bass | Basses/Deep End | -19.355 | -19.355 | -19.355 |
| synth-pluck-bass | Basses/Attacky | -21.909 | -21.909 | -21.909 |
| synth-poly | Polysynths/FM Poly | -29.090 | -29.090 | -29.090 |
| synth-stab | Polysynths/Fast Poly | -25.051 | -25.087 | -24.910 |
| synth-bright-lead | Leads/Crisp PWM | -26.595 | -26.623 | -26.632 |
| synth-mono-lead | Leads/Bitten | -23.997 | -23.944 | -24.077 |
| synth-warm-pad | Pads/FM Pad | -40.385 | -40.392 | -40.380 |
| synth-choir | Pads/Distorted Choir 1 | -41.667 | -41.664 | -41.662 |
| synth-pluck | Plucks/Bell 1 | -35.647 | -35.662 | -35.656 |
| synth-arp | Sequences/Acid Seq 1 | -27.368 | -27.420 | -27.355 |
| synth-epiano | Keys/DX EP | -31.666 | -31.666 | -31.666 |
| synth-brass | Brass/Synth Brass 1 | -38.268 | -38.268 | -38.268 |

下12行は M6-2 で追加した音色。既存の4音色の設定はそのまま使える。
16音色に切り替える場合は、既存の登録ファイルを別名で保管したうえで再登録する。
追加登録する ID は英小文字か数字で始まり、英小文字、数字、ハイフン、アンダースコアで64文字まで。

当初候補の Pads/Bright は追加の9回で変動幅が約0.85 LUとなったため、約0.00023 LUだった Bell Pad に変更した。
外部音源の評価では音量変動と帯域差を確認する。既存の試験用正弦波は引き続きPCMの完全一致で検証する。

## ホスト通信v3

v2と同じマスターとトラック構成に、各トラックの `preset`（絶対パス `path` と `sha256`）を追加する。
全トラックで同じ Surge XT バイナリを使用する。ホストは読み取り専用でファイルを保持してハッシュと
FXPヘッダーを検証し、新しいインスタンスごとにプリセットを読み込む。120 BPM、4/4拍子で各ブロックの
先頭位置を通知する。音声出力は曲尺までで、末尾の余韻は編曲内に収める。従来の試験音源はv1・v2を使用する。

## 専用の音源登録と環境変数

上記の `MUSE_SURGE_ROOT` を設定した PowerShell からリポジトリ直下で実行する。

```powershell
node tools/native/register-surge.mjs          # 初回のみ。既存ファイルがあれば停止
node tools/native/register-surge.mjs --check  # 登録内容とファイルのハッシュを照合
Join-Path $env:MUSE_SURGE_ROOT 'local'        # MCP プロセス用の LOCALAPPDATA
```

登録先は展開フォルダ内の `local/muse-daw/native-patch-map.json`。形式は `version: 2` と
`patches` 配列で、各要素に `patchId`、`name`、`category`、`pluginId`、`path`、`sha256`、
`preset`（`path` と `sha256`）を持つ。登録ファイルはローカルでのみ管理する。
ハッシュは信頼できる配布元からのファイルを照合するために使う。CLAP はユーザー権限で実行される。

[MCP サーバー設定](../../tools/native/README.md)の `env` を次のように指定する。
`LOCALAPPDATA` には上記のコマンドで得た絶対パスを使用し、MCP の子プロセスだけに適用する。
通常のユーザー設定や既存の試験音源の登録は変更しない。

```json
{
  "MUSE_AUDIO_BACKEND": "clap",
  "LOCALAPPDATA": "C:/path/to/muse-m5e-134/local"
}
```

`catalog_search_sounds` で音色を検索し、例として
`track_configure` に `{"action":"add","name":"Bass","instrument":{"patchId":"synth-bass"}}`
を渡す。1曲に使える音源バイナリは1つで、同じプリセットを複数トラックで使える。
プロジェクトには音色IDのみ保存される。別の環境で使う場合はその環境でも音源登録を行う。

## 実曲デモ Neon Horizon

```powershell
npm run demo:surge
# 別テイクは新しい出力先で作成
npm run demo:surge -- .tmp/Neon-Horizon-02
```

デモは専用の登録先を直接指定し、MCP サーバーと同じツール処理を呼ぶ。
`npm run test:surge` では標準入出力を通して同じデモを実行し、WAV と ZIP 内の全ステムを再計測する。

- 960 PPQN、120 BPM、4/4拍子、8小節（16秒）。Am7、F、C、G を2回繰り返す。最終小節ではパッドを1拍目、リードを2拍目、残りを3拍目までに切る。最後の0.5秒は余韻のため `quiet` と判定されることがある。
- 各トラックとマスターのゲインを −10 dB にしてスナップショットを保存する。パンはベース、コード、リード、パッドの順に 0、−0.30、+0.15、+0.35。
- デモ側で `audio_analyze_mix` の測定結果からゲインを決める。各ステムの目標は順に −19、−23、−18、−26 LUFS。調整後に再計測してマスターを −16 LUFS に近づける。どちらも推定 True Peak が −3 dBTP を超えないようにゲインを制限する。通常の解析ツールはプロジェクトを変更しない。
- 既定の出力先は `.tmp/Neon-Horizon/`。既存フォルダへの出力は停止する。プロジェクト（`.muse.json`）、マスター（`.wav`）、4ステム（`-stems.zip`）、調整後の解析（`-analysis.json`）、調整前後の比較（`-comparison.json`）を生成する。
- 解析・比較・書き出しはそれぞれ独立した発音になる。実機テストは各 WAV の Integrated LUFS と解析結果との差が 0.5 LU 未満、True Peak が −1 dBTP 以下であることを確認する。
