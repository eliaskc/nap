/**
 * The tile recipes from KIT.md ("Bento"), as code that is built and type-checked. They are
 * starting points, not components: copy one into your page and change it until it is about your
 * subject. The kitchen sink shows them on one board (`<TileRecipes />`).
 *
 * Keep KIT.md in step with this file: its recipe snippets are the bodies of these functions.
 */
import { Bento, Tile, TileDraw, TileLabel, TileNumber, tile } from '@/kit'

/** A share as a ring, the number in the middle. */
export function RingRecipe({ value }: { value: number }) {
  const C = 2 * Math.PI * 50
  return (
    <div className="relative mx-auto aspect-square max-h-full min-h-0">
      <svg viewBox="0 0 120 120" className="size-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r="50" fill="none" stroke={tile.on4} strokeWidth="9" />
        <circle cx="60" cy="60" r="50" fill="none" stroke={tile.accent} strokeWidth="9" strokeLinecap="round" strokeDasharray={`${(value / 100) * C} ${C}`} />
      </svg>
      <div className="absolute inset-0 grid place-items-center">
        <TileNumber size="inset" unit="%">
          {value}
        </TileNumber>
      </div>
    </div>
  )
}

/** "x in every 100" as dots: `base` of them quiet, the ones up to `value` in the accent. */
export function DotsRecipe({ base, value }: { base: number; value: number }) {
  return (
    <svg viewBox="0 0 100 100" className="mx-auto aspect-square max-h-full min-h-0" role="img" aria-label={`${value} of 100, up from ${base}`}>
      {Array.from({ length: 100 }, (_, i) => (
        <circle key={i} cx={5 + (i % 10) * 10} cy={95 - Math.floor(i / 10) * 10} r={3.3} fill={i < base ? tile.on3 : i < value ? tile.accent : tile.on4} />
      ))}
    </svg>
  )
}

/** A few bars with their values: plain elements, no SVG. */
export function BarsRecipe({ rows, max }: { rows: Array<{ label: string; value: number; head?: boolean }>; max: number }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-between" role="img" aria-label={rows.map((r) => `${r.label} ${r.value}`).join(', ')}>
      {rows.map((r) => (
        <div key={r.label} className="grid grid-cols-[minmax(56px,34%)_minmax(0,1fr)_30px] items-center gap-2.5 text-[13px] leading-[1.2]">
          <div className="truncate" style={{ color: r.head ? tile.on : tile.on2 }}>
            {r.label}
          </div>
          <div className="h-[9px] rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: r.head ? tile.accent : tile.accent2 }} />
          <div className="tnum text-right font-medium">{r.value}</div>
        </div>
      ))}
    </div>
  )
}

/** A number over its curve: `TileDraw` gives the rest of the tile in real pixels; `bleed` runs it to the edges. */
export function AreaRecipe({ values, label }: { values: number[]; label: string }) {
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  return (
    <TileDraw bleed label={label}>
      {({ w, h }) => {
        const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 4 - ((v - lo) / (hi - lo)) * (h - 12)}`).join(' ')
        return (
          <>
            <polygon points={`0,${h} ${pts} ${w},${h}`} fill={tile.on4} />
            <polyline points={pts} fill="none" stroke={tile.accent} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
          </>
        )
      }}
    </TileDraw>
  )
}

/** A sentence that is the tile: a verdict, a status. Sized from the tile, clamped both ways. */
export function SentenceRecipe({ children }: { children: string }) {
  return (
    <div className="my-auto leading-[1.08] tracking-[-0.03em] text-balance" style={{ fontSize: 'clamp(19px, min(7.5cqw, 26cqh), 40px)' }}>
      {children}
    </div>
  )
}

/** The recipes on one board, for the kitchen sink. */
export default function TileRecipes() {
  return (
    <Bento row={80}>
      <Tile c={3} r={3} cm={4} cs={2}>
        <div className="flex min-h-0 flex-1 items-center justify-center">
          <RingRecipe value={72} />
        </div>
        <TileLabel center className="mt-3 !px-0">
          Ring
        </TileLabel>
      </Tile>
      <Tile c={3} r={3} cm={4} cs={2}>
        <TileLabel sub="63 of 100, up from 58">Dots</TileLabel>
        <div className="mt-3 flex min-h-0 flex-1">
          <DotsRecipe base={58} value={63} />
        </div>
      </Tile>
      <Tile c={3} r={3} cm={4} cs={4}>
        <TileLabel sub="Points per group">Bars</TileLabel>
        <div className="mt-4 flex min-h-0 flex-1">
          <BarsRecipe
            max={7}
            rows={[
              { label: 'Everyone', value: 4.8, head: true },
              { label: 'New', value: 6.0 },
              { label: 'Returning', value: 4.2 },
              { label: 'Lapsed', value: 2.1 },
            ]}
          />
        </div>
      </Tile>
      <Tile c={3} r={3} cm={4} cs={4} look="tone" tone="warn">
        <TileLabel sub="41 → 96 per week">A number over its curve</TileLabel>
        <TileNumber pre="×" className="mt-[max(6px,5cqh)]">
          2.3
        </TileNumber>
        <AreaRecipe values={[38, 44, 61, 78, 90, 96]} label="Tickets per week, rising from 41 to 96" />
      </Tile>
      <Tile c={12} r={1} cm={8} cs={4} rs={2}>
        <SentenceRecipe>Ship it in January, with a cap for short nights.</SentenceRecipe>
      </Tile>
    </Bento>
  )
}
