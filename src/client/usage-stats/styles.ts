export const USAGE_STATS_CSS = `
.dsh-usage-root{color:var(--dsw-alias-label-primary);container-type:inline-size;display:flex;flex-direction:column;gap:22px;min-width:0;width:100%}
.dsh-usage-root *,.dsh-usage-root *::before,.dsh-usage-root *::after{box-sizing:border-box}
:where(.dsh-usage-root) :where(button,input){color:inherit;font:inherit}
.dsh-usage-root button{cursor:pointer}
.dsh-usage-root button:disabled{cursor:default;opacity:.55}
.dsh-usage-root button:focus-visible,.dsh-usage-root input:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-chart-messages));outline-offset:2px}
.dsh-usage-visually-hidden{clip:rect(0,0,0,0);height:1px;margin:-1px;overflow:hidden;padding:0;position:absolute;white-space:nowrap;width:1px}
.dsh-usage-overview-range{align-items:center;display:flex;gap:12px;justify-content:space-between;margin-bottom:-14px;min-width:0}
.dsh-usage-toolbar-right{align-items:center;display:flex;flex:none;gap:8px}
.dsh-usage-model-filter{display:inline-flex;max-width:100%;min-width:0}
.dsh-usage-model-menu{width:min(320px,calc(100vw - 24px))}
.dsh-usage-range-control{background:var(--dsw-alias-bg-module-platform);border-radius:var(--dsw-radius-md);display:inline-flex;flex:none;gap:2px;padding:3px}
.dsh-usage-range-control button{background:transparent;border:0;border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);font-size:12px;height:28px;padding:0 10px;white-space:nowrap}
.dsh-usage-range-control button[aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);box-shadow:0 1px 3px rgba(0,0,0,12%);color:var(--dsw-alias-label-primary)}
.dsh-usage-refresh{align-items:center;background:transparent;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);display:inline-flex;font-size:12px;height:28px;padding:0 10px;white-space:nowrap}
@media(hover:hover){.dsh-usage-refresh:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.dsh-usage-state{align-items:center;background:var(--dsw-alias-bg-module-platform);border-radius:var(--dsw-radius-xl);color:var(--dsw-alias-label-tertiary);display:flex;flex-direction:column;font-size:13px;gap:8px;line-height:20px;min-height:180px;padding:32px 16px;text-align:center}
.dsh-usage-state strong{color:var(--dsw-alias-label-primary);font-weight:500}
.dsh-usage-error{background:var(--dsw-alias-state-error-tertiary,var(--dsw-alias-bg-module-platform));border-radius:var(--dsw-radius-md);color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin:0;padding:8px 12px}
.dsh-usage-retry{align-self:flex-start;background:transparent;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);font-size:12px;height:28px;padding:0 10px}
@media(hover:hover){.dsh-usage-retry:hover{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-usage-group{display:flex;flex-direction:column;gap:10px;min-width:0}
.dsh-usage-card{background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl);min-width:0}
.dsh-usage-overview-card{overflow:hidden}
.dsh-usage-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))}
.dsh-usage-metric{display:flex;flex-direction:column;gap:4px;min-width:0;padding:15px 16px 14px}
.dsh-usage-metric-label{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dsh-usage-metric-value{align-items:baseline;display:flex;flex-wrap:wrap;font-size:clamp(20px,4.6cqi,26px);font-variant-numeric:tabular-nums;font-weight:500;gap:3px;letter-spacing:-.02em;line-height:30px}
.dsh-usage-metric-unit{color:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:400;letter-spacing:0}
.dsh-usage-trend-card{--dsh-usage-chart-axis:var(--dsw-alias-label-secondary);--dsh-usage-chart-grid:color-mix(in srgb,var(--dsw-alias-label-tertiary) 35%,transparent);--dsh-usage-tip-width:min(300px,100% + 38px);background:var(--dsw-alias-bg-module-platform);border:0;border-radius:16px;container-type:inline-size;font-variant-numeric:tabular-nums;padding:24px 32px 36px 20px}
.dsh-usage-trend-total{font-size:14px;font-weight:500;line-height:20px}
.dsh-usage-trend-total strong{color:var(--dsw-alias-label-secondary);font-weight:400;margin-left:4px}
.dsh-usage-chart-wrap{color:var(--dsh-usage-chart-axis);display:grid;font-size:12px;grid-template-columns:38px minmax(0,1fr);height:240px;margin-top:20px}
.dsh-usage-chart-scale{display:flex;flex-direction:column;justify-content:space-between;line-height:16px;margin:-8px 0}
.dsh-usage-chart-plot{--dsh-usage-cursor:0%;position:relative}
.dsh-usage-chart-bars{border-block:1px solid var(--dsh-usage-chart-grid);display:flex;inset:0;position:absolute}
.dsh-usage-chart-bars::before{border-top:1px solid var(--dsh-usage-chart-grid);content:'';inset:50% 0 auto;position:absolute}
.dsh-usage-chart-button{align-items:end;background:none;border:0;cursor:default;display:flex;flex:1;justify-content:center;min-width:0;padding:0;position:relative}
.dsh-usage-chart-bar{animation:dsh-usage-grow .32s cubic-bezier(.22,1,.36,1) backwards;border-radius:2px 2px 0 0;display:flex;flex-direction:column;max-width:36px;overflow:hidden;transform-origin:bottom;transition:height .32s cubic-bezier(.22,1,.36,1);width:72%}
.dsh-usage-chart-bar>span{flex-basis:0;min-height:0;transition:flex-grow .32s cubic-bezier(.22,1,.36,1)}
@keyframes dsh-usage-grow{from{transform:scaleY(0)}}
.dsh-usage-color-hit{background:var(--dsw-static-blue-300,var(--dsw-alias-chart-messages))}
.dsh-usage-color-miss{background:var(--dsw-static-blue-400,var(--dsw-alias-chart-messages))}
.dsh-usage-color-out{background:var(--dsw-static-blue-600,var(--dsw-alias-chart-messages))}
.dsh-usage-chart-label{line-height:16px;pointer-events:none;position:absolute;top:calc(100% + 6px);white-space:nowrap}
.dsh-usage-chart-guide,.dsh-usage-chart-tip{opacity:0;pointer-events:none;position:absolute;transition:opacity .12s ease,transform .16s ease}
.dsh-usage-chart-guide{background:repeating-linear-gradient(var(--dsh-usage-chart-grid) 0 4px,transparent 4px 6px);inset-block:2px 1px;left:var(--dsh-usage-cursor);width:1px}
.dsh-usage-chart-tip{background:var(--dsw-alias-bg-layer-1);border-radius:24px;box-shadow:0 0 0 .5px var(--dsw-alias-border-l2),0 12px 32px rgba(0,0,0,9%);color:var(--dsw-alias-label-primary);font-size:14px;left:min(calc(var(--dsh-usage-cursor) + 8px),calc(100% - var(--dsh-usage-tip-width)));line-height:24px;padding:14px 24px;top:50%;transform:translateY(4px) scale(.98);translate:0 -50%;white-space:nowrap;width:var(--dsh-usage-tip-width)}
.dsh-usage-chart-plot[data-side=left] .dsh-usage-chart-tip{left:max(-38px,calc(var(--dsh-usage-cursor) - var(--dsh-usage-tip-width) - 8px))}
.dsh-usage-chart-plot.active .dsh-usage-chart-guide{opacity:1;transition:left .09s ease-out,opacity .1s}
.dsh-usage-chart-plot.active .dsh-usage-chart-tip{opacity:1;transform:none;transition:left .16s cubic-bezier(.22,1,.36,1),opacity .12s,transform .16s ease-out}
.dsh-usage-tip-head,.dsh-usage-tip-row{align-items:center;display:flex;justify-content:space-between}
.dsh-usage-tip-head{font-size:16px;font-weight:500;margin-bottom:4px}
.dsh-usage-tip-label{min-width:0;white-space:normal;align-items:center;color:var(--dsw-alias-label-tertiary);display:inline-flex;gap:8px}
.dsh-usage-swatch{flex:none;border-radius:2px;height:12px;width:12px}
.dsh-usage-distribution-card{padding:20px 24px 22px}
.dsh-usage-distribution-head{align-items:center;display:flex;flex-wrap:wrap;gap:10px 16px;justify-content:space-between}
.dsh-usage-distribution-title{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:20px;margin:0}
.dsh-usage-distribution-controls{align-items:center;display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.dsh-usage-distribution-body{align-items:center;display:grid;gap:20px;grid-template-columns:180px minmax(0,1fr);margin-top:16px}
.dsh-usage-pie{align-items:center;display:flex;flex-direction:column;gap:4px;width:180px}
.dsh-usage-pie svg{display:block;height:180px;overflow:visible;width:180px}
.dsh-usage-pie-slice{cursor:pointer;fill:var(--dsh-usage-distribution-color);stroke:var(--dsw-alias-bg-layer-2);stroke-width:1.5px;transform-origin:90px 90px;transition:d .32s cubic-bezier(.22,1,.36,1),opacity .16s ease,transform .16s ease}
.dsh-usage-pie-slice.is-full{stroke:none}
.dsh-usage-pie-slice.is-active{transform:scale(1.025)}
.dsh-usage-pie-slice.is-dim{opacity:.3}
.dsh-usage-pie-slice:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-chart-messages));outline-offset:2px}
.dsh-usage-pie-caption{align-items:baseline;display:flex;gap:6px;justify-content:center;max-width:180px;min-height:20px;white-space:nowrap}
.dsh-usage-pie-caption span{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;max-width:110px;overflow:hidden;text-overflow:ellipsis}
.dsh-usage-pie-caption strong{font-size:13px;font-variant-numeric:tabular-nums;font-weight:500;line-height:18px}
.dsh-usage-distribution-legend{column-gap:8px;display:grid;grid-template-columns:minmax(0,1fr) max-content max-content;min-width:0;row-gap:2px}
.dsh-usage-legend-row{align-items:center;background:transparent;border:0;border-radius:8px;color:var(--dsw-alias-label-primary);column-gap:8px;display:grid;font-size:12px;grid-column:1/-1;grid-template-columns:subgrid;line-height:20px;padding:5px 8px;text-align:left;width:100%}
@media(hover:hover){.dsh-usage-legend-row:hover,.dsh-usage-legend-row.is-active{background:var(--dsw-alias-interactive-bg-hover)}}
.dsh-usage-legend-row.is-active{background:var(--dsw-alias-interactive-bg-hover)}
.dsh-usage-legend-name{align-items:center;display:flex;gap:6px;min-width:0}
.dsh-usage-legend-name-text{color:color-mix(in srgb,var(--dsh-usage-distribution-color) 58%,var(--dsw-alias-label-primary));flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dsh-usage-legend-share,.dsh-usage-legend-value{font-variant-numeric:tabular-nums;text-align:right;white-space:nowrap}
.dsh-usage-legend-value{color:var(--dsw-alias-label-tertiary)}
.dsh-usage-distribution-color-0{--dsh-usage-distribution-color:var(--dsw-static-blue-500)}
.dsh-usage-distribution-color-1{--dsh-usage-distribution-color:var(--dsw-static-violet-400)}
.dsh-usage-distribution-color-2{--dsh-usage-distribution-color:var(--dsw-static-green-400)}
.dsh-usage-distribution-color-3{--dsh-usage-distribution-color:var(--dsw-static-amber-400)}
.dsh-usage-distribution-color-4{--dsh-usage-distribution-color:var(--dsw-alias-label-tertiary)}
@container (max-width:480px){.dsh-usage-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.dsh-usage-metric:nth-child(2){border-right:0}.dsh-usage-metric:nth-child(-n+2){border-bottom:.5px solid var(--dsw-alias-border-l2)}.dsh-usage-overview-range{align-items:flex-start;flex-wrap:wrap}.dsh-usage-toolbar-right{margin-left:auto}.dsh-usage-distribution-body{grid-template-columns:1fr;justify-items:center}.dsh-usage-distribution-legend{width:100%}.dsh-usage-distribution-head{align-items:flex-start}}
@container (max-width:360px){.dsh-usage-chart-wrap{font-size:11px}.dsh-usage-chart-tip{border-radius:16px;font-size:12px;line-height:21px;padding:12px}.dsh-usage-tip-head{font-size:14px}.dsh-usage-tip-label{gap:5px}.dsh-usage-trend-card{padding-inline:14px 20px}.dsh-usage-pie{width:150px}.dsh-usage-pie svg{height:150px;width:150px}}
@media (prefers-reduced-motion:reduce){.dsh-usage-chart-bar{animation:none!important}.dsh-usage-chart-bar,.dsh-usage-chart-bar>span,.dsh-usage-chart-guide,.dsh-usage-chart-tip,.dsh-usage-pie-slice,.dsh-usage-legend-row{transition:none!important}.dsh-usage-refresh,.dsh-usage-range-control button{transition:none!important}}
`
