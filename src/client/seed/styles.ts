import { installPluginStyle } from '../common/plugin-style.ts'
const CSS = `
.dsh-tools-seed-row{align-items:center;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);display:flex;font-size:13px;gap:16px;justify-content:space-between;line-height:20px;min-height:34px;padding:0 8px;position:relative}
.dsh-tools-seed-row[data-unavailable=true]{opacity:.6}
.dsh-tools-seed-label{align-items:center;display:inline-flex;gap:6px;min-width:0}
.dsh-tools-seed-info{align-items:center;background:transparent;border:0;color:var(--dsw-alias-label-tertiary);cursor:pointer;display:inline-flex;padding:0}
.dsh-tools-seed-status{color:var(--dsw-alias-label-tertiary);font-size:11px;margin-left:4px}
.dsh-tools-seed-switch{background:var(--dsw-alias-border-l3);border:0;border-radius:999px;box-sizing:border-box;cursor:pointer;flex:none;height:20px;padding:2px;position:relative;transition:background .1s ease;width:36px}
.dsh-tools-seed-switch::after{background:var(--dsw-alias-switch-thumb);border-radius:50%;content:'';display:block;height:16px;transition:transform 120ms ease;width:16px}
.dsh-tools-seed-switch[aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.dsh-tools-seed-switch[aria-checked=true]::after{background:var(--dsw-alias-label-primary-foreground);transform:translateX(16px)}
.dsh-tools-seed-switch:disabled{cursor:default;opacity:.5}
.dsh-tools-seed-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
`
export function installSeedStyles(): () => void { return installPluginStyle('seed', CSS) }
