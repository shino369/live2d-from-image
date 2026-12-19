# Live2D From Image

[English](README.md) · **日本語** · [繁體中文](README.zh-TW.md)

キャラクターのイラストから、リギング済みの Live2D アバターを作成する Agent Skill です。1 枚のイラスト、パーツ分け済みの PNG、レイヤー付きの PSD のいずれからでも始められます。[PSD2Live](https://github.com/tsunehimatoi/psd2live) を使って、**Cubism 5 モデル**（`.moc3`）、**VTube Studio 用フォルダー**、**WebGL プレビュー**を書き出せます。

**[デモを試す](https://shino369.github.io/live2d-from-image/)** · [スキルをインストールする](#install-the-skill) · [モデルを作成する](#take-one-path-through-the-pipeline) · [動画をダウンロードする（MP4）](assets/showcase/live2d-from-image.mp4?raw=true)

## イラストからリギング済みのモデルへ

30 秒のデモで、エーちゃんのイラストをレイヤーに分け、位置を合わせ、隠れた部分を補ってリギングするまでの流れを紹介します。衣装替えや手を上げるポーズには、追加のイラストを使っています。

https://github.com/user-attachments/assets/6ab5c630-941a-4c68-ab14-23e2f418ec45

日本語のナレーションは、[kyoten-voice](https://github.com/shino369/kyoten-skills/tree/main/hooks/kyoten-voice) プラグインで Drama-3-Japanese とデフォルトの音声 `echan` を使って生成しました。

<a id="install-the-skill"></a>

## スキルをインストールする

スキルを使いたいプロジェクトで次のコマンドを実行し、インストーラーで使用するエージェントを選択します。

```sh
pnpm dlx skills add shino369/live2d-from-image --skill live2d-from-image
```

[SKILL.md](SKILL.md) を含むチェックアウト直後のディレクトリを、エージェントのスキルディレクトリに `live2d-from-image/` という名前でコピーする方法もあります。このリポジトリに含まれるスキルは 1 つです。スクリプトはクローンしたリポジトリから直接実行することもできます。

**最初のプロンプト例**

> live2d-from-image を使って、この背景透過の正面イラストをモデル化してください。原画のまっすぐなまぶたと左右非対称の髪留めはそのまま残してください。作業はローカルで行ってください。まず、レイヤーを合成した画像と、パーツの重なり、描き足しが必要な箇所を見せてください。次に、PSD2Live でリギングし、顔の向きを変えた 9 ポーズと、話しながらまばたきする動きを確認してください。書き出したデータごとに、何をテストしたか報告してください。

## モデルを動かしてリギングを確認する

![3 種類の衣装で、顔を動かしたり、頬を染めたり、ウインクしたりするエーちゃん](assets/showcase/echan.webp)

### WebGL プレビューでパラメーターの変化を見る

[エーちゃん v2.1 のデモを開き](https://shino369.github.io/live2d-from-image/)、**Full body**、**Lean** の順に選択して、**Parameters** を開きます。頭が傾くと `ParamAngleZ` の値が変化します。肩が少し遅れて傾く様子は `ParamBodyAngleZ` で確認できます。

スライダーをドラッグすると、値が固定されます。ダブルクリックすると固定を解除できます。すべてのスライダーの固定を解除するには **Release all** を選択します。

[![WebGL プレビューでエーちゃんが左右に体を傾けると、頭と体の角度を示すスライダーが動きます。クリックするとデモを操作できます。](assets/showcase/web-preview.webp)](https://shino369.github.io/live2d-from-image/)

自分の動きに合わせてモデルを動かすには、**Controls** を開き、**Start camera** を選択して正面を向きます。**Center** を選択すると基準位置を再調整できます。デモでは必要なときにフェイストラッキング用のプログラムを読み込み、映像はお使いの端末上で処理します。

デモでは衣装を 1 種類に絞ったエーちゃんの軽量モデルを使っています。**Lean** はデモ専用のアニメーションです。書き出した WebGL ビューアーでも[自分の動きをトラッキング](references/web-qa-and-video.md#camera-tracking)できます。Studio ではデフォルトでカメラの操作ボタンが表示されます。独自の設定ファイルを使う場合は、`web_ui` に `"camera": true` と `"sliders": true` を指定します。

**Parameters** を開くと、ウインクしたり、笑ったり、うなずいたりしたときに[パラメーターの値](references/web-qa-and-video.md#parameter-sliders)がリアルタイムで変化する様子を確認できます。ビューアーはモデルが対応しているパラメーターを動かします。お辞儀に合わせて膝が曲がるのは、モデルに膝を曲げるパラメーターがリギングされている場合だけです。

### レイヤーの位置合わせ

![エーちゃんの原画と 6 枚のレイヤーに分けた作例](assets/examples/layers.webp)

この例では、レイヤーを重ね直すと、**原画のシルエットと 99.83% 一致します**。それでも、同じ巻き毛が 2 枚のレイヤーに残っています。シルエットの比較だけでは見落とすこの重複も、前髪を動かすとわかります。

すでにパーツ分けが済んでいる場合は、[NB3 の位置合わせ機能](references/nb3-parts.md)で PSD や PNG フォルダーの中身を確認し、レイヤーの位置を合わせ、原画で見えている部分のピクセルを復元できます。

<a id="take-one-path-through-the-pipeline"></a>

## 素材に合わせてモデルの作成手順を選ぶ

[studio CLI](references/studio.md) を使うと、1 枚の PNG からモデルの書き出しまでを一括で実行できます。Nano Banana で分割・補修したレイヤーの位置合わせや、完成したモデルの顔の動きと承認済みの見本との比較もできます。以下のコマンドはスキルのディレクトリで実行し、出力先には毎回新しいパスを指定してください。

```sh
pnpm studio build front.png work/first --through /path/to/see-through --python /path/to/its/python --app /path/to/PSD2Live --version 3.10.0 --allow-deformer-renames
```

この手順には、ローカルで動作する See-through 環境が必要です。結果を使う前に、復元されたレイアウト、顔の各ポーズ、警告、物理演算の挙動を確認してください。リギングの調整には保存済みの PSD を再利用できます。アカウントなしで、レイヤー ID がわかっている小さなサンプルを試すには、`pnpm fixture work/source` に続けて `pnpm studio build work/source/parts.json work/probe --plan examples/studio.json --app /path/to/PSD2Live --allow-deformer-renames` を実行します。

| 手元の素材                          | 最初に行うこと                                                                                                                                                                                      |
| ----------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 枚のイラスト                      | [レイヤーに分けます](references/nano-banana-workflow.md)。ローカルの [See-through](https://github.com/shitagaki-lab/see-through) を使うか、Nano Banana にイラストを送信する前に許可を得てください。 |
| 位置合わせ済みの透過 PNG            | [パーツマップを読み込み](references/standalone.md#prepare-one-look)、合成画像と重なりを示すマスクを確認します。                                                                                     |
| レイヤー付きの PSD またはレイアウト | [リギングを行い](references/psd2live-mcp.md)、[短い ID を使った物理演算の設定例](examples/post_rig.json)をモデルに合わせて調整します。                                                              |
| 書き出し済みのモデル                | [顔の向きを変えたときの動きを測定し](references/standalone.md#measure-a-turn)、[結果を診断します](references/motion-diagnostics.md)。                                                               |

すでにレイヤー付きの PSD が手元にあり、PSD2Live や Cubism を入れずにブラウザーだけで手早く動きを試したい場合は、オープンソースの [LivLiv Player](https://github.com/livliv-dev/player)（Apache-2.0）の[ブラウザーインポーター](https://livliv-dev.github.io/player/example/import.html)にドロップして確認することもできます。

### アカウントやイラストを用意せずにツールを試す

Node.js 24 以上、pnpm 12、[uv](https://docs.astral.sh/uv/) を使用します。初回実行時に、バージョンを固定した Python パッケージがダウンロードされます。信頼できるディレクトリで次のコマンドを実行し、新しくクローンしたリポジトリで試してください。

```sh
git clone https://github.com/shino369/live2d-from-image.git
cd live2d-from-image
pnpm fixture work/source
pnpm rig register work/source/parts.json work/layers
pnpm rig fit examples/eye-fit.json
pnpm rig swing examples/strand.json
```

図形で作ったテスト用キャラクターを正しく組み立て直せると、`iou: 1`、`rgb_mae: 0` になります。`work/layers/composite.png` と `overlap.png` を並べて確認してください。位置合わせには確認済みの座標を使用します。目の位置を合わせる例では測定した誤差から X 軸と Y 軸の補正量を求めます。毛束の例では髪の揺れを設定するキー 1 つ分の操作を生成します。

### 実際にモデルを書き出してテストする

[PSD2Live](https://github.com/tsunehimatoi/psd2live/releases) を別途インストールしてください。インストール先のパス、実際のバージョン、新しい出力ディレクトリを指定します。

```sh
pnpm test:e2e "/path/to/PSD2Live" 3.10.0 work/probe
pnpm l2d validate-moc3 work/probe/rig/export_moc3 --json
```

このテストでは、一時的な入力データを作成し、ヘッドレスモードの MCP 経由で読み込みます。次に、物理演算で揺れる前髪を追加し、ポーズの一覧画像を描画して、書き出したデータを検証します。テスト用のサンプルに限り、[書き出し時の注意事項](references/standalone.md#export-and-inspect)に記載された特定の内部デフォーマ ID に関する警告を許容します。通常のビルドでは引き続き厳密にチェックします。Playwright を使って[実際のブラウザーで確認する](references/standalone.md#measure-a-turn)こともできます。

![根元を固定したポニーテールと、毛束に沿って各点で測定した変位](assets/examples/hair-motion.webp)

## 作り手の目で確かめるポイント

ガイドでは、[リギングの基礎概念 16 項目](references/rigging-checks.md)、[顔と髪の遠近感](references/rig-patterns.md)、[口の形や表情の変化](references/polish-playbook.md)、[ビューアーの操作と動画制作](references/web-qa-and-video.md)を解説しています。自然な横顔に仕上げるには、何度も調整が必要です。正面のイラストだけでは、隠れた部分の見た目や衣装のバリエーション、関節の形までは決まりません。生成した作例はリギングの参考にし、デザインは原画に合わせます。

編集用のプロジェクトは `.psd2live` 形式です。実行時に使うデータとして、`.moc3`、テクスチャ、JSON、VTube Studio の設定を書き出します。Cubism Editor 用の `.cmo3` ファイルの作成は、このスキルの対象外です。納品前に、実際に使用するアプリでフェイストラッキング、表情、物理演算を確認してください。ブラウザーとマニフェストの検証だけでは、デスクトップアプリでの再生は保証できません。

## 開発とクレジット

```sh
pnpm install --frozen-lockfile
pnpm check
```

[CI](.github/workflows/ci.yml) では、Windows と Linux でフォーマットのチェック、JavaScript と Python の単体テスト、オフラインでの位置合わせテストを実行します。Linux では模擬カメラを使ったブラウザーのテストも実行します。実際の書き出しは別途検証します。原画、モデル、ログ、API の認証情報はコミットに含めないでください。

このスキルは [shino369/kyoten-skills](https://github.com/shino369/kyoten-skills/tree/ceef271f61e490814b20ff392351c22cdd38a3ad/skills/creative/live2d-from-image) から切り出したもので、[MIT ライセンス](LICENSE)で配布しています。イラストを使った 7 点の作例を参考資料として収録しています。外部ツールの利用規約と、入力・出力するイラストの権利については、別途確認してください。

エーちゃんのキャラクター、イラスト、デモモデルは、このスキルの MIT ライセンスの対象外です。`gh-pages` ブランチで [Web デモとライセンス表記](https://shino369.github.io/live2d-from-image/NOTICE.txt)を公開しています。エーちゃんの編集用プロジェクトと VTube Studio 用ファイルは、このスキルには含まれていません。
