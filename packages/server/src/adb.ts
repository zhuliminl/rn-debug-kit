import { execFile } from 'node:child_process'

/**
 * Keeps `adb reverse tcp:<port> tcp:<port>` in place for every connected Android
 * device, so an app whose bundle comes from `localhost:8081` (USB + adb reverse)
 * can also reach the debug server on localhost. Silently does nothing without adb.
 */
export function keepAdbReverse(port: number, intervalMs = 5_000): () => void {
  const done = new Set<string>()
  let stopped = false

  const tick = () => {
    execFile('adb', ['devices'], { timeout: 4_000 }, (error, stdout) => {
      if (stopped || error) return
      const serials = stdout
        .split('\n')
        .slice(1)
        .map((line) => line.trim().split(/\s+/))
        .filter(([serial, state]) => serial && state === 'device')
        .map(([serial]) => serial)
      for (const serial of [...done]) if (!serials.includes(serial)) done.delete(serial)
      for (const serial of serials) {
        if (done.has(serial)) continue
        execFile('adb', ['-s', serial, 'reverse', `tcp:${port}`, `tcp:${port}`], { timeout: 4_000 }, (err) => {
          if (!err) done.add(serial)
        })
      }
    })
  }

  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}
