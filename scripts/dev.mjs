import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Eventos de arquivo e descoberta de imports podem falhar no filesystem do editor.
// Polling é só para dev; CHOKIDAR_USEPOLLING=0 mantém a observação nativa.
const child = spawn(process.execPath, [
  fileURLToPath(import.meta.resolve('tsx/cli')),
  'watch', '--include', 'app/**/*.ts', '--include', 'app/**/*.json', 'app/server.ts', ...process.argv.slice(2),
], {
  stdio: 'inherit',
  env: {
    ...process.env,
    CHOKIDAR_USEPOLLING: process.env.CHOKIDAR_USEPOLLING ?? '1',
    CHOKIDAR_INTERVAL: process.env.CHOKIDAR_INTERVAL ?? '300',
  },
})
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
