/**
 * A page with a board in front: `Page lead`. The title lives in the hero tile, every tile jumps
 * to its section, and each section links back. Sample content, invented.
 *
 * The two drawings (`DueSlip`, `Shelf`) are this page's own, made for its subject: the slip from
 * the back of a library book, and the shelf the books came back to. That is the level to aim
 * for in a tile: the thing itself, not a chart of it. `pnpm dev` → /?board, or `pnpm build:board`.
 */
import { LibraryBig } from 'lucide-react'
import { BigNumber, Bento, Callout, Compare, Figure, KeyValue, Line, Page, Prose, Quote, Section, Tag, Tile, TileLabel, TileNumber, tile } from '@/kit'

/* ─── this page's drawings ────────────────────────────────────────────────── */

const STAMPS = [
  { date: '03 SEP 26', tilt: -1.2, shift: 2 },
  { date: '24 SEP 26', tilt: 0.8, shift: -3 },
  { date: '15 OCT 26', tilt: -0.4, shift: 4 },
  { date: '05 NOV 26', tilt: 1.4, shift: -1 },
]

/**
 * The date-due slip from the back of a book: older stamps fading, the last one fresh, and the
 * stamp that replaced the fine. Everything is sized in cqw, so it scales with the tile.
 */
function DueSlip() {
  const rule = { borderColor: tile.on4 }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center" role="img" aria-label="A date-due slip: four older stamps, then 17 January 2027, returned nine days late, stamped No fine">
      <div
        className="relative flex h-full max-h-[136cqw] w-[80cqw] -rotate-[1.5deg] flex-col rounded-[2.4cqw] font-mono shadow-[0_1.5cqw_4cqw_-2.5cqw_rgb(0_0_0/0.35)]"
        style={{ background: `color-mix(in oklab, var(--warn) 9%, ${tile.bg})`, boxShadow: `0 0 0 1px ${tile.on4}, 0 1.5cqw 4cqw -2.5cqw rgb(0 0 0 / 0.35)`, fontSize: 'clamp(9px, 4.6cqw, 15px)' }}
      >
        <div className="border-b-[3px] border-double py-[3.4cqw] text-center tracking-[0.22em]" style={{ ...rule, color: tile.on2, fontSize: '0.82em' }}>
          DATE DUE
        </div>
        {STAMPS.map((s) => (
          <div key={s.date} className="flex flex-1 items-center border-b px-[5cqw]" style={rule}>
            <span className="tracking-[0.08em]" style={{ color: tile.on3, rotate: `${s.tilt}deg`, translate: `${s.shift}px 0` }}>
              {s.date}
            </span>
          </div>
        ))}
        <div className="flex flex-1 items-center border-b px-[5cqw]" style={rule}>
          <span className="font-medium tracking-[0.08em]" style={{ color: tile.on, rotate: '-0.6deg' }}>
            17 JAN 27
          </span>
        </div>
        <div className="flex-1 border-b" style={rule} />
        <div className="flex-1" />
        {/* the stamp, over the empty rows */}
        <div
          className="absolute right-[5cqw] bottom-[7%] -rotate-[9deg] rounded-[1.4cqw] border-[0.6cqw] px-[3cqw] py-[1.2cqw] font-sans font-semibold tracking-[0.16em]"
          style={{ borderColor: tile.accent, color: tile.accent, fontSize: '1.25em', opacity: 0.9 }}
        >
          NO FINE
        </div>
      </div>
    </div>
  )
}

// width, height (of 60) and whether it came back this spring
const SPINES: Array<[number, number, boolean]> = [
  [9, 50, false], [7, 56, false], [11, 46, true], [6, 58, false], [8, 52, true], [12, 44, true], [7, 54, false],
  [9, 48, true], [6, 57, true], [10, 51, false], [8, 45, true], [7, 55, true], [11, 49, false], [6, 53, true],
]

/** A shelf of spines: the ones in colour are the long-overdue books that came back. The last one leans. */
function Shelf() {
  let x = 4
  return (
    <svg viewBox="0 0 150 66" preserveAspectRatio="xMidYMax meet" className="min-h-0 w-full flex-1" role="img" aria-label="A shelf of fourteen books, eight of them returned this spring">
      {SPINES.map(([w, h, back], i) => {
        const at = x
        x += w + 1.5
        const lean = i === SPINES.length - 1
        return (
          <g key={i} transform={lean ? `rotate(-11 ${at + w} 62)` : undefined}>
            <rect x={at} y={62 - h} width={w} height={h} rx={1.6} fill={back ? (i % 3 === 0 ? tile.accent : tile.accent2) : tile.on4} />
            {/* the bands on a spine */}
            <rect x={at + 1.4} y={62 - h + 7} width={w - 2.8} height={0.9} fill={tile.bg} opacity={back ? 0.7 : 0.9} />
            <rect x={at + 1.4} y={62 - h + 9.6} width={w - 2.8} height={0.9} fill={tile.bg} opacity={back ? 0.7 : 0.9} />
          </g>
        )
      })}
      <rect x="0" y="62" width="150" height="1.6" rx="0.8" fill={tile.on3} />
    </svg>
  )
}

/* ─── the page ────────────────────────────────────────────────────────────── */

function Board() {
  return (
    <Bento id="board" row={84}>
      <Tile id="t-title" c={6} r={4} at={[1, 1]} cm={8} rm={4} rs={4} look="hero" to="changed" label="Six months without late fees: go to What we changed">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-[18px] font-medium opacity-75">
          City Library · Read-out · June 2027
        </div>
        <h1 className="mt-auto max-w-[9em] leading-[0.98] font-normal tracking-[-0.04em] text-balance" style={{ fontSize: 'clamp(32px, min(11cqw, 22cqh), 76px)' }}>
          Six months without late fees
        </h1>
        <p className="mt-[1em] max-w-[27em] leading-[1.4] text-pretty opacity-80" style={{ fontSize: 'clamp(14.5px, 3.3cqw, 19px)' }}>
          We stopped charging for late books in January. More of them came back, and nobody lost their card over one.
        </p>
      </Tile>
      <Tile id="t-slip" c={3} r={4} at={[7, 1]} cm={4} rm={4} cs={2} rs={4} to="changed" label="A book nine days late now owes nothing: go to What we changed">
        <TileLabel sub="Nine days late. Owed: nothing.">The slip in the back</TileLabel>
        <div className="mt-4 flex min-h-0 flex-1">
          <DueSlip />
        </div>
      </Tile>
      <Tile id="t-back" c={3} r={2} at={[10, 1]} cm={4} rm={2} cs={2} rs={2} to="back" label="31% more overdue books returned: go to What came back">
        <BigNumber num="31" pre="+" unit="%" label="overdue books returned" />
      </Tile>
      <Tile id="t-shelf" c={3} r={2} at={[10, 3]} cm={4} rm={2} cs={2} rs={2} to="back" label="4,120 long-overdue books came back: go to What came back">
        <TileLabel sub="a year or more overdue">4,120 came home</TileLabel>
        <div className="mt-3 flex min-h-0 flex-1">
          <Shelf />
        </div>
      </Tile>
      <Tile id="t-cost" c={4} r={2} cm={4} rm={2} rs={2} look="tone" tone="warn" to="cost" label="£41k of fines given up: go to What it cost">
        <TileLabel sub="1.1% of the budget, and falling for years">Fines we gave up</TileLabel>
        <TileNumber pre="£" unit="k" className="mt-auto">
          41
        </TileNumber>
      </Tile>
      <Tile id="t-quote" c={4} r={2} cm={4} rm={2} rs={3} to="back" label="A reader on coming back: go to What came back">
        <Quote by="Reader, Northside branch" tone="teal">
          I had not been in for two years because of one book.
        </Quote>
      </Tile>
      <Tile id="t-cards" c={4} r={1} cm={4} rm={1} rs={1} look="ink" to="changed" label="No card is blocked for a late book: go to What we changed">
        <Line icon={LibraryBig}>No card blocked</Line>
      </Tile>
      <Tile id="t-next" c={4} r={1} cm={4} rm={1} rs={1} to="cost" label="The council votes on 14 September: go to What it cost">
        <Line>Council votes 14 Sep</Line>
      </Tile>
    </Bento>
  )
}

export default function BoardExample() {
  return (
    <Page
      lead={<Board />}
      topline={
        <span className="flex items-center gap-2.5">
          Nap kit example: a board in front <Tag>Sample</Tag>
        </span>
      }
      divider="Full read-out"
      back={{ to: 'board', label: 'Summary' }}
    >
      <Section id="changed" index="What we changed" title="A late book costs nothing, and blocks nothing">
        <Prose>
          <p>
            Until January a late book cost 25p a day, and a card with more than £10 owing was blocked. Since then a late book gets two reminders and nothing else. A book that is <strong>six weeks late</strong> is
            marked lost and billed at cost, and that bill disappears when the book comes back.
          </p>
        </Prose>
        <KeyValue
          cols={2}
          items={[
            { k: 'Started', v: '4 January 2027', note: 'all eleven branches' },
            { k: 'Reminders', v: 'Day 3 and day 14', note: 'email or text' },
            { k: 'Marked lost', v: 'After six weeks' },
            { k: 'Old debts', v: 'Cleared', note: '£212k on 9,300 cards' },
          ]}
        />
      </Section>

      <Section id="back" index="What came back" title="More books, and more people">
        <Prose>
          <p>
            Overdue books returned within six weeks went from 71% to 93%. The surprise was the old ones: 4,120 books more than a year overdue came back once there was no bill waiting at the desk.
          </p>
        </Prose>
        <Figure title="Cards used again after a year or more away" meta="per month" caption="The peak is the month the old debts were cleared.">
          <div className="flex h-[120px] items-end gap-[3%]" role="img" aria-label="Returning cards per month: about 300 before January, 2,140 in January, settling near 900">
            {[310, 290, 330, 2140, 1480, 1120, 960, 910].map((v, i) => (
              <div key={i} className="flex-1 rounded-t-[4px]" style={{ height: `${(v / 2140) * 100}%`, background: i < 3 ? 'rgb(var(--ink) / 0.14)' : 'var(--teal)' }} />
            ))}
          </div>
        </Figure>
        <Callout kind="good" title="The fear did not happen">
          Books are not kept longer: the median loan is still 16 days.
        </Callout>
      </Section>

      <Section id="cost" index="What it cost" title="£41k a year, against what it took to collect it">
        <Compare
          emphasis={1}
          labelHeader="Per year"
          columns={[{ label: 'With fines' }, { label: 'Without', sub: 'recommended', tone: 'teal' }]}
          rows={[
            { label: 'Fines income', cells: ['£41k', '£0'] },
            { label: 'Desk time on fines', cells: ['≈ 1,900 hours', 'None'], note: 'Taking payments, disputes, waivers.' },
            { label: 'Books replaced', cells: ['£58k', '≈ £44k'], note: 'Second column is the first half-year, doubled.' },
          ]}
        />
        <Callout kind="question" title="Does the council make it permanent?">
          The pilot ends in December. The vote is on 14 September.
        </Callout>
        <p className="text-[12.5px] leading-[1.5] text-faint">Sample content: the library, its numbers and the quote are invented to show the layout.</p>
      </Section>
    </Page>
  )
}
