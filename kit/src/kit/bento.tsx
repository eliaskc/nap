import { useLayoutEffect, useRef, useState, type CSSProperties, type ComponentType, type ReactNode } from 'react'
import { ArrowDown } from 'lucide-react'
import { cn, toneColor, type Tone } from './lib'

/**
 * Bento: a board of tiles (`Bento`, `Tile`), what goes in a tile (`TileLabel`, `TileNumber`,
 * `BigNumber`, `Line`, `Quote`), and what a page needs to draw its own (`tile`, `TileDraw`,
 * `useSize`). The kit has no ready-made drawings on purpose: a tile's picture is made for its
 * subject. Styles: styles/bento.css. Guide: KIT.md, "Bento".
 */

/* ─── moving between a tile and the part of the page it stands for ──────── */

let origin: string | null = null

/**
 * Scroll to an element by id. The address does not change, so the page's URL and hash stay as
 * they are. A section comes to the top of the window; a tile to the middle, ringed for a moment.
 */
export function go(id: string) {
  const el = document.getElementById(id)
  if (!el) return
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
  const isTile = el.classList.contains('kit-tile')
  el.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: isTile ? 'center' : 'start' })
  if (isTile) mark(el)
}

/**
 * Back to a board, ringing the tile the reader last pressed there. The board comes to the top of
 * the window when it fits in it; otherwise the tile itself is brought to the middle.
 */
export function goBack(board: string) {
  const el = document.getElementById(board)
  if (!el) return
  const from = origin ? document.getElementById(origin) : null
  const tile = from && el.contains(from) ? from : null
  const fits = el.getBoundingClientRect().height <= window.innerHeight - 24
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches
  ;(tile && !fits ? tile : el).scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: tile && !fits ? 'center' : 'start' })
  if (tile) mark(tile)
}

function mark(el: HTMLElement) {
  el.removeAttribute('data-arrived')
  // restart the animation when the same place is visited twice
  void el.offsetWidth
  el.setAttribute('data-arrived', '')
  window.setTimeout(() => el.removeAttribute('data-arrived'), 2100)
}

/* ─── Bento ─────────────────────────────────────────────────────────────── */

export type BentoProps = {
  children: ReactNode
  /** Anchor id, so sections can link back to the board. */
  id?: string
  /** Height of one row in px on a desktop (12 columns). Tablet and phone default to a little less. */
  row?: number
  rowM?: number
  rowS?: number
  className?: string
}

/**
 * A rigid board of `Tile`s: 12 columns on a desktop, 8 on a tablet, 4 on a phone, by the board's
 * own width. Place tiles with spans; the grid fills holes (dense flow). Nothing but tiles inside.
 */
export function Bento({ children, id, row = 84, rowM, rowS, className }: BentoProps) {
  const vars = { '--bento-row': `${row}px`, '--bento-row-m': `${rowM ?? Math.round(row * 0.95)}px`, '--bento-row-s': `${rowS ?? Math.round(row * 0.9)}px` }
  return (
    <div id={id} data-wide className={cn('kit-bento scroll-mt-6', className)}>
      <div className="kit-bento-grid" style={vars as CSSProperties}>
        {children}
      </div>
    </div>
  )
}

export type TileProps = {
  /** Columns (of 12) and rows on a desktop. */
  c?: number
  r?: number
  /** Exact place on the desktop grid: [column, row] of the top-left cell, 1-based. Without it the tile flows. */
  at?: [number, number]
  /** Columns (of 8) and rows on a tablet. Default: about two thirds of `c`, and `r`. */
  cm?: number
  rm?: number
  /** Columns (of 4) and rows on a phone. Default: half width up to 3 desktop columns, else full. */
  cs?: 2 | 4
  rs?: number
  /**
   * paper (default) · tone: washed in `tone`, for a warning or a win · hero: the one tile that
   * leads the board · ink: inverted, for one short line · bare: no surface, for text in the grid.
   */
  look?: 'paper' | 'tone' | 'hero' | 'ink' | 'bare'
  tone?: Tone
  /**
   * The tile keeps to its cell and its content is drawn to fit it (default), sized in the tile's
   * own units (cqw, cqh). Turn off for text that must be allowed to grow the row.
   */
  fit?: boolean
  /** Id of the section this tile jumps to. Makes the tile a button with the corner arrow. Give it to every tile of a board, or to none. */
  to?: string
  /** Accessible name for a tile with `to`, e.g. "79.4% woke in light sleep: go to What happened". */
  label?: string
  /** Anchor id: lets a section's back link ring this tile. */
  id?: string
  children: ReactNode
  className?: string
  style?: CSSProperties
}

export function tileVars({ c = 4, r = 2, at, cm, rm, cs, rs }: Pick<TileProps, 'c' | 'r' | 'at' | 'cm' | 'rm' | 'cs' | 'rs'>) {
  return {
    '--c': c,
    '--r': r,
    ...(at ? { '--col': `${at[0]} / span ${c}`, '--rowp': `${at[1]} / span ${r}` } : {}),
    '--cm': cm ?? Math.min(8, Math.max(2, Math.round((c * 8) / 12 / 2) * 2)),
    '--rm': rm ?? r,
    '--cs': cs ?? (c <= 3 ? 2 : 4),
    '--rs': rs ?? r,
  } as CSSProperties
}

/**
 * One cell of a `Bento`, holding one thing: a number, a drawing or a sentence, with one label.
 * With `to` the whole tile is pressable and carries the family's one affordance, the corner arrow.
 */
export function Tile({ c, r, at, cm, rm, cs, rs, look = 'paper', tone, fit = true, to, label, id, children, className, style }: TileProps) {
  const all = { ...tileVars({ c, r, at, cm, rm, cs, rs }), ...(tone ? { '--tile-tone': toneColor(tone) } : {}), ...style } as CSSProperties
  const props = { id, className: cn('kit-tile', id && 'scroll-my-6', className), 'data-look': look, 'data-fit': fit ? '' : undefined, style: all }
  const inner = <div className="kit-tile-in">{children}</div>
  if (!to) return <div {...props}>{inner}</div>
  return (
    <button
      type="button"
      {...props}
      aria-label={label}
      onClick={() => {
        origin = id ?? null
        go(to)
      }}
    >
      {inner}
      <span className="kit-tile-go" aria-hidden>
        <ArrowDown size={14} strokeWidth={2} />
      </span>
    </button>
  )
}

/**
 * Running text as a cell of the board, with no surface: how a section sets its words beside its
 * tiles. Takes the same spans as `Tile`; it may grow its rows, and on a phone it is full width.
 * Children get `Prose` typography.
 */
export function TileText({ c = 5, r = 3, cm = 8, rm = 1, rs = 1, children, className, ...place }: Pick<TileProps, 'c' | 'r' | 'at' | 'cm' | 'rm' | 'rs' | 'children' | 'className'>) {
  return (
    <Tile look="bare" fit={false} c={c} r={r} cm={cm} rm={rm} cs={4} rs={rs} {...place}>
      <div className={cn('kit-prose pr-3', className)}>{children}</div>
    </Tile>
  )
}

/* ─── what goes in a tile ─────────────────────────────────────────────────── */

/**
 * A tile's colours, for `fill`, `stroke` and `style`. They follow the tile's look, so a drawing
 * made with them works on paper, on a tone and on ink.
 * on: text and main marks · on2: second series, quiet text · on3: axes, baselines · on4: tracks
 * and empty marks · accent: the one thing the tile is about · accent2: what it is compared with.
 */
export const tile = {
  on: 'var(--tile-on, var(--value))',
  on2: 'var(--tile-on-2)',
  on3: 'var(--tile-on-3)',
  on4: 'var(--tile-on-4)',
  accent: 'var(--tile-accent, var(--teal))',
  accent2: 'var(--tile-accent-2)',
  bg: 'var(--tile-bg)',
} as const

const on = (pct: number) => `color-mix(in srgb, var(--tile-on, var(--value)) ${pct}%, transparent)`
const fs = (v: string) => ({ fontSize: v }) as CSSProperties

/** The size of an element, kept current. For drawings that need real pixels. */
export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => {
      const w = el.clientWidth
      const h = el.clientHeight
      setSize((s) => (s.w === w && s.h === h ? s : { w, h }))
    }
    set()
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

/* ─── text ──────────────────────────────────────────────────────────────── */

/** A tile's one label, sentence case, with an optional quieter second line. */
export function TileLabel({ children, sub, center, className }: { children: ReactNode; sub?: ReactNode; center?: boolean; className?: string }) {
  return (
    <div className={cn(center && 'text-center', 'pr-5', center && 'pl-5', className)}>
      <div className="kit-tile-label">{children}</div>
      {sub && <div className="kit-tile-sub mt-0.5">{sub}</div>}
    </div>
  )
}

/**
 * A number set in the tile's number face, sized from the tile. fill: alone in the tile ·
 * share: with a drawing behind or beside it · inset: inside a drawing (the middle of a ring).
 * `pre` and `unit` are set small beside it ("+", "×", "%", "pts").
 */
export function TileNumber({
  children,
  pre,
  unit,
  size = 'share',
  tone,
  fade,
  className,
  style,
}: {
  children: ReactNode
  pre?: ReactNode
  unit?: ReactNode
  size?: 'fill' | 'share' | 'inset'
  /** Colours the number: bad for a loss, good for a win. */
  tone?: Tone
  /** The number fades toward its foot. For a number on its own, in the tile's ink. */
  fade?: boolean
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={cn('kit-tile-num', className)} data-size={size} data-fade={fade && !tone ? '' : undefined} style={{ ...(tone ? { color: toneColor(tone) } : {}), ...style }}>
      {pre && <small>{pre}</small>}
      {children}
      {unit && <small>{unit}</small>}
    </div>
  )
}

/**
 * The rest of the tile as an SVG in real pixels: children get its width and height and return
 * SVG. `bleed` runs it to the tile's edges, left, right and bottom, for an area that goes off
 * the tile. Always say what it shows in `label`.
 */
export function TileDraw({
  children,
  label,
  bleed,
  className,
}: {
  children: (size: { w: number; h: number }) => ReactNode
  label: string
  bleed?: boolean
  className?: string
}) {
  const [ref, size] = useSize<HTMLDivElement>()
  return (
    <div ref={ref} className={cn('relative min-h-[36px] flex-1', bleed && 'kit-tile-bleed', className)}>
      {size.w > 0 && (
        <svg width={size.w} height={size.h} className="absolute inset-0 overflow-visible" role="img" aria-label={label}>
          {children(size)}
        </svg>
      )}
    </div>
  )
}

/**
 * A number that is the picture: as large as the tile allows, its label under it.
 * `pre` and `unit` are set small beside it ("+", "%", "pts").
 */
export function BigNumber({
  num,
  pre,
  unit,
  label,
  sub,
  tone,
  fade = true,
  max,
}: {
  num: ReactNode
  pre?: ReactNode
  unit?: ReactNode
  label: ReactNode
  sub?: ReactNode
  /** Colours the number: bad for a loss, good for a win. */
  tone?: Tone
  /** The number fades toward its foot (default). Off for a toned number. */
  fade?: boolean
  /** Largest size in px, when 150 is too much. */
  max?: number
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center text-center">
      <TileNumber size="fill" pre={pre} unit={unit} tone={tone} fade={fade} style={max ? { fontSize: `clamp(36px, min(36cqw, 46cqh), ${max}px)` } : undefined}>
        {num}
      </TileNumber>
      <TileLabel center sub={sub} className="mt-[max(8px,4cqh)] !px-0">
        {label}
      </TileLabel>
    </div>
  )
}

/** One sentence with its icon: the whole tile is the line. For a one-row tile. */
export function Line({ icon: Icon, children }: { icon?: ComponentType<{ size?: number | string; strokeWidth?: number; className?: string }>; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-[0.55em] px-4 font-medium tracking-[-0.02em]" style={fs('clamp(15px, min(6.6cqw, 30cqh), 27px)')}>
      {Icon && <Icon size="1.15em" strokeWidth={1.9} className="shrink-0 opacity-70" />}
      <span className="whitespace-nowrap">{children}</span>
    </div>
  )
}

/** A short quote, set large, with who said it at the foot. Marks take the tone. */
export function Quote({ children, by, tone = 'neutral' }: { children: ReactNode; by: ReactNode; tone?: Tone }) {
  const mark = { color: toneColor(tone, on(40)) }
  return (
    <>
      <div className="my-auto pr-4 leading-[1.14] font-normal tracking-[-0.024em] text-balance" style={fs('clamp(17px, min(9.2cqw, 15cqh), 34px)')}>
        <span style={mark}>“</span>
        {children}
        <span style={mark}>”</span>
      </div>
      <div className="kit-tile-sub">{by}</div>
    </>
  )
}
