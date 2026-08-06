'use client'
import { useState, useRef, useEffect, useMemo, useCallback } from 'react'
import confetti from 'canvas-confetti'
import { fmt, fmtDollar } from './data'
import { useCountUp } from './useCountUp'
import { useInView } from './useInView'

/* ── types ───────────────────────────────────────────────────────────────── */
interface LBClient {
  id: string; name: string; loc: string
  open: number; ctr: number; views: number; netNew: number
  socialViews: number; followers: number
  rev: number; spend: number; roas: number; dp: number
  o30: number; o60: number; o90: number
  col: string; score: number
}
interface SubjectLine { t: string; open: number; ctr: number; theme: string }
interface ThemeStat { name: string; open: number; ctr: number; sends: number }

/* ── data hook ───────────────────────────────────────────────────────────── */
function useLeaderboardData() {
  const [clients, setClients] = useState<LBClient[]>([])
  const [subjectLines, setSubjectLines] = useState<SubjectLine[]>([])
  const [themes, setThemes] = useState<ThemeStat[]>([])
  const [topCoupons, setTopCoupons] = useState<TopCoupon[]>([])
  const [latestMonth, setLatestMonth] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    fetch('/api/v1/leaderboard', { headers: { 'X-Dashboard-Session': '1' } })
      .then(r => r.json())
      .then(d => {
        setClients(d.clients ?? [])
        setSubjectLines(d.subjectLines ?? [])
        setThemes(d.themes ?? [])
        setTopCoupons(d.topCoupons ?? [])
        setLatestMonth(d.latestMonth ?? null)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  return { clients, subjectLines, themes, topCoupons, latestMonth, loading }
}

/* Callback-ref based scroll trigger — works even when element is conditionally rendered.
   The observer is created the instant the DOM element mounts, not on component mount. */
function useScrollTrigger(threshold = 0.15) {
  const [triggered, setTriggered] = useState(false)
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || triggered) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setTriggered(true)
          observer.disconnect()
        }
      },
      { threshold }
    )
    observer.observe(el)
  }, [triggered, threshold])
  return { ref, triggered }
}

/* Fires two party-popper sprays from the bottom corners, arcing up to the winner card */
function firePoppers() {
  const colors = ['#C9A227', '#F0B429', '#7C5CE0', '#1E9E51', '#2563EB', '#D9486C', '#30B0C7', '#FFD60A']
  const shared = { particleCount: 140, spread: 60, startVelocity: 78, gravity: 0.5, colors, ticks: 380, scalar: 1.1 }

  // first volley — tight arc toward center
  confetti({ ...shared, angle: 62,  origin: { x: 0,    y: 1 } })
  confetti({ ...shared, angle: 118, origin: { x: 1,    y: 1 } })

  // second volley — slightly wider, small delay
  setTimeout(() => {
    confetti({ ...shared, particleCount: 100, angle: 68,  spread: 50, startVelocity: 68, origin: { x: 0.04, y: 1 } })
    confetti({ ...shared, particleCount: 100, angle: 112, spread: 50, startVelocity: 68, origin: { x: 0.96, y: 1 } })
  }, 220)
}

const CARD_BG     = ['linear-gradient(150deg,#1D1D1F 0%,#3A3A3E 100%)', '#F5F5F7', '#F5F5F7']
const SCORE_COLOR = ['#C9A227', '#1D1D1F', '#1D1D1F']
const RANK_COLOR  = ['#C9A227', '#8E8E93', '#C77B43']
const MEDALS      = ['🥇', '🥈', '🥉']
const PLACE_LABELS= ['1st Place', '2nd Place', '3rd Place']

type EmailTabId = 'open' | 'ctr' | 'sub' | 'theme' | 'promo'
type TopCoupon = { code: string; uses: number; revenue: number; clients: number }

// Sub-leaderboards are derived from the live `clients` data inside the
// component (see the derived consts after the data hook). Email "themes" had
// no data source in the platform, so that sub-tab is hidden.
const RING_COLORS   = ['#C9A227', '#7C5CE0', '#2563EB']
const CIRCUMFERENCE = 2 * Math.PI * 36

const CONFETTI_COLORS = ['#C9A227','#F0B429','#7C5CE0','#1E9E51','#2563EB','#D9486C','#30B0C7','#FFD60A','#FF6B6B','#E8C75A']

/* Inject keyframes into document.head — reliable in Next.js App Router */
function useAnimStyles() {
  useEffect(() => {
    const id = 'lb-anim-styles'
    if (document.getElementById(id)) return
    const s = document.createElement('style')
    s.id = id
    s.textContent = `
      @keyframes lb-pop {
        0%   { transform: translateY(-10px) scale(.45) rotate(0deg); opacity:0; }
        12%  { opacity:1; }
        35%  { transform: translateY(0) scale(1.08) rotate(20deg); }
        100% { transform: translateY(84px) scale(.92) rotate(220deg); opacity:0; }
      }
      @keyframes lb-pop-soft {
        0%   { transform: translateY(-6px) scale(.5) rotate(0deg); opacity:0; }
        15%  { opacity:1; }
        40%  { transform: translateY(0) scale(1.05) rotate(16deg); }
        100% { transform: translateY(72px) scale(.96) rotate(180deg); opacity:0; }
      }
      @keyframes lb-burst {
        0%   { transform: rotate(var(--ba,0deg)) translateX(0) scale(0); opacity:0; }
        45%  { opacity:1; transform: rotate(var(--ba,0deg)) translateX(40px) scale(1.1); }
        100% { transform: rotate(var(--ba,0deg)) translateX(70px) scale(.7); opacity:0; }
      }
      @keyframes lb-pulse-blue {
        0%,100% { box-shadow: 0 0 0 0 rgba(0,113,227,0), 0 2px 8px rgba(0,0,0,.06); }
        50%     { box-shadow: 0 0 0 7px rgba(0,113,227,.18), 0 2px 8px rgba(0,0,0,.06); }
      }
      @keyframes lb-sparkle {
        0%,100% { opacity:0; transform:scale(0) rotate(0deg); }
        50%     { opacity:1; transform:scale(1) rotate(180deg); }
      }
      @keyframes lb-bob {
        0%,100% { transform:translateY(0); }
        50%     { transform:translateY(-8px); }
      }
      @keyframes lb-drift {
        0%,100% { transform: translate3d(0, 0, 0) rotate(0deg); }
        25%     { transform: translate3d(var(--dx1, 10px), var(--dy1, -8px), 0) rotate(1.5deg); }
        50%     { transform: translate3d(var(--dx2, -8px), var(--dy2, 10px), 0) rotate(-1deg); }
        75%     { transform: translate3d(var(--dx3, 6px), var(--dy3, -5px), 0) rotate(1deg); }
      }
      @keyframes lb-logo-drift {
        0%,100% { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); }
        50%     { transform: translate3d(var(--dx, 12px), var(--dy, -10px), 0) rotate(var(--rot, 0deg)) scale(1.02); }
      }
      @keyframes lb-gold-sweep {
        0%   { background-position: -300% center; }
        100% { background-position:  300% center; }
      }
    `
    document.head.appendChild(s)
    return () => { document.getElementById(id)?.remove() }
  }, [])
}

/* Confetti — sparse burst pieces for a quick celebratory pop */
function Confetti({ triggered, count = 14 }: { triggered: boolean; count?: number }) {
  const pieces = useMemo(() =>
    Array.from({ length: count }, (_, i) => ({
      id: i,
      left: `${8 + ((i * 13) % 84)}%`,
      top: `${10 + ((i * 17) % 38)}%`,
      delay: `${(i % 6) * 0.08}s`,
      dur: 1.7 + (i % 5) * 0.18,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      w: 8 + (i % 5) * 3,
      h: i % 3 === 0 ? 10 + (i % 3) * 2 : 5 + (i % 4) * 2,
      isCircle: i % 5 === 0,
      rot: (i * 71) % 360,
    })), [count])

  if (!triggered) return null
  return (
    <div style={{ position:'absolute', top:0, left:0, width:'100%', height:'100%', pointerEvents:'none', overflow:'hidden', zIndex:10 }}>
      {pieces.map(p => (
        <div key={p.id} style={{
          position:'absolute', top:p.top, left:p.left,
          width:p.w, height:p.isCircle ? p.w : p.h,
          borderRadius: p.isCircle ? '50%' : '4px',
          background: p.color,
          animation: `lb-pop ${p.dur}s ${p.delay} cubic-bezier(.2,.9,.2,1) forwards`,
          transform: `rotate(${p.rot}deg)`,
          willChange: 'transform, opacity',
        }} />
      ))}
    </div>
  )
}

/* Star burst radiating out from center of a row on click */
function StarBurst({ triggered }: { triggered: boolean }) {
  if (!triggered) return null
  return (
    <div style={{ position:'absolute', top:'50%', left:'10%', transform:'translate(-50%,-50%)', pointerEvents:'none', zIndex:5, width:0, height:0 }}>
      {Array.from({ length: 10 }, (_, i) => (
        <div key={i} style={{
          position:'absolute', width:10, height:10, borderRadius:'50%',
          background: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
          animation: `lb-burst .7s ${i * 0.05}s ease-out forwards`,
          '--ba': `${i * 36}deg`,
        } as React.CSSProperties} />
      ))}
    </div>
  )
}

/* Continuous sparkle dots decorating section headers */
function SectionSparkles({ color = '#C9A227' }: { color?: string }) {
  return (
    <div style={{ position:'absolute', top:0, right:0, width:200, height:80, pointerEvents:'none', overflow:'hidden', zIndex:1 }}>
      {[0,1,2,3,4].map(i => (
        <div key={i} style={{
          position:'absolute',
          right: `${10 + i * 35}px`,
          top: `${8 + (i % 3) * 20}px`,
          width: 6 + (i % 3) * 4,
          height: 6 + (i % 3) * 4,
          borderRadius:'50%',
          background: color,
          animation: `lb-sparkle ${1.8 + i * 0.4}s ${i * 0.35}s ease-in-out infinite`,
        }} />
      ))}
    </div>
  )
}

function InstagramGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <defs>
        <linearGradient id="ig-gradient" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F58529" />
          <stop offset="35%" stopColor="#DD2A7B" />
          <stop offset="70%" stopColor="#8134AF" />
          <stop offset="100%" stopColor="#515BD4" />
        </linearGradient>
      </defs>
      <rect x="3.5" y="3.5" width="17" height="17" rx="5" fill="none" stroke="url(#ig-gradient)" strokeWidth="2.1" />
      <circle cx="12" cy="12" r="4" fill="none" stroke="url(#ig-gradient)" strokeWidth="2" />
      <circle cx="17.2" cy="6.9" r="1.2" fill="url(#ig-gradient)" />
    </svg>
  )
}

function FacebookGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <path
        d="M14.5 8.2h2V5.1h-2.5c-2.7 0-4.4 1.7-4.4 4.4v1.8H7.6v3.2h2V19h3.3v-4.5h2.4l.5-3.2h-2.9v-1.4c0-.9.4-1.7 1.6-1.7Z"
        fill="#1877F2"
      />
    </svg>
  )
}

function TikTokGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true">
      <path d="M14.2 4.3c.7 1.8 1.9 3 3.8 3.2v2.8c-1.2 0-2.4-.3-3.4-.8v5.4c0 3-2.4 5.4-5.4 5.4S3.8 18 3.8 15s2.4-5.4 5.4-5.4c.3 0 .6 0 .9.1v2.9c-.3-.1-.6-.2-.9-.2-1.4 0-2.6 1.2-2.6 2.6s1.2 2.6 2.6 2.6 2.6-1.2 2.6-2.6V4.3h2.4Z" fill="#111111"/>
      <path d="M14.8 4.6c.7 1.1 1.8 1.9 3.2 2.2v2.4c-1.4-.1-2.7-.5-3.9-1.1v7.1c0 2.8-2.2 5-5 5-1.6 0-3-.7-3.9-1.8.9.6 2 .9 3.1.9 2.8 0 5-2.2 5-5V4.6h1.5Z" fill="#25F4EE" opacity=".9"/>
      <path d="M14.2 4.3c.7 1.8 1.9 3 3.8 3.2v2.8c-1.2 0-2.4-.3-3.4-.8v5.4c0 3-2.4 5.4-5.4 5.4S3.8 18 3.8 15s2.4-5.4 5.4-5.4c.3 0 .6 0 .9.1v2.9c-.3-.1-.6-.2-.9-.2-1.4 0-2.6 1.2-2.6 2.6s1.2 2.6 2.6 2.6 2.6-1.2 2.6-2.6V4.3h2.4Z" fill="#FF004F" opacity=".78" transform="translate(.9 .7)"/>
    </svg>
  )
}

function SocialLogoBadge({ platform, left, top, size, delay, duration, dx, dy, rot }: {
  platform: 'instagram' | 'facebook' | 'tiktok'
  left: string
  top: string
  size: number
  delay: string
  duration: string
  dx: string
  dy: string
  rot: string
}) {
  return (
    <div
      style={{
        position: 'absolute',
        left,
        top,
        width: size,
        height: size,
        borderRadius: 18,
        background: 'rgba(255,255,255,.9)',
        boxShadow: '0 10px 34px rgba(0,0,0,.08)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        animation: `lb-logo-drift ${duration} ease-in-out ${delay} infinite`,
        ['--dx' as string]: dx,
        ['--dy' as string]: dy,
        ['--rot' as string]: rot,
      } as React.CSSProperties}
    >
      {platform === 'instagram' && <InstagramGlyph />}
      {platform === 'facebook' && <FacebookGlyph />}
      {platform === 'tiktok' && <TikTokGlyph />}
    </div>
  )
}

function FloatingBubbleField({ triggered, data }: { triggered: boolean; data: { id: string; name: string; views: number; col: string }[] }) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [mouse, setMouse] = useState<{ x: number; y: number } | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)

  const bubbles = useMemo(() => data.slice(0, 7).map((bubble, index) => {
    const layout = [
      { left: '18%', top: '18%', lx: 18, ly: 18 },
      { left: '36%', top: '26%', lx: 36, ly: 26 },
      { left: '53%', top: '21%', lx: 53, ly: 21 },
      { left: '67%', top: '28%', lx: 67, ly: 28 },
      { left: '79%', top: '24%', lx: 79, ly: 24 },
      { left: '45%', top: '55%', lx: 45, ly: 55 },
      { left: '60%', top: '62%', lx: 60, ly: 62 },
    ][index]

    const size = Math.round(86 + (bubble.views / (data[0]?.views || 1)) * 126)

    return {
      ...bubble,
      size,
      ...layout,
      delay: `${index * 0.55}s`,
      duration: `${10 + index * 0.8}s`,
      dx1: `${8 + index}px`,
      dy1: `${-6 - (index % 3) * 2}px`,
      dx2: `${-6 - (index % 2) * 3}px`,
      dy2: `${8 + (index % 4) * 2}px`,
      dx3: `${5 + (index % 5)}px`,
      dy3: `${-4 - (index % 3)}px`,
    }
  }), [data])

  const logos = [
    { platform: 'instagram' as const, left: '14%', top: '52%', size: 70, delay: '-1.8s', duration: '11s', dx: '14px', dy: '-10px', rot: '2deg' },
    { platform: 'facebook' as const, left: '45%', top: '14%', size: 70, delay: '-3.1s', duration: '13s', dx: '-10px', dy: '12px', rot: '-2deg' },
    { platform: 'tiktok' as const, left: '73%', top: '58%', size: 72, delay: '-2.4s', duration: '12s', dx: '12px', dy: '-8px', rot: '3deg' },
  ]

  if (!triggered) return null

  return (
    <div
      ref={containerRef}
      onMouseMove={e => {
        const r = containerRef.current!.getBoundingClientRect()
        setMouse({ x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 })
      }}
      onMouseLeave={() => setMouse(null)}
      style={{ position: 'relative', width: '100%', maxWidth: 1120, height: 420, margin: '8px auto 0' }}
    >

      {bubbles.map((bubble) => {
        const isHovered = hoveredId === bubble.id
        let tx = 0, ty = 0
        if (mouse && !isHovered) {
          const dx = (bubble as any).lx - mouse.x
          const dy = (bubble as any).ly - mouse.y
          const dist = Math.sqrt(dx * dx + dy * dy)
          const maxDist = 28
          if (dist < maxDist && dist > 0) {
            const force = (1 - dist / maxDist) * 22
            tx = (dx / dist) * force
            ty = (dy / dist) * force
          }
        }
        return (
        <div
          key={bubble.id}
          style={{
            position: 'absolute',
            left: bubble.left,
            top: bubble.top,
            transform: `translate(${tx}%, ${ty}%)`,
            transition: mouse ? 'transform .18s ease-out' : 'transform .5s cubic-bezier(.22,1,.36,1)',
            animation: `lb-drift ${bubble.duration} ease-in-out ${bubble.delay} infinite`,
            ['--dx1' as string]: bubble.dx1,
            ['--dy1' as string]: bubble.dy1,
            ['--dx2' as string]: bubble.dx2,
            ['--dy2' as string]: bubble.dy2,
            ['--dx3' as string]: bubble.dx3,
            ['--dy3' as string]: bubble.dy3,
            zIndex: isHovered ? 10 : 1,
          } as React.CSSProperties}
        >
          <div
            onMouseEnter={() => setHoveredId(bubble.id)}
            onMouseLeave={() => setHoveredId(null)}
            style={{
              width: bubble.size,
              height: bubble.size,
              borderRadius: '50%',
              background: bubble.col,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              textAlign: 'center',
              boxShadow: isHovered ? `0 28px 56px rgba(0,0,0,.18)` : '0 18px 38px rgba(0,0,0,.07)',
              transform: isHovered ? 'scale(1.18)' : 'scale(1)',
              transition: 'transform .3s cubic-bezier(.22,1,.36,1), box-shadow .3s',
              cursor: 'pointer',
            }}
          >
            <div style={{ fontWeight: 800, fontSize: Math.max(12, bubble.size * 0.18), letterSpacing: -.4 }}>{bubble.id}</div>
            <div style={{ fontWeight: 600, opacity: .9, fontSize: Math.max(10, bubble.size * 0.12) }}>{fmt(bubble.views)}</div>
          </div>
        </div>
        )
      })}

      {logos.map((logo) => (
        <SocialLogoBadge key={logo.platform} {...logo} />
      ))}
    </div>
  )
}

function StatItem({ target, decimals = 0, prefix = '', suffix = '', label }: {
  target: number; decimals?: number; prefix?: string; suffix?: string; label: string
}) {
  const { ref, inView } = useInView(0.1)
  const display = useCountUp({ target, decimals, prefix, suffix, trigger: inView })
  return (
    <div ref={ref} style={{ textAlign: 'center' }}>
      <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: -1.5, lineHeight: 1, color: '#1A1A1E' }}>{display}</div>
      <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: 1.2, textTransform: 'uppercase', color: '#A8A8AD', marginTop: 5 }}>{label}</div>
    </div>
  )
}

function PodiumCard({ client, index, triggered }: { client: LBClient; index: number; triggered: boolean }) {
  const { ref, inView } = useInView()
  const score = useCountUp({ target: client.score, trigger: inView })
  const isWinner = index === 0

  const RANK_LABELS  = ['FIRST PLACE', 'SECOND PLACE', 'THIRD PLACE']
  const MEDAL_EMOJIS = ['🥇', '🥈', '🥉']
  const MEDAL_COLORS = ['#FFD60A', '#8E8E93', '#C77B43']

  const bg         = isWinner ? '#1C1C1E'       : '#F5F5F7'
  const cardColor  = isWinner ? '#fff'           : '#1D1D1F'
  const locColor   = isWinner ? 'rgba(255,255,255,.45)' : '#6E6E73'
  const scoreColor = isWinner ? '#FFD60A'        : '#1D1D1F'
  const ptsColor   = isWinner ? 'rgba(255,255,255,.35)' : '#AEAEB2'
  const divColor   = isWinner ? 'rgba(255,255,255,.1)'  : 'rgba(0,0,0,.08)'
  const valColor   = isWinner ? '#fff'           : '#1D1D1F'
  const lblColor   = isWinner ? 'rgba(255,255,255,.4)'  : '#AEAEB2'

  return (
    <div ref={ref} style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      transform: isWinner ? 'translateY(-24px)' : 'translateY(0)',
      opacity: inView ? 1 : 0,
      transition: 'opacity .6s, transform .6s cubic-bezier(.22,1,.36,1)',
    }}>
      {/* Bobbing trophy above winner */}
      {isWinner && (
        <div style={{ fontSize: 36, marginBottom: 10, animation: 'lb-bob 2.4s ease-in-out infinite' }}>🏆</div>
      )}

      {/* Card */}
      <div
        onClick={isWinner ? firePoppers : undefined}
        onMouseMove={e => {
          const el = e.currentTarget
          const r  = el.getBoundingClientRect()
          const x  = e.clientX - r.left - r.width  / 2
          const y  = e.clientY - r.top  - r.height / 2
          const rx = -(y / (r.height / 2)) * 10
          const ry =  (x / (r.width  / 2)) * 10
          el.style.transform    = `perspective(900px) rotateX(${rx}deg) rotateY(${ry}deg) translateY(-4px)`
          el.style.boxShadow    = isWinner ? '0 32px 72px rgba(0,0,0,.4)' : '0 14px 40px rgba(0,0,0,.13)'
          el.style.transition   = 'box-shadow .15s'
        }}
        onMouseLeave={e => {
          const el = e.currentTarget
          el.style.transform    = 'perspective(900px) rotateX(0deg) rotateY(0deg) translateY(0)'
          el.style.boxShadow    = isWinner ? '0 20px 50px rgba(0,0,0,.28)' : '0 4px 20px rgba(0,0,0,.07)'
          el.style.transition   = 'transform .5s cubic-bezier(.22,1,.36,1), box-shadow .4s'
        }}
        style={{
          width: '100%', background: bg, borderRadius: 28,
          padding: '28px 26px 26px',
          cursor: isWinner ? 'pointer' : 'default',
          color: cardColor,
          transition: 'transform .5s cubic-bezier(.22,1,.36,1), box-shadow .4s',
          boxShadow: isWinner ? '0 20px 50px rgba(0,0,0,.28)' : '0 4px 20px rgba(0,0,0,.07)',
          willChange: 'transform',
          transformStyle: 'preserve-3d',
        }}
      >
        {/* Medal + rank */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 22 }}>
          <span style={{ fontSize: 26, lineHeight: 1 }}>{MEDAL_EMOJIS[index]}</span>
          <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: 2.5, textTransform: 'uppercase' as const, color: MEDAL_COLORS[index] }}>
            {RANK_LABELS[index]}
          </span>
        </div>

        {/* Name */}
        <div style={{ fontSize: 'clamp(20px,2.6vw,28px)', fontWeight: 800, letterSpacing: -.7, lineHeight: 1.1, marginBottom: 6 }}>
          {client.name}
        </div>

        {/* Location */}
        <div style={{ fontSize: 13.5, color: locColor, marginBottom: 28 }}>{client.loc}</div>

        {/* Score + pts inline */}
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 28 }}>
          <span style={{ fontSize: 'clamp(58px,7vw,80px)', fontWeight: 900, letterSpacing: -3, lineHeight: 1, color: scoreColor }}>{score}</span>
          <span style={{ fontSize: 16, fontWeight: 600, color: ptsColor }}>pts</span>
        </div>

        {/* Divider */}
        <div style={{ height: 1, background: divColor, marginBottom: 22 }} />

        {/* Stats */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          {[['ROAS', client.roas + 'x'], ['VISITS', fmt(client.views)], ['REVENUE', fmtDollar(client.rev)]].map(([lbl, val]) => (
            <div key={lbl}>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: -.3, color: valColor }}>{val}</div>
              <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 1.4, textTransform: 'uppercase' as const, color: lblColor, marginTop: 4 }}>{lbl}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Podium step bar */}
      <div style={{
        width: isWinner ? '72%' : '58%',
        height: isWinner ? 32 : 22,
        borderRadius: '0 0 14px 14px',
        background: index === 0 ? '#C9A227' : MEDAL_COLORS[index],
        opacity: .7,
        boxShadow: `0 8px 24px 4px ${index === 0 ? '#C9A22799' : MEDAL_COLORS[index] + '99'}`,
      }} />
    </div>
  )
}

function RaceRow({ client, index, triggered, maxScore }: { client: LBClient; index: number; triggered: boolean; maxScore: number }) {
  const [open, setOpen] = useState(false)
  const fillPct = Math.round(client.score / (maxScore || 1) * 100)
  const isFirst = index === 0
  const isTop3  = index < 3
  const score = useCountUp({ target: client.score, trigger: triggered })
  const RANK_COLORS = ['#C9A227', '#8E8E93', '#C77B43']

  return (
    <div
      onClick={() => setOpen(o => !o)}
      style={{
        position: 'relative', borderRadius: 14, overflow: 'hidden',
        background: isTop3 ? 'linear-gradient(135deg,#FFFDF5 0%,#FFF8E6 100%)' : '#F5F5F7',
        border: isTop3 ? `1.5px solid ${RANK_COLORS[index]}55` : '1.5px solid transparent',
        boxShadow: isTop3 ? `0 4px 24px ${RANK_COLORS[index]}33` : 'none',
        cursor: 'pointer', marginBottom: 10,
        transition: 'transform .25s, box-shadow .25s',
      }}
      onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = isTop3 ? `0 12px 36px ${RANK_COLORS[index]}44` : '0 8px 24px rgba(0,0,0,.1)' }}
      onMouseLeave={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = isTop3 ? `0 4px 24px ${RANK_COLORS[index]}33` : '' }}
    >
      {open && <StarBurst triggered={open} />}
      <div style={{ position: 'absolute', inset: 0, width: triggered ? `${fillPct}%` : '0%', borderRadius: 14, transition: 'width 1.3s cubic-bezier(.22,1,.36,1)', background: isTop3 ? `linear-gradient(90deg,${RANK_COLORS[index]}18,${RANK_COLORS[index]}28)` : 'rgba(0,0,0,.035)' }} />
      <div style={{ position: 'relative', display: 'grid', gridTemplateColumns: '44px 40px 1fr auto auto', gap: 14, alignItems: 'center', padding: '14px 20px' }}>
        <div style={{ fontSize: isFirst ? 22 : 19, lineHeight: 1 }}>{isTop3 ? ['🥇','🥈','🥉'][index] : `#${index + 1}`}</div>
        <div style={{ width: 38, height: 38, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: '#fff', background: client.col }}>{client.id}</div>
        <div>
          <div style={{ fontSize: isFirst ? 16 : 14.5, fontWeight: isFirst ? 700 : 600, letterSpacing: -.3 }}>{client.name} {isFirst ? '🏆' : ''}</div>
          <div style={{ fontSize: 11.5, color: '#6E6E73', marginTop: 1 }}>{client.loc}</div>
        </div>
        <div style={{ fontSize: 21, fontWeight: 800, letterSpacing: -1, color: isTop3 ? RANK_COLORS[index] : '#1D1D1F' }}>{score}</div>
        <div style={{ fontSize: 12, color: '#AEAEB2', transition: 'transform .3s', transform: open ? 'rotate(90deg)' : 'none', width: 16, textAlign: 'center' }}>›</div>
      </div>
      <div style={{ maxHeight: open ? 120 : 0, overflow: 'hidden', transition: 'max-height .45s cubic-bezier(.22,1,.36,1)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 8, padding: '4px 20px 18px' }}>
          {[['Revenue', fmtDollar(client.rev)], ['ROAS', client.roas + 'x'], ['Leads', fmt(client.netNew)], ['Spend', fmtDollar(client.spend)], ['Visits', fmt(client.views)]].map(([lbl, val]) => (
            <div key={lbl} style={{ background: 'rgba(255,255,255,.7)', borderRadius: 10, padding: '10px 12px' }}>
              <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: -.4 }}>{val}</div>
              <div style={{ fontSize: 9.5, fontWeight: 600, textTransform: 'uppercase', letterSpacing: .5, color: '#6E6E73', marginTop: 2 }}>{lbl}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function MetricCard({ client, metricKey, colorHex, rank, footText, triggered }: {
  client: { id: string; name: string; loc: string; open: number; ctr: number; col: string }
  metricKey: 'open' | 'ctr'; colorHex: string; rank: number; footText: string; triggered: boolean
}) {
  const val = metricKey === 'open' ? client.open : client.ctr
  const display = useCountUp({ target: val, decimals: 1, suffix: '%', trigger: triggered })
  return (
    <div style={{ background: '#fff', borderRadius: 20, padding: '28px 26px', position: 'relative', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', top: 18, right: 22, fontSize: 44, fontWeight: 900, letterSpacing: -2, color: 'rgba(0,0,0,.04)', lineHeight: 1 }}>{rank}</div>
      <div style={{ width: 44, height: 44, borderRadius: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#fff', background: client.col, marginBottom: 16 }}>{client.id}</div>
      <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: -.4, marginBottom: 2 }}>{client.name}</div>
      <div style={{ fontSize: 11, color: '#6E6E73', marginBottom: 18 }}>{client.loc}</div>
      <div style={{ fontSize: 46, fontWeight: 900, letterSpacing: -2.5, lineHeight: 1, color: colorHex }}>{display}</div>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: .8, textTransform: 'uppercase', color: '#AEAEB2', marginTop: 6 }}>
        {metricKey === 'open' ? 'open rate' : 'click-through'}
      </div>
      <div style={{ fontSize: 12.5, color: '#6E6E73', marginTop: 18, paddingTop: 14, borderTop: '1px solid rgba(0,0,0,.07)' }}
        dangerouslySetInnerHTML={{ __html: footText }} />
    </div>
  )
}

function FollowerCard({ client, triggered }: {
  client: { id: string; name: string; loc: string; netNew: number; col: string }
  triggered: boolean
}) {
  const display = useCountUp({ target: client.netNew, prefix: '+', trigger: triggered })
  return (
    <div style={{ background: '#fff', borderRadius: 18, padding: '22px 24px', display: 'flex', alignItems: 'center', gap: 16 }}>
      <div style={{ width: 46, height: 46, borderRadius: 13, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#fff', background: client.col }}>{client.id}</div>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 14, fontWeight: 700, letterSpacing: -.3 }}>{client.name}</div>
        <div style={{ fontSize: 11, color: '#6E6E73', marginTop: 1 }}>{client.loc}</div>
      </div>
      <div style={{ textAlign: 'right' }}>
        <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: -1, color: '#30B0C7' }}>{display}</div>
        <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: .6, textTransform: 'uppercase', color: '#AEAEB2', marginTop: 1 }}>new followers</div>
      </div>
    </div>
  )
}

function RevenueCard({ client, rank, triggered }: { client: LBClient; rank: number; triggered: boolean }) {
  const revDisplay  = useCountUp({ target: client.rev,   prefix: '$', trigger: triggered })
  const roasDisplay = useCountUp({ target: client.roas,  decimals: 1, suffix: 'x', trigger: triggered })
  return (
    <div style={{ background: '#fff', borderRadius: 20, padding: '28px 26px', position: 'relative', overflow: 'hidden', transition: 'transform .3s, box-shadow .3s' }}>
      <div style={{ position: 'absolute', top: 18, right: 22, fontSize: 44, fontWeight: 900, letterSpacing: -2, color: 'rgba(0,0,0,.05)', lineHeight: 1 }}>{rank}</div>
      <div style={{ width: 46, height: 46, borderRadius: 13, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: '#fff', background: client.col, marginBottom: 18 }}>{client.id}</div>
      <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: -.4, marginBottom: 2 }}>{client.name}</div>
      <div style={{ fontSize: 44, fontWeight: 900, letterSpacing: -2.5, lineHeight: 1, color: '#C9A227' }}>{revDisplay}</div>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: .8, textTransform: 'uppercase', color: '#AEAEB2', marginTop: 6 }}>ad revenue</div>
      <div style={{ fontSize: 12.5, color: '#6E6E73', marginTop: 18, paddingTop: 16, borderTop: '1px solid rgba(0,0,0,.08)' }}>
        <b style={{ color: '#1D1D1F' }}>{roasDisplay}</b> return on ad spend
      </div>
    </div>
  )
}

function LeadCard({ client, rank, triggered }: { client: LBClient; rank: number; triggered: boolean }) {
  const display = useCountUp({ target: client.netNew, trigger: triggered })
  return (
    <div style={{ background: '#F5F5F7', borderRadius: 18, padding: 24, display: 'flex', alignItems: 'center', gap: 16, transition: 'transform .3s' }}>
      <div style={{ width: 44, height: 44, borderRadius: 12, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: '#fff', background: client.col }}>{client.id}</div>
      <div style={{ flex: 1 }}>
        <div style={{ fontSize: 13.5, fontWeight: 700, letterSpacing: -.3 }}>{client.name}</div>
        <div style={{ fontSize: 21, fontWeight: 800, letterSpacing: -.8, color: '#1E9E51', marginTop: 2 }}>{display}</div>
        <div style={{ fontSize: 11, color: '#6E6E73', marginTop: 1 }}>leads generated</div>
      </div>
      <div style={{ fontSize: 22, fontWeight: 900, color: 'rgba(0,0,0,.06)' }}>#{rank}</div>
    </div>
  )
}

function ThemeRow({ t, i, visible, maxOpen }: { t: { name: string; open: number; ctr: number; sends: number }; i: number; visible: boolean; maxOpen: number }) {
  const display = useCountUp({ target: t.open, decimals: 1, suffix: '%', trigger: visible })
  return (
    <div style={{
      opacity: visible ? 1 : 0,
      transform: visible ? 'translateY(0)' : 'translateY(18px)',
      transition: `opacity .4s ease ${i * 0.1}s, transform .5s cubic-bezier(.22,1,.36,1) ${i * 0.1}s`,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <div style={{ fontSize: 16, fontWeight: 700, letterSpacing: -.3 }}>{t.name}</div>
        <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: -.8, color: '#34C759' }}>{display}</div>
      </div>
      <div style={{ height: 10, background: 'rgba(0,0,0,.07)', borderRadius: 6, overflow: 'hidden' }}>
        <div style={{
          height: '100%', borderRadius: 6,
          background: 'linear-gradient(90deg,#34C759,#30D158)',
          width: visible ? `${Math.round(t.open / maxOpen * 100)}%` : '0%',
          transition: `width 1.2s cubic-bezier(.22,1,.36,1) ${i * 0.12}s`,
        }} />
      </div>
      <div style={{ fontSize: 11.5, color: '#6E6E73', marginTop: 6 }}>
        {t.ctr}% CTR · {t.sends} send{t.sends > 1 ? 's' : ''} this quarter
      </div>
    </div>
  )
}

export default function LeaderboardView() {
  useAnimStyles()
  const { clients, subjectLines, themes, topCoupons, latestMonth, loading } = useLeaderboardData()

  // Sub-leaderboards derived from the live clients + subject lines (all DB-backed).
  const EMAIL_OPEN = [...clients].filter(c => c.open > 0).sort((a, b) => b.open - a.open).slice(0, 3)
  const EMAIL_CTR  = [...clients].filter(c => c.ctr > 0).sort((a, b) => b.ctr - a.ctr).slice(0, 3)
  const SUBJECT_LINES = subjectLines
  const EMAIL_THEMES = themes // real per-theme open/CTR/sends (classified from live subject lines)
  const SOCIAL_BUBBLES = [...clients].filter(c => c.socialViews > 0).sort((a, b) => b.socialViews - a.socialViews).slice(0, 7)
    .map(c => ({ id: c.id, name: c.name, views: c.socialViews, col: c.col }))
  const SOCIAL_FOLLOWERS = [...clients].filter(c => c.followers > 0).sort((a, b) => b.followers - a.followers).slice(0, 3)
    .map(c => ({ id: c.id, name: c.name, loc: c.loc, netNew: c.followers, col: c.col }))
  const SOCIAL_TOTAL_VIEWS = clients.reduce((s, c) => s + (c.socialViews || 0), 0)
  const REVENUE_BARS = [...clients].sort((a, b) => b.rev - a.rev).slice(0, 3)
  const REVENUE_BAR_MAX = Math.max(1, ...clients.map(c => c.rev))
  const REVENUE_OCC = [...clients].filter(c => c.o90 > 0).sort((a, b) => b.o90 - a.o90).slice(0, 3)
    .map(c => ({ id: c.id, name: c.name, loc: c.loc, o30: c.o30, o60: c.o60, o90: c.o90, col: c.col }))

  const [activeTab, setActiveTab] = useState<EmailTabId>('open')
  const [subVisible, setSubVisible] = useState(false)
  const [themeVisible, setThemeVisible] = useState(false)
  const heroRef = useRef<HTMLDivElement>(null)
  const { ref: podRef,    triggered: podIn    } = useScrollTrigger()
  const { ref: rankRef,   triggered: rankIn   } = useScrollTrigger()
  const { ref: emailRef,  triggered: emailIn  } = useScrollTrigger()
  const { ref: socialRef, triggered: socialIn } = useScrollTrigger()
  const { ref: revRef,    triggered: revIn    } = useScrollTrigger()
  const bigCountRaw  = useCountUp({ target: SOCIAL_TOTAL_VIEWS, trigger: socialIn })
  const bigCountM    = useCountUp({ target: SOCIAL_TOTAL_VIEWS / 1_000_000, decimals: 1, suffix: 'M', trigger: socialIn })
  const [bigHovered, setBigHovered] = useState(false)

  // Fire canvas-confetti poppers whenever a section enters view
  useEffect(() => { if (podIn)    firePoppers() }, [podIn])
  useEffect(() => { if (emailIn && activeTab === 'sub')   { setSubVisible(false);   setTimeout(() => setSubVisible(true),   30) } }, [emailIn])
  useEffect(() => { if (emailIn && activeTab === 'theme') { setThemeVisible(false); setTimeout(() => setThemeVisible(true), 30) } }, [emailIn])
  useEffect(() => { if (rankIn)   firePoppers() }, [rankIn])
  useEffect(() => { if (socialIn) firePoppers() }, [socialIn])
  useEffect(() => { if (revIn)    firePoppers() }, [revIn])

  const maxScore  = clients[0]?.score ?? 1
  const top3      = clients.slice(0, 3)
  const top10     = clients.slice(0, 10)

  const monthLabel = latestMonth
    ? new Date(latestMonth + '-02').toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    : 'Latest Month'

  const totalRevenue = clients.reduce((s, c) => s + c.rev, 0)
  const totalLeads   = clients.reduce((s, c) => s + c.netNew, 0)
  const avgRoas      = clients.length > 0
    ? clients.reduce((s, c) => s + c.roas, 0) / clients.length
    : 0

  const sec: React.CSSProperties = { maxWidth: 1100, margin: '0 auto', padding: '80px 28px' }
  const kicker = (color: string, inV: boolean): React.CSSProperties => ({
    fontSize: 12, fontWeight: 700, letterSpacing: 2, textTransform: 'uppercase', marginBottom: 14, color,
    opacity: inV ? 1 : 0, transform: inV ? 'none' : 'translateY(20px)', transition: 'opacity .9s, transform .9s'
  })
  const secTitle: React.CSSProperties = { fontSize: 'clamp(28px,4.5vw,48px)', fontWeight: 800, letterSpacing: '-.04em', lineHeight: 1.05, marginBottom: 14, maxWidth: 640 }
  const secSub: React.CSSProperties = { fontSize: 15, color: '#6E6E73', maxWidth: 520, lineHeight: 1.55, marginBottom: 48 }

  return (
    <div style={{ fontFamily: "'Inter', -apple-system, sans-serif", background: '#FBFAF7', color: '#1A1A1E', WebkitFontSmoothing: 'antialiased', overflowX: 'hidden', minHeight: '100vh' }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Bebas+Neue&display=swap');`}</style>

      {/* HERO */}
      <section
        ref={heroRef}
        style={{
          minHeight: '100vh', display: 'flex', flexDirection: 'column',
          alignItems: 'center', justifyContent: 'center', textAlign: 'center',
          padding: '0px 24px 80px', position: 'relative',
          background: "radial-gradient(ellipse 70% 50% at 50% -10%, rgba(240,180,41,.13) 0%, transparent 65%), #FBFAF7",
        }}
      >
        {/* spotlight beam */}
        <div style={{
          position: 'absolute', top: 0, left: '50%', transform: 'translateX(-50%)',
          width: 480, height: 440, pointerEvents: 'none',
          background: 'conic-gradient(from 180deg at 50% 0%, transparent 42%, rgba(240,180,41,.09) 50%, transparent 58%)',
        }} />

        <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: 4, textTransform: 'uppercase', color: '#7C5CE0', marginBottom: 22, marginTop: -40, position: 'relative' }}>
          The Q2 2026 Ceremony
        </div>

        <h1 style={{
          fontFamily: "'Bebas Neue', sans-serif",
          fontSize: 'clamp(72px,13vw,164px)',
          letterSpacing: 4, lineHeight: .92, margin: 0,
          background: 'linear-gradient(180deg, #E8C75A 0%, #F0B429 45%, #9A7A14 100%)',
          WebkitBackgroundClip: 'text', backgroundClip: 'text', WebkitTextFillColor: 'transparent',
          filter: 'drop-shadow(0 6px 24px rgba(240,180,41,.25))',
          position: 'relative',
        }}>
          HiddenGem Media&apos;s<br />Ranked
        </h1>

        <p style={{ fontSize: 'clamp(16px,2.2vw,21px)', fontWeight: 500, color: '#6B6B70', letterSpacing: -.3, maxWidth: 540, marginTop: 24, lineHeight: 1.5, position: 'relative' }}>
          {clients.length || 42} properties. One quarter. Every open, click, view and booking — measured, compared, and crowned.
        </p>

        <div style={{ display: 'flex', gap: 36, marginTop: 54, flexWrap: 'wrap', justifyContent: 'center', position: 'relative' }}>
          <StatItem target={clients.length || 42} label="Nominees" />
          <StatItem target={totalRevenue > 0 ? Math.round(totalRevenue / 1000) : 0} suffix="K" prefix="$" label="Ad Revenue" />
          <StatItem target={totalLeads} label="Leads" />
          <StatItem target={Math.round(avgRoas * 10) / 10} decimals={1} suffix="x" label="Avg ROAS" />
        </div>

        {/* scroll cue */}
        <div style={{
          position: 'absolute', bottom: 120, left: '50%', transform: 'translateX(-50%)',
          fontSize: 10.5, letterSpacing: 2, textTransform: 'uppercase', color: '#A8A8AD',
          animation: 'lb-hero-bob 2.4s ease-in-out infinite', whiteSpace: 'nowrap',
        }}>
          The Ceremony Begins ↓
        </div>
        <style>{`@keyframes lb-hero-bob { 0%,100%{transform:translate(-50%,0)} 50%{transform:translate(-50%,8px)} }`}</style>
      </section>

      {loading && (
        <div className="px-6 py-10">
<div className="mb-8 flex justify-center">
            <div className="animate-slide-up inline-flex items-center gap-2.5 rounded-full border border-[rgba(211,223,244,0.92)] bg-white/70 px-4 py-2 shadow-[0_8px_24px_rgba(47,102,229,0.10)] backdrop-blur-md">
              <span className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--brand)] border-t-transparent" />
              <span className="text-[13px] font-semibold tracking-[-0.01em] text-slate-600">Loading Leaderboard…</span>
            </div>
          </div>
          {/* Podium + rankings skeleton so the page shows its shape while data loads */}
          <div className="mx-auto flex max-w-2xl items-end justify-center gap-4">
            <div className="h-28 w-24 animate-pulse rounded-[20px] bg-slate-200/70" />
            <div className="h-40 w-28 animate-pulse rounded-[20px] bg-slate-200/70" />
            <div className="h-24 w-24 animate-pulse rounded-[20px] bg-slate-200/70" />
          </div>
          <div className="mx-auto mt-8 max-w-2xl space-y-3">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="h-14 w-full animate-pulse rounded-[16px] bg-slate-200/70" />
            ))}
          </div>
        </div>
      )}

      {!loading && clients.length === 0 && (
        <div style={{ textAlign: 'center', padding: '120px 24px', color: '#A8A8AD', fontSize: 14 }}>
          No campaign data available yet.
        </div>
      )}

      {!loading && clients.length > 0 && (<>

      {/* PODIUM */}
      <section style={{ ...sec, position: 'relative', overflow: 'hidden' }} id="podium">
        <Confetti triggered={podIn} count={14} />
        <SectionSparkles color="#C9A227" />
        <div ref={podRef} style={kicker('#C9A227', podIn)}>Best Overall · {monthLabel}</div>
        <h2 style={secTitle}>Three properties set the pace.</h2>
        <p style={secSub}>Composite score weighted by revenue, ROAS, leads and website visits.</p>
        {/* Winner in centre, 2nd left, 3rd right */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.12fr 1fr', gap: 20, alignItems: 'end', paddingBottom: 8 }}>
          {top3[1] && <PodiumCard client={top3[1]} index={1} triggered={podIn} />}
          {top3[0] && <PodiumCard client={top3[0]} index={0} triggered={podIn} />}
          {top3[2] && <PodiumCard client={top3[2]} index={2} triggered={podIn} />}
        </div>
      </section>

      {/* RANKINGS */}
      <section style={{ ...sec, paddingTop: 20, position: 'relative', overflow: 'hidden' }} id="rankings">
        <Confetti triggered={rankIn} count={12} />
        <SectionSparkles color="#7C5CE0" />
        <div ref={rankRef} style={kicker('#7C5CE0', rankIn)}>Full Rankings</div>
        <h2 style={secTitle}>Top {Math.min(10, top10.length)}, head to head.</h2>
        <p style={secSub}>Bar length = composite score. Tap any row to expand revenue, ROAS, leads and spend.</p>
        <div>
          {top10.map((c, i) => <RaceRow key={c.id} client={c} index={i} triggered={rankIn} maxScore={maxScore} />)}
        </div>
      </section>

      {/* EMAIL */}
      <section style={{ background: '#F5F5F7', padding: '80px 0', position: 'relative', overflow: 'hidden' }} id="email">
        <SectionSparkles color="#34C759" />
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 28px', position: 'relative', zIndex: 1 }}>
          <div ref={emailRef} style={kicker('#34C759', emailIn)}>Email Performance</div>
          <h2 style={secTitle}>Inboxes, won.</h2>
          <p style={secSub}>Switch between the email leaderboards.</p>

          {/* tabs - "Themes" = subject lines classified by keyword theme (see src/lib/email/themes.ts); open/CTR are real */}
          <div style={{ display: 'inline-flex', gap: 4, background: 'rgba(0,0,0,.06)', padding: 4, borderRadius: 14, marginBottom: 36, flexWrap: 'wrap' as const }}>
            {(['open','ctr','sub','theme','promo'] as EmailTabId[]).map((id) => {
              const labels: Record<EmailTabId, string> = { open: 'Open Rate', ctr: 'Click-Through', sub: 'Subject Lines', theme: 'Themes', promo: 'Promo Codes' }
              return (
                <button key={id} onClick={() => {
                  setActiveTab(id)
                  if (id === 'sub')   { setSubVisible(false);   setTimeout(() => setSubVisible(true),   30) }
                  if (id === 'theme') { setThemeVisible(false); setTimeout(() => setThemeVisible(true), 30) }
                }} style={{
                  fontSize: 13, fontWeight: 600, padding: '9px 20px', borderRadius: 11, cursor: 'pointer',
                  border: 'none', fontFamily: 'inherit', transition: 'all .25s',
                  background: activeTab === id ? '#fff' : 'transparent',
                  color: activeTab === id ? '#1D1D1F' : '#6E6E73',
                  boxShadow: activeTab === id ? '0 2px 10px rgba(0,0,0,.1)' : 'none',
                }}>{labels[id]}</button>
              )
            })}
          </div>

          <div style={{ minHeight: 320 }}>
            {activeTab === 'open' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16 }}>
                {EMAIL_OPEN.map((c, i) => (
                  <MetricCard key={c.id} client={c} metricKey="open" colorHex="#34C759" rank={i+1}
                    footText={`<b>${c.ctr.toFixed(1)}%</b> CTR on the same sends`}
                    triggered={emailIn && activeTab === 'open'} />
                ))}
              </div>
            )}
            {activeTab === 'ctr' && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16 }}>
                {EMAIL_CTR.map((c, i) => (
                  <MetricCard key={c.id} client={c} metricKey="ctr" colorHex="#0071E3" rank={i+1}
                    footText={`<b>${c.open}%</b> open rate alongside`}
                    triggered={emailIn && activeTab === 'ctr'} />
                ))}
              </div>
            )}
            {activeTab === 'sub' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 680 }}>
                {SUBJECT_LINES.map((s, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex', gap: 14, alignItems: 'flex-start',
                      opacity: subVisible ? 1 : 0,
                      transform: subVisible ? 'translateX(0)' : 'translateX(-32px)',
                      transition: `opacity .45s ease ${i * 0.09}s, transform .5s cubic-bezier(.22,1,.36,1) ${i * 0.09}s`,
                    }}
                  >
                    <div style={{
                      width: 40, height: 40, borderRadius: '50%', flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 15, fontWeight: 800, marginTop: 4,
                      background: ['#FFD60A','#E5E5EA','#F4D7BD','rgba(0,0,0,.06)','rgba(0,0,0,.06)'][i],
                      color: ['#7A5C00','#6E6E73','#9A5A22','#6E6E73','#6E6E73'][i],
                    }}>{i+1}</div>
                    <div
                      onMouseEnter={e => {
                        e.currentTarget.style.transform = 'translateY(-3px)'
                        e.currentTarget.style.boxShadow = '0 10px 32px rgba(0,0,0,.1)'
                      }}
                      onMouseLeave={e => {
                        e.currentTarget.style.transform = ''
                        e.currentTarget.style.boxShadow = '0 2px 12px rgba(0,0,0,.06)'
                      }}
                      style={{
                        background: '#fff', borderRadius: '20px 20px 20px 5px',
                        padding: '18px 22px', flex: 1,
                        boxShadow: '0 2px 12px rgba(0,0,0,.06)',
                        transition: 'transform .3s cubic-bezier(.22,1,.36,1), box-shadow .3s',
                        cursor: 'default',
                      }}
                    >
                      <div style={{ fontSize: 15.5, fontWeight: 600, letterSpacing: -.3, lineHeight: 1.4, marginBottom: 10 }}>{s.t}</div>
                      <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' as const }}>
                        <span style={{ fontSize: 12.5, color: '#6E6E73' }}><b style={{ color: '#34C759', fontWeight: 700, fontSize: 14 }}>{s.open}%</b> open</span>
                        <span style={{ fontSize: 12.5, color: '#6E6E73' }}>{s.ctr}% CTR</span>
                        {s.theme && <span style={{ fontSize: 10, fontWeight: 700, letterSpacing: .5, textTransform: 'uppercase' as const, background: '#F5F5F7', padding: '3px 9px', borderRadius: 5, color: '#6E6E73' }}>{s.theme}</span>}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {activeTab === 'promo' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 }}>
                {topCoupons.length === 0 && (
                  <p style={{ fontSize: 14, color: '#6E6E73' }}>
                    Promo data warms up as client PMS syncs run - check back after the next sync cycle.
                  </p>
                )}
                {topCoupons.map((c, i) => (
                  <div key={c.code} style={{ display: 'flex', alignItems: 'center', gap: 14, background: '#fff', border: '1px solid rgba(0,0,0,.07)', borderRadius: 16, padding: '14px 18px', boxShadow: '0 4px 16px rgba(0,0,0,.05)' }}>
                    <div style={{ width: 36, height: 36, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, fontWeight: 800, background: i === 0 ? '#FFD60A' : i === 1 ? '#E5E5EA' : i === 2 ? '#F4D7BD' : 'rgba(0,0,0,.06)', color: i === 0 ? '#7A5C00' : i === 2 ? '#9A5A22' : '#6E6E73' }}>{i + 1}</div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 700, letterSpacing: '-.01em' }}>{c.code}</div>
                      <div style={{ fontSize: 12, color: '#6E6E73' }}>{c.clients} client{c.clients === 1 ? '' : 's'}</div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div style={{ fontSize: 15, fontWeight: 700 }}>{c.uses}</div>
                      <div style={{ fontSize: 11, color: '#6E6E73' }}>uses</div>
                    </div>
                    <div style={{ textAlign: 'right', flexShrink: 0, minWidth: 90 }}>
                      <div style={{ fontSize: 15, fontWeight: 700, color: '#1E9E51' }}>${c.revenue.toLocaleString()}</div>
                      <div style={{ fontSize: 11, color: '#6E6E73' }}>booking revenue</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {activeTab === 'theme' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 }}>
                {EMAIL_THEMES.length === 0
                  ? <div style={{ fontSize: 13, color: '#6E6E73' }}>No themed campaigns yet.</div>
                  : EMAIL_THEMES.map((t, i) => (
                      <ThemeRow key={t.name} t={t} i={i} visible={themeVisible} maxOpen={EMAIL_THEMES[0]?.open ?? 1} />
                    ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* SOCIAL REACH */}
      <section style={{ ...sec, position: 'relative', overflow: 'hidden' }} id="social">
        <SectionSparkles color="#30B0C7" />
        <div style={{ position: 'relative', zIndex: 1 }}>
        <div ref={socialRef} style={kicker('#30B0C7', socialIn)}>Social Reach</div>
        <h2 style={secTitle}>{bigCountM} views.</h2>
        <p style={secSub}>Bubble size = total views this quarter. Hover for exact numbers.</p>

        {/* big counter */}
        <div style={{ textAlign: 'center', padding: '20px 0 48px' }}>
          <div
            onMouseEnter={() => setBigHovered(true)}
            onMouseLeave={() => setBigHovered(false)}
            style={{
              fontFamily: "'Bebas Neue', sans-serif",
              fontSize: bigHovered ? 'clamp(64px,11vw,130px)' : 'clamp(48px,8vw,96px)',
              letterSpacing: 4, lineHeight: 1, cursor: 'default',
              background: 'linear-gradient(180deg, #E8C75A 0%, #F0B429 45%, #9A7A14 100%)',
              WebkitBackgroundClip: 'text', backgroundClip: 'text', WebkitTextFillColor: 'transparent',
              transition: 'font-size .3s cubic-bezier(.22,1,.36,1)',
            }}
          >
            {bigHovered ? bigCountM : Number(bigCountRaw).toLocaleString('en-US')}
          </div>
          <div style={{ fontSize: 15, fontWeight: 600, color: '#6E6E73', marginTop: 12, letterSpacing: -.2 }}>
            total portfolio views · Q2 2026
          </div>
        </div>

        <FloatingBubbleField triggered={socialIn} data={SOCIAL_BUBBLES} />

        {/* follower cards */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 16, marginTop: 48 }}>
          {SOCIAL_FOLLOWERS.map(c => <FollowerCard key={c.id} client={c} triggered={socialIn} />)}
        </div>
        </div>{/* end zIndex wrapper */}
      </section>

      {/* REVENUE & BOOKINGS */}
      <section style={{ background: '#1D1D1F', color: '#fff', borderRadius: 40, margin: '0 12px 48px', padding: '80px 0', position: 'relative', overflow: 'hidden' }} id="revenue-bookings">
        <Confetti triggered={revIn} count={16} />
        <SectionSparkles color="#FFD60A" />
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '0 28px', position: 'relative', zIndex: 1 }}>
          <div ref={revRef} style={{ ...kicker('#FFD60A', revIn), color: '#FFD60A' }}>Revenue &amp; Bookings</div>
          <h2 style={{ ...secTitle, color: '#fff' }}>Marketing that books rooms.</h2>
          <p style={{ ...secSub, color: 'rgba(255,255,255,.5)' }}>Direct revenue leaders on the left. Occupancy rings on the right — 30-day window drives the ring.</p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 24, alignItems: 'start' }}>
            {/* BARS */}
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 18, height: 280, paddingTop: 20 }}>
              {REVENUE_BARS.map((c, i) => {
                const h = Math.round(c.rev / REVENUE_BAR_MAX * 100)
                const alpha = i === 0 ? '1' : i === 1 ? '.65' : '.4'
                return (
                  <div key={c.id} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: '100%', gap: 12 }}>
                    <div style={{ fontSize: 16, fontWeight: 800, letterSpacing: -.5, color: '#FFD60A', opacity: revIn ? 1 : 0, transition: 'opacity .5s .8s' }}>{fmtDollar(c.rev)}</div>
                    <div style={{ width: '100%', maxWidth: 84, borderRadius: '12px 12px 4px 4px', background: `linear-gradient(180deg,rgba(255,214,10,${alpha}),rgba(255,159,10,${alpha}))`, height: revIn ? `${h}%` : '0%', transition: 'height 1.2s cubic-bezier(.22,1,.36,1)' }} />
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: 12.5, fontWeight: 700, letterSpacing: -.2 }}>{c.name}</div>
                      <div style={{ fontSize: 10.5, color: 'rgba(255,255,255,.45)', marginTop: 2 }}>{c.roas}x ROAS</div>
                    </div>
                  </div>
                )
              })}
            </div>

            {/* OCCUPANCY RINGS */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
              {REVENUE_OCC.map((c, i) => {
                const offset = revIn ? CIRCUMFERENCE - (CIRCUMFERENCE * c.o30 / 100) : CIRCUMFERENCE
                return (
                  <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
                    <div style={{ position: 'relative', width: 80, height: 80, flexShrink: 0 }}>
                      <svg style={{ transform: 'rotate(-90deg)' }} width="80" height="80" viewBox="0 0 80 80">
                        <circle cx="40" cy="40" r="36" fill="none" stroke="rgba(255,255,255,.1)" strokeWidth="7" />
                        <circle cx="40" cy="40" r="36" fill="none" stroke={RING_COLORS[i]} strokeWidth="7"
                          strokeLinecap="round" strokeDasharray={CIRCUMFERENCE} strokeDashoffset={offset}
                          style={{ transition: 'stroke-dashoffset 1.4s cubic-bezier(.22,1,.36,1)' }} />
                      </svg>
                      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, fontWeight: 800, letterSpacing: -.5 }}>{c.o30}%</div>
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 14.5, fontWeight: 700, letterSpacing: -.3 }}>{c.name}</div>
                      <div style={{ fontSize: 11.5, color: 'rgba(255,255,255,.45)', marginTop: 1 }}>{c.loc}</div>
                      <div style={{ display: 'flex', gap: 16, marginTop: 8 }}>
                        <span style={{ fontSize: 11.5, color: 'rgba(255,255,255,.5)' }}>60d <b style={{ color: '#fff', fontWeight: 700 }}>{c.o60}%</b></span>
                        <span style={{ fontSize: 11.5, color: 'rgba(255,255,255,.5)' }}>90d <b style={{ color: '#fff', fontWeight: 700 }}>{c.o90}%</b></span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </section>

      </>)}

      <footer style={{ textAlign: 'center', padding: '60px 24px 40px', fontSize: 12.5, color: '#AEAEB2' }}>
        <b style={{ color: '#6E6E73' }}>Hidden Gem Media</b> · Portfolio performance · {monthLabel}
      </footer>
    </div>
  )
}
