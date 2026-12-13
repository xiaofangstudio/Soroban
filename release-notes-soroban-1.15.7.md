# Soroban 1.15.7

## 这一版解决什么

老师发来的 xlsx 里有浮动图片、图表、批注，以前打开只剩数字：图看不见，批注看不见，虽然存盘时部件还在、Excel 里能恢复，但“打开就是原样”不成立。1.15.7 把这些原生部件**在界面里画出来**。

## 做法

- 新增 `src/lib/nativeView.ts`：直接读打开时抄下来的 `xl/drawings/drawingN.xml`、`xl/charts/chartN.xml`、`xl/commentsN.xml` 和 media，解析 `twoCellAnchor / oneCellAnchor / absoluteAnchor` 的 from/to 单元格与 EMU 偏移。
- 新增 `src/components/NativeDrawings.tsx`：只读覆盖层，按 Univer 的 `SheetSkeleton`（列宽、行高累加 + 表头宽度 − 滚动量）换算出像素位置，图片用原图 dataURL 画，图表重绘为柱状 / 条形 / 折线 / 面积 / 饼图 / 环形，批注在单元格右上角画红三角（悬停显示作者与内容）。
- 覆盖层**不进工作簿模型、不参与导出**：存盘仍由 `restoreNativeExtras` 原样写回，避免破坏已验证的往返保真。
- 滚动 / 缩放 / 切表时重新取骨架坐标（wheel / pointerup / ResizeObserver 节流刷新），切到别的表不会串图。

## 验收

样本 `sx1.xlsx`（904 班期中语文成绩，含 1 图 + 1 图表 + 1 批注）：

- 界面：`nativeCounts = {images:1, charts:1, comments:1, visibleAnchors:3}`，DOM 里 1 个 `.native-image`、1 个 `.native-chart`、1 个 `.native-comment`；截图见 `sor-native.png`（图表落在 H4 锚点区域、图片落在第 21 行锚点区域）。
- 往返：`savePath` 存出 `sx1-rt.xlsx` 后 zip 内 `xl/drawings/drawing1.xml`、`xl/charts/chart1.xml`、`xl/comments1.xml`、`xl/media/image1.png`、`vmlDrawing1.vml` 全在。
- Excel COM 复核 `sx1-rt.xlsx`：`Shapes=3`、`ChartObjects=1`、`Comments=1`，与原件一致，无修复提示。

## 已知边界

- EMF / WMF 图片浏览器不能直接显示（会显示占位，Excel 里仍正常）；SmartArt、数据透视图只保证部件不丢，不解析成可视图表。
- 覆盖层位置随滚动刷新有约 60ms 延迟；原生图片/图表为只读，不能拖动或改数据。
