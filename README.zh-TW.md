# Live2D From Image

[English](README.md) · [日本語](README.ja.md) · **繁體中文**

這項 Agent Skill 能將角色插畫轉成已完成綁定的 Live2D 模型。你可以從單張插畫、已拆分的 PNG 圖檔或分層 PSD 開始，將成果匯出為 **Cubism 5 模型**（`.moc3`）、**VTube Studio 資料夾**和 **WebGL 預覽**。匯出時使用的工具是 [PSD2Live](https://github.com/tsunehimatoi/psd2live)。

**[體驗線上示範](https://shino369.github.io/live2d-from-image/)** · [安裝技能](#install-the-skill) · [製作模型](#take-one-path-through-the-pipeline) · [下載影片（MP4）](assets/showcase/live2d-from-image.mp4?raw=true)

## 從插畫到完成綁定的模型

這段 30 秒的示範影片以 E-chan 為例，帶你看從拆分圖層、對齊、重建到綁定的過程。換裝和舉手動作都用到了額外繪製的素材。

https://github.com/user-attachments/assets/6ab5c630-941a-4c68-ab14-23e2f418ec45

日文旁白由 [kyoten-voice](https://github.com/shino369/kyoten-skills/tree/main/hooks/kyoten-voice) 外掛使用 Drama-3-Japanese 和預設的 `echan` 語音產生。

<a id="install-the-skill"></a>

## 安裝技能

在要使用這項技能的專案中執行以下指令，然後在安裝程式中選擇你使用的 AI 代理程式。

```sh
pnpm dlx skills add shino369/live2d-from-image --skill live2d-from-image
```

你也可以將一份含有 [SKILL.md](SKILL.md) 且未經修改的儲存庫副本複製到代理程式的技能目錄下，將資料夾命名為 `live2d-from-image/`。這個儲存庫只包含一項技能。你也可以直接在複製到本機的儲存庫中執行指令碼。

**第一次使用時可以試試這段提示詞**

> 請用 live2d-from-image 處理我的透明背景正面圖。保留原圖筆直的眼瞼線條和不對稱的髮夾。全程在本機操作。先讓我看圖層合成圖、重疊區域，以及哪些地方需要補畫。接著用 PSD2Live 綁定模型，檢查頭部轉向九個方位時的姿勢，以及說話時的眨眼動作，並說明你對每項匯出成果做了哪些測試。

## 檢查模型動起來的效果

![E-chan 穿著三套不同的服裝，轉頭、臉紅、眨單眼](assets/showcase/echan.webp)

### 在 WebGL 預覽中即時查看參數

[開啟 E-chan v2.1 示範頁面](https://shino369.github.io/live2d-from-image/)，選擇 **Full body**，再選 **Lean** 並開啟 **Parameters**。觀察 E-chan 歪頭時 `ParamAngleZ` 的變化。她的肩膀會慢一拍才跟著傾斜，從 `ParamBodyAngleZ` 就能看出來。

拖曳滑桿即可固定參數值。按兩下滑桿即可解除固定，或選擇 **Release all** 一次解除所有手動設定。

[![在 WebGL 預覽中，E-chan 左右傾斜，頭部和身體的角度滑桿也隨之移動。點選即可開啟互動示範。](assets/showcase/web-preview.webp)](https://shino369.github.io/live2d-from-image/)

想讓模型跟著你動，可以開啟 **Controls**，選擇 **Start camera**，然後直視前方。選擇 **Center** 即可重新校正。示範頁面會在需要時載入臉部追蹤工具，並在你的裝置上處理影像。

示範頁面使用只保留一套服裝的 E-chan 精簡版模型。**Lean** 是示範頁面專屬的動畫。你也可以在匯出的 WebGL 預覽器中[追蹤自己的動作](references/web-qa-and-video.md#camera-tracking)。Studio 預設提供攝影機控制選項。如果使用自訂匯出設定，請在 `web_ui` 中加入 `"camera": true` 和 `"sliders": true`。

開啟 **Parameters**，就能在你眨單眼、微笑或點頭時查看[即時參數值](references/web-qa-and-video.md#parameter-sliders)。預覽器會根據你的動作調整模型支援的參數。只有在模型已綁定膝蓋彎曲參數的情況下，模型才會在你鞠躬時跟著屈膝。

### 圖層對齊

![E-chan 的六層拆圖範例與原圖並排比較](assets/examples/layers.webp)

在這個範例中，重新組合圖層後，**輪廓與原圖的吻合度達 99.83%**。不過，仍有兩個圖層保留了同一撮捲髮。移動瀏海就會發現捲髮重複了，單看輪廓比對結果卻看不出來。

已經拆好圖了嗎？使用 [NB3 圖層對齊工具](references/nb3-parts.md) 檢查 PSD 或存放 PNG 的資料夾、對齊圖層，並還原原圖中可見的像素。

<a id="take-one-path-through-the-pipeline"></a>

## 依手上的素材選擇製作流程

[studio CLI](references/studio.md) 可以從單張 PNG 一路處理到匯出模型，也能對齊經 Nano Banana 拆分和修補的圖層，或將完成的模型與已確認的轉頭動作比對。請在技能目錄中執行以下指令，並使用全新的輸出路徑。

```sh
pnpm studio build front.png work/first --through /path/to/see-through --python /path/to/its/python --app /path/to/PSD2Live --version 3.10.0 --allow-deformer-renames
```

這個流程需要能在本機正常執行的 See-through 環境。使用成果前，請先檢查還原後的圖層配置、臉部姿勢、警告訊息和物理效果。調整綁定時，可以重複使用已儲存的 PSD。如果想試試不需要帳號、圖層 ID 已知的小型範例，請先執行 `pnpm fixture work/source`，再執行 `pnpm studio build work/source/parts.json work/probe --plan examples/studio.json --app /path/to/PSD2Live --allow-deformer-renames`。

| 手上的素材            | 從哪裡開始                                                                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 單張插畫              | [拆分圖層](references/nano-banana-workflow.md)。可以在本機使用 [See-through](https://github.com/shitagaki-lab/see-through)，或先取得授權，再將圖片傳送至 Nano Banana。 |
| 已對齊的透明 PNG 圖檔 | [匯入部件對照表](references/standalone.md#prepare-one-look)，檢查合成圖與重疊區域遮罩。                                                                                |
| 分層 PSD 或圖層配置   | [綁定模型](references/psd2live-mcp.md)，並依需求修改[使用短 ID 的物理設定範例](examples/post_rig.json)。                                                               |
| 已匯出的模型          | [量測轉頭動作](references/standalone.md#measure-a-turn)，再[診斷結果](references/motion-diagnostics.md)。                                                              |

如果手邊已經有分層 PSD，想先不安裝 PSD2Live 或 Cubism 就直接在瀏覽器試看眨眼與口型，也可以拖進開源 WebGL2 播放器 [LivLiv Player](https://github.com/livliv-dev/player)（Apache-2.0）的[線上匯入頁](https://livliv-dev.github.io/player/example/import.html)。

### 沒有帳號或插畫也能試用工具

請使用 Node.js 24 以上版本、pnpm 12 和 [uv](https://docs.astral.sh/uv/)。首次執行時會下載指定版本的 Python 套件。請在可信任的目錄中執行以下指令，複製一份全新的儲存庫並試用工具。

```sh
git clone https://github.com/shino369/live2d-from-image.git
cd live2d-from-image
pnpm fixture work/source
pnpm rig register work/source/parts.json work/layers
pnpm rig fit examples/eye-fit.json
pnpm rig swing examples/strand.json
```

由幾何圖形組成的測試角色重新組合後，結果應為 `iou: 1` 和 `rgb_mae: 0`。請並排檢視 `work/layers/composite.png` 和 `overlap.png`。對齊前需要先確認座標。眼睛位置調整範例會把量測到的誤差換算成 X、Y 軸的修正量。髮束範例則會產生設定單一擺動關鍵點所需的操作。

### 實際測試匯出工具

請另外安裝 [PSD2Live](https://github.com/tsunehimatoi/psd2live/releases)，並提供安裝路徑、實際版本號和新的輸出目錄。

```sh
pnpm test:e2e "/path/to/PSD2Live" 3.10.0 work/probe
pnpm l2d validate-moc3 work/probe/rig/export_moc3 --json
```

這項測試會建立暫用的輸入素材，透過 MCP 在無介面模式下匯入素材，加上會隨物理模擬擺動的瀏海，算繪出姿勢對照圖，再檢查匯出結果。這組測試資料允許出現[匯出注意事項](references/standalone.md#export-and-inspect)中列出的特定內部變形器 ID 警告。一般建置仍會嚴格檢查。你也可以用 Playwright [在實際瀏覽器中執行檢查](references/standalone.md#measure-a-turn)。

![馬尾根部固定，沿著髮束量測各處的位移量](assets/examples/hair-motion.webp)

## 哪些地方仍需要畫師判斷？

指南涵蓋 [16 個綁定概念](references/rigging-checks.md)、[臉部與頭髮的透視](references/rig-patterns.md)、[嘴型與表情的過渡](references/polish-playbook.md)，以及[預覽器操作與影片製作](references/web-qa-and-video.md)。要讓側面看起來自然，往往得反覆調整。單靠正面圖，無法確定被遮住的部分、服裝變化和關節形狀。生成的參考圖可以輔助綁定，角色設計則以原畫為準。

可編輯的專案格式為 `.psd2live`。模型執行時需要的檔案包括 `.moc3`、貼圖、JSON 和 VTube Studio 設定。這項技能不支援建立 Cubism Editor 的 `.cmo3` 專案。交付前，請在實際要使用的應用程式中檢查臉部追蹤、表情和物理效果。通過瀏覽器與資訊清單檢查，仍無法保證模型在桌面應用程式中能正常播放。

## 開發與致謝

```sh
pnpm install --frozen-lockfile
pnpm check
```

[CI](.github/workflows/ci.yml) 會在 Windows 和 Linux 上執行格式檢查、JavaScript 和 Python 單元測試，以及離線對齊測試。Linux 上也會使用模擬攝影機執行瀏覽器測試。實際匯出則另行驗證。請勿將原始插畫、模型、記錄檔和 API 憑證提交至儲存庫。

這項技能從 [shino369/kyoten-skills](https://github.com/shino369/kyoten-skills/tree/ceef271f61e490814b20ff392351c22cdd38a3ad/skills/creative/live2d-from-image) 獨立出來，採用 [MIT 授權條款](LICENSE)發布。隨附的七組圖解範例僅供參考。請另行確認外部工具的使用條款，以及輸入和輸出圖稿的相關權利。

這項技能的 MIT 授權範圍不包含 E-chan 的角色、插畫和示範模型。`gh-pages` 分支提供[網頁示範及其授權聲明](https://shino369.github.io/live2d-from-image/NOTICE.txt)。這項技能不含 E-chan 的可編輯專案或 VTube Studio 檔案。
