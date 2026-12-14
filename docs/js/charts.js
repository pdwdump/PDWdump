// Chart.js wrappers for vitality/decline, hourly/daily timelines, HHI, trajectories & 7x24 heatmaps

const activeCharts = new Map();

export function destroyChart(id) {
  const c = activeCharts.get(id);
  if (c) {
    c.destroy();
    activeCharts.delete(id);
  }
}

export function destroyAllCharts() {
  for (const c of activeCharts.values()) c.destroy();
  activeCharts.clear();
}

function baseOpts() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: { duration: 200 },
    plugins: {
      legend: {
        labels: {
          color: "#b5c0d2",
          font: { family: "'IBM Plex Mono', monospace", size: 11 },
          boxWidth: 10,
        },
      },
      tooltip: {
        backgroundColor: "#11161f",
        borderColor: "#33425b",
        borderWidth: 1,
        titleColor: "#e8edf5",
        bodyColor: "#b5c0d2",
        titleFont: { family: "'IBM Plex Mono', monospace", size: 11 },
        bodyFont: { family: "'IBM Plex Mono', monospace", size: 11 },
      },
    },
    scales: {
      x: {
        grid: { color: "rgba(35, 45, 63, 0.55)" },
        ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
      },
      y: {
        grid: { color: "rgba(35, 45, 63, 0.55)" },
        ticks: { color: "#79879e", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
      },
    },
  };
}

// Shared dark-theme defaults for ad-hoc charts in insight views
export function chartOpts() {
  return baseOpts();
}

export function renderChart(canvasId, config) {
  destroyChart(canvasId);
  const el = document.getElementById(canvasId);
  if (!el || typeof window.Chart !== "function") return null;
  const chart = new window.Chart(el, config);
  activeCharts.set(canvasId, chart);
  return chart;
}

export function renderHourlyChart(canvasId, hourly) {
  const labels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}h`);
  const opts = baseOpts();
  opts.scales.y1 = {
    position: "right",
    beginAtZero: true,
    grid: { drawOnChartArea: false },
    ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 }, precision: 0 },
  };
  return renderChart(canvasId, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Comments",
          data: hourly.comments,
          backgroundColor: "rgba(34, 211, 238, 0.30)",
          borderColor: "#22d3ee",
          borderWidth: 1,
          yAxisID: "y",
        },
        {
          label: "Posts",
          data: hourly.posts,
          backgroundColor: "rgba(167, 139, 250, 0.42)",
          borderColor: "#a78bfa",
          borderWidth: 1,
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Comment Removals",
          data: hourly.removals || Array(24).fill(0),
          borderColor: "#fb7185",
          backgroundColor: "rgba(251, 113, 133, 0.16)",
          fill: true,
          tension: 0.25,
          pointRadius: 3,
          borderWidth: 2,
          yAxisID: "y1",
        },
        {
          type: "line",
          label: "Stickies Placed",
          data: hourly.stickies,
          borderColor: "#f59e0b",
          backgroundColor: "#f59e0b",
          tension: 0.25,
          pointRadius: 2.5,
          borderDash: [4, 3],
          yAxisID: "y1",
        },
      ],
    },
    options: opts,
  });
}

export function linearRegression(values) {
  const n = values.length;
  if (n < 2) return { slope: 0, intercept: values[0] || 0, line: values.slice() };
  let sumX = 0, sumY = 0, sumXY = 0, sumXX = 0;
  for (let i = 0; i < n; i++) {
    const y = Number(values[i]) || 0;
    sumX += i;
    sumY += y;
    sumXY += i * y;
    sumXX += i * i;
  }
  const denom = n * sumXX - sumX * sumX;
  const slope = denom ? (n * sumXY - sumX * sumY) / denom : 0;
  const intercept = (sumY - slope * sumX) / n;
  const line = Array.from({ length: n }, (_, i) => Number((intercept + slope * i).toFixed(2)));
  return { slope, intercept, line };
}

export function renderSpanDailyChart(canvasId, days, onSelectDay, spikeNotes = null) {
  const opts = baseOpts();
  const noteMap = spikeNotes || {};
  opts.onClick = (_evt, elems) => {
    if (elems.length && onSelectDay) {
      const idx = elems[0].index;
      if (days[idx]) onSelectDay(days[idx].day);
    }
  };
  opts.onHover = (e, elems) => {
    if (e?.native?.target) e.native.target.style.cursor = elems.length ? "pointer" : "default";
  };
  opts.plugins.tooltip.callbacks = {
    afterTitle: (items) => {
      const d = days[items[0]?.dataIndex]?.day;
      return d && noteMap[d] ? `★ ${noteMap[d]}` : "";
    },
  };
  opts.scales.y1 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#f59e0b", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  opts.scales.y2 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#fb7185", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  const cmtReg = linearRegression(days.map((d) => d.comments));
  const sign = cmtReg.slope >= 0 ? "+" : "";
  // Score trend: fit only days that have posts (a day without posts has no average score)
  const scorePts = days.map((d, i) => [i, d.avg_post_score]).filter(([, v]) => v != null && Number.isFinite(Number(v)));
  let scoreLine = days.map(() => null);
  let scoreSlope = 0;
  if (scorePts.length >= 2) {
    const n = scorePts.length;
    let sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (const [x, y] of scorePts) { sx += x; sy += y; sxy += x * y; sxx += x * x; }
    const den = n * sxx - sx * sx;
    scoreSlope = den ? (n * sxy - sx * sy) / den : 0;
    const icpt = (sy - scoreSlope * sx) / n;
    scoreLine = days.map((_, i) => Number((icpt + scoreSlope * i).toFixed(1)));
  }
  const sSign = scoreSlope >= 0 ? "+" : "";
  return renderChart(canvasId, {
    type: "bar",
    data: {
      labels: days.map((d) => d.day.slice(5)),
      datasets: [
        {
          label: "Comments / Day",
          data: days.map((d) => d.comments),
          backgroundColor: days.map((d) =>
            d.day >= "2026-11-02" && d.day <= "2026-11-06"
              ? "rgba(245, 158, 11, 0.72)"
              : "rgba(34, 211, 238, 0.28)"
          ),
          borderRadius: 2,
          yAxisID: "y",
        },
        {
          type: "line",
          label: `Comments Trend (${sign}${Math.round(cmtReg.slope)}/d)`,
          data: cmtReg.line,
          borderColor: "rgba(226, 232, 240, 0.85)",
          borderDash: [6, 4],
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0,
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Avg Post Score",
          data: days.map((d) => d.avg_post_score),
          borderColor: "#f59e0b",
          pointRadius: 0,
          borderWidth: 1.8,
          tension: 0.3,
          yAxisID: "y1",
        },
        {
          type: "line",
          label: `Score Trend (${sSign}${scoreSlope.toFixed(2)}/d)`,
          data: scoreLine,
          borderColor: "rgba(245, 158, 11, 0.9)",
          borderDash: [6, 4],
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0,
          yAxisID: "y1",
        },
        {
          type: "line",
          label: "Removals",
          data: days.map((d) => d.removals),
          borderColor: "#fb7185",
          backgroundColor: "rgba(251, 113, 133, 0.12)",
          pointRadius: 0,
          borderWidth: 1.6,
          tension: 0.25,
          yAxisID: "y2",
        },
        {
          type: "line",
          label: "Nukes",
          data: days.map((d) => d.nukes),
          borderColor: "#fda4af",
          borderDash: [3, 3],
          pointRadius: 0,
          borderWidth: 1.4,
          tension: 0.25,
          yAxisID: "y2",
        },
      ],
    },
    options: opts,
    plugins: Object.keys(noteMap).length
      ? [
          {
            id: "spikeAnnotations",
            afterDatasetsDraw(chart) {
              const meta = chart.getDatasetMeta(0);
              const { ctx: c, chartArea } = chart;
              if (!meta?.data?.length || !chartArea) return;
              c.save();
              c.font = "600 9.5px 'IBM Plex Mono', monospace";
              c.textAlign = "center";
              const placed = [];
              for (let i = 0; i < days.length; i++) {
                const lbl = noteMap[days[i].day];
                if (!lbl) continue;
                const pt = meta.data[i];
                if (!pt) continue;
                const x = pt.x;
                const w = c.measureText(lbl).width + 8;
                if (placed.some((px) => Math.abs(px.x - x) < (px.w + w) / 2 + 4)) continue;
                const topY = Math.max(chartArea.top + 14, pt.y - 12);
                const clampedX = Math.max(chartArea.left + w / 2 + 2, Math.min(chartArea.right - w / 2 - 2, x));
                c.strokeStyle = "rgba(245, 158, 11, 0.5)";
                c.lineWidth = 1;
                c.beginPath();
                c.moveTo(x, pt.y);
                c.lineTo(x, topY + 6);
                c.stroke();
                c.fillStyle = "rgba(17, 22, 31, 0.9)";
                c.strokeStyle = "rgba(245, 158, 11, 0.55)";
                c.fillRect(clampedX - w / 2, topY - 10, w, 15);
                c.strokeRect(clampedX - w / 2, topY - 10, w, 15);
                c.fillStyle = "#fcd34d";
                c.fillText(lbl, clampedX, topY + 1);
                placed.push({ x: clampedX, w });
              }
              c.restore();
            },
          },
        ]
      : [],
  });
}

export function renderCompareCircadianChart(canvasId, nameA, hoursA, nameB, hoursB) {
  const labels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}h`);
  const norm = (arr) => {
    const tot = (arr || []).reduce((s, v) => s + (v || 0), 0) || 1;
    return Array.from({ length: 24 }, (_, i) => Number(((100 * (arr?.[i] || 0)) / tot).toFixed(2)));
  };
  const o = baseOpts();
  o.scales.y.ticks.callback = (v) => `${v}%`;
  return renderChart(canvasId, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: nameA,
          data: norm(hoursA),
          borderColor: "#22d3ee",
          backgroundColor: "rgba(34, 211, 238, 0.16)",
          fill: true,
          tension: 0.28,
          pointRadius: 2,
          borderWidth: 2,
        },
        {
          label: nameB,
          data: norm(hoursB),
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.14)",
          fill: true,
          tension: 0.28,
          pointRadius: 2,
          borderWidth: 2,
        },
      ],
    },
    options: o,
  });
}

export function renderVitalityVolumeChart(canvasId, weeks) {
  const fullWeeks = weeks.filter((w) => w.days_covered >= 6);
  const cmtReg = linearRegression(fullWeeks.map((w) => w.comments));
  const sign = cmtReg.slope >= 0 ? "+" : "";
  const opts = baseOpts();
  opts.scales.y1 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#34d399", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  return renderChart(canvasId, {
    type: "bar",
    data: {
      labels: fullWeeks.map((w) => `${w.week} (${w.start_day.slice(5)})`),
      datasets: [
        {
          label: "Weekly Comments",
          data: fullWeeks.map((w) => w.comments),
          backgroundColor: fullWeeks.map((w) =>
            w.start_day.startsWith("2026-11-02") || w.week === "2026-W45"
              ? "rgba(245, 158, 11, 0.72)"
              : "rgba(34, 211, 238, 0.34)"
          ),
          borderColor: "#22d3ee",
          borderWidth: 1,
          borderRadius: 3,
          yAxisID: "y",
        },
        {
          type: "line",
          label: `Linear Regression (${sign}${Math.round(cmtReg.slope)}/wk)`,
          data: cmtReg.line,
          borderColor: "#e2e8f0",
          borderDash: [6, 4],
          borderWidth: 2,
          pointRadius: 0,
          tension: 0,
          yAxisID: "y",
        },
        {
          type: "line",
          label: "Unique Active Authors",
          data: fullWeeks.map((w) => w.active_authors),
          borderColor: "#34d399",
          backgroundColor: "#34d399",
          tension: 0.25,
          pointRadius: 3,
          yAxisID: "y1",
        },
      ],
    },
    options: opts,
  });
}

export function renderScoreDecayChart(canvasId, weeks) {
  const fullWeeks = weeks.filter((w) => w.days_covered >= 6);
  const postReg = linearRegression(fullWeeks.map((w) => w.avg_post_score));
  const sign = postReg.slope >= 0 ? "+" : "";
  const opts = baseOpts();
  opts.scales.y1 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#a78bfa", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  return renderChart(canvasId, {
    type: "line",
    data: {
      labels: fullWeeks.map((w) => w.start_day.slice(5)),
      datasets: [
        {
          label: "Avg Post Score",
          data: fullWeeks.map((w) => w.avg_post_score),
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.10)",
          fill: true,
          tension: 0.25,
          pointRadius: 2.5,
          yAxisID: "y",
        },
        {
          label: `Post Score Trend (${sign}${postReg.slope.toFixed(2)} pts/wk)`,
          data: postReg.line,
          borderColor: "#e2e8f0",
          borderDash: [6, 4],
          borderWidth: 1.8,
          pointRadius: 0,
          tension: 0,
          yAxisID: "y",
        },
        {
          label: "Avg Comment Score",
          data: fullWeeks.map((w) => w.avg_cmt_score),
          borderColor: "#a78bfa",
          tension: 0.25,
          pointRadius: 2,
          yAxisID: "y1",
        },
      ],
    },
    options: opts,
  });
}

export function renderChurnChart(canvasId, weeks, onSelectWeek) {
  const fullWeeks = weeks.filter((w) => w.days_covered >= 5).slice(1, -1);
  const opts = baseOpts();
  opts.onClick = (_evt, elems) => {
    if (elems.length && onSelectWeek) {
      const w = fullWeeks[elems[0].index];
      if (w) onSelectWeek(w);
    }
  };
  return renderChart(canvasId, {
    type: "bar",
    data: {
      labels: fullWeeks.map((w) => w.start_day.slice(5)),
      datasets: [
        {
          label: "First-Time Seen Authors",
          data: fullWeeks.map((w) => w.new_authors),
          backgroundColor: "rgba(52, 211, 153, 0.58)",
          borderRadius: 2,
        },
        {
          label: "Last-Ever Seen Authors (Departed)",
          data: fullWeeks.map((w) => -w.departed_authors),
          backgroundColor: "rgba(251, 113, 133, 0.62)",
          borderRadius: 2,
        },
      ],
    },
    options: opts,
  });
}

export function renderCircadianChart(canvasId, hours24) {
  const labels = Array.from({ length: 24 }, (_, i) => `${String(i).padStart(2, "0")}`);
  const opts = baseOpts();
  opts.plugins.legend.display = false;
  return renderChart(canvasId, {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "Actions (UTC)",
          data: hours24,
          backgroundColor: "rgba(34, 211, 238, 0.55)",
          borderColor: "#22d3ee",
          borderWidth: 1,
          borderRadius: 2,
        },
      ],
    },
    options: opts,
  });
}

export function renderPostCurveChart(canvasId, curve) {
  const labels = curve.map((p) => {
    const m = p[0];
    return m < 60 ? `${m}m` : `${(m / 60).toFixed(1)}h`;
  });
  const opts = baseOpts();
  opts.scales.y1 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#22d3ee", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  return renderChart(canvasId, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Score",
          data: curve.map((p) => p[1]),
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.14)",
          fill: true,
          tension: 0.2,
          pointRadius: curve.map((p) => (p[3] ? 4 : 2)),
          pointBackgroundColor: curve.map((p) => (p[3] ? "#f59e0b" : "#79879e")),
          yAxisID: "y",
        },
        {
          label: "Comments",
          data: curve.map((p) => p[2]),
          borderColor: "#22d3ee",
          tension: 0.2,
          pointRadius: 2,
          yAxisID: "y1",
        },
      ],
    },
    options: opts,
  });
}

export function renderWeeklyHHIChart(canvasId, weeklyHhi) {
  const opts = baseOpts();
  opts.scales.y1 = {
    position: "right",
    grid: { drawOnChartArea: false },
    ticks: { color: "#22d3ee", font: { family: "'IBM Plex Mono', monospace", size: 10 } },
  };
  return renderChart(canvasId, {
    type: "line",
    data: {
      labels: weeklyHhi.map((w) => w.week),
      datasets: [
        {
          label: "HHI Concentration",
          data: weeklyHhi.map((w) => w.hhi),
          borderColor: "#f59e0b",
          backgroundColor: "rgba(245, 158, 11, 0.12)",
          fill: true,
          tension: 0.25,
          yAxisID: "y",
        },
        {
          label: "Top Author Share %",
          data: weeklyHhi.map((w) => w.top_share),
          borderColor: "#22d3ee",
          tension: 0.25,
          yAxisID: "y1",
        },
      ],
    },
    options: opts,
  });
}

export function heatmapHtml(matrix7x24) {
  const dows = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  let max = 1;
  for (const row of matrix7x24) {
    for (const v of row) if (v > max) max = v;
  }
  let html = `<div class="hm-grid"><div></div>`;
  for (let h = 0; h < 24; h++) {
    html += `<div class="hm-hr">${h % 3 === 0 ? String(h).padStart(2, "0") : ""}</div>`;
  }
  for (let d = 0; d < 7; d++) {
    html += `<div class="hm-label">${dows[d]}</div>`;
    for (let h = 0; h < 24; h++) {
      const v = matrix7x24[d][h] || 0;
      const alpha = v === 0 ? 0 : Math.min(0.95, 0.14 + 0.82 * (v / max));
      const bg = v === 0 ? "var(--surface-2)" : `rgba(245, 158, 11, ${alpha.toFixed(2)})`;
      html += `<div class="hm-cell" style="background:${bg}" title="${dows[d]} ${String(h).padStart(2, "0")}:00 UTC — ${v} stickies">${v > 0 && v >= max * 0.55 ? v : ""}</div>`;
    }
  }
  html += `</div>`;
  return html;
}
