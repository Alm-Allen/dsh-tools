import type { UserConfig } from 'tsdown'

const packageId = '@alm-allen/dsh-tools'
const clientExternals = [
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client',
  '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-runtime/client',
]

const host: UserConfig = {
  name: packageId,
  entry: { index: 'src/index.ts', 'git-bash-launcher': 'src/host/git-bash-launcher.js' },
  outDir: 'lib', format: ['esm'], fixedExtension: false, platform: 'node', target: 'es2024', dts: false, clean: false,
  deps: { neverBundle: ['@deepseek-ai/cordis', '@deepseek-ai/dsh-host-webserver', '@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-llm/message', '@deepseek-ai/dsh-scope', '@deepseek-ai/dsh-session', '@deepseek-ai/dsh-session-store', '@deepseek-ai/dsh-shell', '@deepseek-ai/dsh-subprocess', '@deepseek-ai/dsh-timeout', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-util-values', '@deepseek-ai/schemastery', 'sqlite-vec', 'zod'] },
}

const client: UserConfig = {
  name: `${packageId}/client`,
  entry: { client: 'src/client/index.tsx' },
  outDir: 'lib', format: 'cjs', platform: 'browser', target: 'es2022', dts: false, sourcemap: true, clean: false,
  deps: { neverBundle: clientExternals, alwaysBundle: (id: string) => clientExternals.includes(id) ? undefined : true },
  define: { 'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'), 'import.meta.env.MODE': JSON.stringify(process.env.NODE_ENV ?? 'production'), 'import.meta.env': JSON.stringify({ MODE: process.env.NODE_ENV ?? 'production' }) },
  outputOptions: { entryFileNames: 'client.js', banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageId)}, factory: (require) => {`, footer: 'return module.exports; } });', intro: 'var module = { exports: {} }; var exports = module.exports;' },
}

export default [host, client]
