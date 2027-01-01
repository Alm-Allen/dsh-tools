export const MCP_MANAGEMENT_CSS = `
.dsh-mcp-root{color:var(--dsw-alias-label-primary);container-type:inline-size;display:flex;flex-direction:column;gap:18px;min-width:0;width:100%}
.dsh-mcp-root *,.dsh-mcp-root *::before,.dsh-mcp-root *::after{box-sizing:border-box}
:where(.dsh-mcp-root) :where(button,input,select,textarea){color:inherit;font:inherit}
.dsh-mcp-root button{cursor:pointer}
.dsh-mcp-root button:disabled{cursor:default;opacity:.55}
.dsh-mcp-head{align-items:flex-start;display:flex;gap:12px;justify-content:space-between}
.dsh-mcp-title{font-size:20px;font-weight:500;line-height:28px;margin:0}
.dsh-mcp-intro{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;margin:4px 0 0}
.dsh-mcp-toolbar{align-items:center;display:flex;flex:none;gap:8px}
.dsh-mcp-button{align-items:center;background:transparent;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-secondary);display:inline-flex;font-size:12px;height:28px;padding:0 10px;white-space:nowrap}
.dsh-mcp-button.primary{background:var(--dsw-alias-brand-primary,var(--dsw-alias-chart-messages));border-color:transparent;color:var(--dsw-alias-label-on-brand,#fff)}
@media(hover:hover){.dsh-mcp-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}}
.dsh-mcp-notice{border-radius:var(--dsw-radius-md);font-size:12px;line-height:18px;margin:0;padding:8px 12px}
.dsh-mcp-notice.ok{background:var(--dsw-alias-state-success-tertiary,var(--dsw-alias-bg-module-platform));color:var(--dsw-alias-state-success-primary)}
.dsh-mcp-notice.error{background:var(--dsw-alias-state-error-tertiary,var(--dsw-alias-bg-module-platform));color:var(--dsw-alias-state-error-primary)}
.dsh-mcp-summary{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dsh-mcp-list{display:flex;flex-direction:column;gap:8px;list-style:none;margin:0;padding:0}
.dsh-mcp-row{align-items:flex-start;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl);display:flex;gap:12px;justify-content:space-between;min-width:0;padding:14px 16px}
.dsh-mcp-row-main{display:flex;flex-direction:column;gap:3px;min-width:0}
.dsh-mcp-row-title{align-items:center;display:flex;flex-wrap:wrap;gap:6px;min-width:0}
.dsh-mcp-name{font-size:14px;font-weight:500;line-height:22px}
.dsh-mcp-tag{background:var(--dsw-alias-bg-module-platform);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:18px;padding:0 5px}
.dsh-mcp-meta{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dsh-mcp-status{align-items:center;display:flex;font-size:12px;gap:6px;line-height:18px}
.dsh-mcp-dot{border-radius:50%;display:inline-block;flex:none;height:7px;width:7px}
.dsh-mcp-status.ok .dsh-mcp-dot{background:var(--dsw-alias-state-success-primary,var(--dsw-static-green-400))}
.dsh-mcp-status.warn .dsh-mcp-dot{background:var(--dsw-static-amber-400)}
.dsh-mcp-status.error .dsh-mcp-dot{background:var(--dsw-alias-state-error-primary)}
.dsh-mcp-status.muted .dsh-mcp-dot{background:var(--dsw-alias-label-tertiary)}
.dsh-mcp-status.ok{color:var(--dsw-alias-state-success-primary)}
.dsh-mcp-status.error{color:var(--dsw-alias-state-error-primary)}
.dsh-mcp-status.warn{color:var(--dsw-alias-label-secondary)}
.dsh-mcp-status.muted{color:var(--dsw-alias-label-tertiary)}
.dsh-mcp-actions{align-items:center;display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.dsh-mcp-state{align-items:center;background:var(--dsw-alias-bg-module-platform);border-radius:var(--dsw-radius-xl);color:var(--dsw-alias-label-tertiary);display:flex;flex-direction:column;font-size:13px;gap:8px;line-height:20px;min-height:160px;padding:32px 16px;text-align:center}
.dsh-mcp-state strong{color:var(--dsw-alias-label-primary);font-weight:500}
.dsh-mcp-form{background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl);padding:16px}
.dsh-mcp-form h3{font-size:14px;font-weight:500;line-height:22px;margin:0 0 10px}
.dsh-mcp-fields{display:grid;gap:10px;grid-template-columns:repeat(2,minmax(0,1fr))}
.dsh-mcp-field{display:flex;flex-direction:column;gap:4px;font-size:12px;line-height:18px;min-width:0}
.dsh-mcp-field.wide{grid-column:1/-1}
.dsh-mcp-field input,.dsh-mcp-field select,.dsh-mcp-field textarea{background:var(--dsw-alias-bg-module-platform);border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);min-height:30px;padding:4px 8px}
.dsh-mcp-field textarea{min-height:70px;resize:vertical}
.dsh-mcp-hint{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px}
.dsh-mcp-form-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:12px}
.dsh-mcp-confirm{align-items:center;display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.dsh-mcp-confirm span{color:var(--dsw-alias-state-error-primary);font-size:12px}
@container (max-width:520px){.dsh-mcp-head{flex-direction:column}.dsh-mcp-toolbar{flex-wrap:wrap}.dsh-mcp-row{flex-direction:column}.dsh-mcp-actions{justify-content:flex-start}.dsh-mcp-fields{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){.dsh-mcp-root *{transition:none!important}}
`
