'use client'
import { useEffect, useRef, useState } from 'react'

interface Options {
  target: number; duration?: number; decimals?: number
  prefix?: string; suffix?: string; trigger: boolean
}

export function useCountUp({ target, duration = 1400, decimals = 0, prefix = '', suffix = '', trigger }: Options) {
  const [display, setDisplay] = useState(`${prefix}${(0).toFixed(decimals)}${suffix}`)
  const rafRef = useRef<number>(0)

  useEffect(() => {
    if (!trigger) return
    const t0 = performance.now()
    function tick(t: number) {
      const p = Math.min((t - t0) / duration, 1)
      const eased = 1 - Math.pow(1 - p, 4)
      setDisplay(`${prefix}${(target * eased).toFixed(decimals)}${suffix}`)
      if (p < 1) rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [trigger, target, duration, decimals, prefix, suffix])

  return display
}
