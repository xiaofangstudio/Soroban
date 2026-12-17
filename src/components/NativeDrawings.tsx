import { memo } from "react";
import { anchorToBox, type NativeAnchor, type NativeCommentCell, type ParsedChart, type SkeletonLike } from "../lib/nativeView";

const PALETTE = ["#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47", "#264478", "#9e480e"];

function ChartBox({ chart }: { chart: ParsedChart }) {
  const width = 320;
  const height = 200;
  const padding = { top: chart.title ? 26 : 10, right: 12, bottom: 24, left: 40 };
  const plotW = Math.max(10, width - padding.left - padding.right);
  const plotH = Math.max(10, height - padding.top - padding.bottom);
  const all = chart.series.flatMap((item) => item.values);
  const max = Math.max(0, ...all);
  const min = Math.min(0, ...all);
  const span = max - min || 1;
  const categories = chart.categories.length > 0
    ? chart.categories
    : chart.series[0]?.values.map((_, index) => String(index + 1)) ?? [];
  const yOf = (value: number) => padding.top + plotH - ((value - min) / span) * plotH;

  let body = null;
  if ((chart.kind === "pie" || chart.kind === "doughnut") && chart.series[0]) {
    const values = chart.series[0].values;
    const total = values.reduce((sum, value) => sum + Math.abs(value), 0) || 1;
    const cx = width / 2;
    const cy = padding.top + plotH / 2;
    const radius = Math.min(plotW, plotH) / 2 - 4;
    let angle = -Math.PI / 2;
    const slices = values.map((value, index) => {
      const sweep = (Math.abs(value) / total) * Math.PI * 2;
      const x1 = cx + radius * Math.cos(angle);
      const y1 = cy + radius * Math.sin(angle);
      angle += sweep;
      const x2 = cx + radius * Math.cos(angle);
      const y2 = cy + radius * Math.sin(angle);
      const large = sweep > Math.PI ? 1 : 0;
      return (
        <path
          key={index}
          d={`M ${cx} ${cy} L ${x1} ${y1} A ${radius} ${radius} 0 ${large} 1 ${x2} ${y2} Z`}
          fill={PALETTE[index % PALETTE.length]}
          stroke="#fff"
          strokeWidth={1}
        />
      );
    });
    body = (
      <>
        {slices}
        {chart.kind === "doughnut" && <circle cx={cx} cy={cy} r={radius * 0.55} fill="#fff" />}
        {categories.slice(0, 8).map((label, index) => (
          <g key={`legend-${index}`}>
            <rect x={6} y={padding.top + index * 13} width={7} height={7} fill={PALETTE[index % PALETTE.length]} />
            <text x={17} y={padding.top + index * 13 + 7} fontSize={8} fill="#555">
              {label.slice(0, 8)}
            </text>
          </g>
        ))}
      </>
    );
  } else if (chart.kind === "line" || chart.kind === "area" || chart.kind === "scatter") {
    const stepX = categories.length > 1 ? plotW / (categories.length - 1) : 0;
    body = (
      <>
        {chart.series.map((series, index) => {
          const points = series.values
            .map((value, pointIndex) => `${padding.left + pointIndex * stepX},${yOf(value)}`)
            .join(" ");
          const color = PALETTE[index % PALETTE.length];
          return (
            <g key={index}>
              {chart.kind === "area" && (
                <polygon
                  points={`${padding.left},${yOf(min)} ${points} ${padding.left + (series.values.length - 1) * stepX},${yOf(min)}`}
                  fill={color}
                  opacity={0.35}
                />
              )}
              <polyline points={points} fill="none" stroke={color} strokeWidth={2} />
              {chart.kind === "scatter" &&
                series.values.map((value, pointIndex) => (
                  <circle
                    key={pointIndex}
                    cx={padding.left + pointIndex * stepX}
                    cy={yOf(value)}
                    r={2.6}
                    fill={color}
                  />
                ))}
            </g>
          );
        })}
      </>
    );
  } else {
    const seriesCount = Math.max(1, chart.series.length);
    const groupWidth = plotW / Math.max(1, categories.length);
    const barWidth = Math.max(3, (groupWidth * 0.7) / (chart.stacked ? 1 : seriesCount));
    body = (
      <>
        {chart.series.map((series, seriesIndex) =>
          series.values.map((value, pointIndex) => {
            const base = chart.stacked ? min : 0;
            const top = yOf(value);
            const bottom = yOf(base);
            const x = chart.stacked
              ? padding.left + pointIndex * groupWidth + groupWidth * 0.15
              : padding.left + pointIndex * groupWidth + groupWidth * 0.15 + seriesIndex * barWidth;
            return (
              <rect
                key={`${seriesIndex}-${pointIndex}`}
                x={x}
                y={Math.min(top, bottom)}
                width={barWidth}
                height={Math.max(1, Math.abs(bottom - top))}
                fill={PALETTE[seriesIndex % PALETTE.length]}
              />
            );
          }),
        )}
      </>
    );
  }

  const showCategoryAxis = chart.kind !== "pie" && chart.kind !== "doughnut";
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" style={{ width: "100%", height: "100%", display: "block" }}>
      <rect x={0} y={0} width={width} height={height} fill="#fff" />
      {chart.title && (
        <text x={width / 2} y={16} textAnchor="middle" fontSize={11} fill="#333">
          {chart.title.slice(0, 40)}
        </text>
      )}
      {showCategoryAxis && (
        <>
          <line x1={padding.left} y1={padding.top} x2={padding.left} y2={padding.top + plotH} stroke="#bbb" strokeWidth={1} />
          <line
            x1={padding.left}
            y1={padding.top + plotH}
            x2={padding.left + plotW}
            y2={padding.top + plotH}
            stroke="#bbb"
            strokeWidth={1}
          />
          <text x={padding.left - 4} y={padding.top + 6} textAnchor="end" fontSize={8} fill="#888">
            {Math.round(max)}
          </text>
          <text x={padding.left - 4} y={padding.top + plotH} textAnchor="end" fontSize={8} fill="#888">
            {Math.round(min)}
          </text>
          {categories.slice(0, 14).map((label, index) => (
            <text
              key={index}
              x={padding.left + (index + 0.5) * (plotW / Math.max(1, Math.min(categories.length, 14)))}
              y={padding.top + plotH + 14}
              textAnchor="middle"
              fontSize={8}
              fill="#666"
            >
              {label.slice(0, 6)}
            </text>
          ))}
        </>
      )}
      {body}
    </svg>
  );
}

/** 原生图片 / 图表 / 批注的只读覆盖层。坐标随滚动重新计算，但不进模型、不参与导出。 */
export const NativeDrawings = memo(function NativeDrawings({
  anchors,
  comments,
  skeleton,
  revision,
}: {
  anchors: NativeAnchor[];
  comments: NativeCommentCell[];
  skeleton: SkeletonLike | null;
  revision: number;
}) {
  if (!skeleton) return null;
  void revision;
  return (
    <div className="native-drawings" aria-hidden>
      {anchors.map((anchor) => {
        const box = anchorToBox(anchor, skeleton);
        if (box.left + box.width < -60 || box.top + box.height < -60) return null;
        if (box.left > 4200 || box.top > 4200) return null;
        if (anchor.kind === "image" && anchor.dataUrl) {
          return (
            <div
              key={anchor.id}
              className="native-drawing native-image"
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              title={anchor.name || "原生图片"}
            >
              <img src={anchor.dataUrl} alt={anchor.name || ""} draggable={false} />
            </div>
          );
        }
        if (anchor.kind === "image" && !anchor.dataUrl) {
          // EMF/WMF 正在后端转 PNG；真转不出来也要留个占位，不许整张图凭空消失
          return (
            <div
              key={anchor.id}
              className="native-drawing native-image native-image-pending"
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              title={`${anchor.name || "图元文件"}（正在转换）`}
            >
              <span>EMF</span>
            </div>
          );
        }
        if (anchor.kind === "chart" && anchor.chart) {
          return (
            <div
              key={anchor.id}
              className="native-drawing native-chart"
              style={{ left: box.left, top: box.top, width: box.width, height: box.height }}
              title={anchor.chart.title || "原生图表"}
            >
              <ChartBox chart={anchor.chart} />
            </div>
          );
        }
        return null;
      })}
      {comments.map((comment) => {
        let left = 0;
        let top = 0;
        try {
          const origin = skeleton.getDistanceFromTopLeft(comment.row, comment.column);
          left = skeleton.rowHeaderWidthAndMarginLeft + origin.x + skeleton.getColWidth(comment.column) - 12 - skeleton.scrollX;
          top = skeleton.columnHeaderHeightAndMarginTop + origin.y - skeleton.scrollY;
        } catch {
          return null;
        }
        return (
          <div key={`${comment.row}-${comment.column}`} className="native-comment" style={{ left, top }} title={`${comment.author ? `${comment.author}：` : ""}${comment.text}`}>
            <svg width={10} height={10} viewBox="0 0 10 10">
              <path d="M0 0 H10 L0 10 Z" fill="#d13438" />
            </svg>
          </div>
        );
      })}
    </div>
  );
});
