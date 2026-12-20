/**
 * A page with tiles woven into the body: a normal page (title, index, sections) where two
 * sections set their text beside tiles (`Bento` with `TileText`), and the third stays plain.
 * No board in front: a page has one or the other. Sample content, invented.
 *
 * The two drawings (`CodeBoxes`, `Inbox`) are this page's own: the control and the screen the
 * text talks about, drawn to be recognised at a glance. `pnpm dev` → /?woven, or `pnpm build:woven`.
 */
import { BigNumber, Bento, Callout, Facts, Lede, Page, Quote, Section, Steps, Tag, Tile, TileLabel, TileText, Title, tile } from '@/kit'

/* ─── this page's drawings ────────────────────────────────────────────────── */

/** The six-box code field, half typed: three digits in, the caret in the fourth box. */
function CodeBoxes() {
  const typed = ['4', '1', '8']
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center gap-[1.8cqw]" role="img" aria-label="A six-digit code field with 4, 1, 8 typed and the cursor in the fourth box">
      {Array.from({ length: 6 }, (_, i) => {
        const active = i === typed.length
        return (
          <div
            key={i}
            className="relative grid aspect-[5/6] max-h-full min-w-0 flex-1 place-items-center rounded-[2.4cqw] tabular-nums"
            style={{
              // a gap after the third box, as on the real field
              marginRight: i === 2 ? '2.6cqw' : undefined,
              background: i < typed.length ? tile.on4 : 'transparent',
              boxShadow: active ? `0 0 0 2px ${tile.accent}, 0 0 0 5px ${tile.accent2}` : `inset 0 0 0 1px ${tile.on4}`,
              fontSize: 'clamp(18px, 8.6cqw, 40px)',
              color: tile.on,
            }}
          >
            {typed[i]}
            {active && <span className="h-[46%] w-[2px] rounded-full" style={{ background: tile.accent }} />}
          </div>
        )
      })}
    </div>
  )
}

/** The inbox as the reader sees it: the code is in the subject, so the mail never has to be opened. */
function Inbox() {
  const row = 'flex items-center gap-[3.2cqw] py-[1.8cqw]'
  const bar = (w: string) => <span className="block h-[2.2cqw] max-h-[9px] rounded-full" style={{ width: w, background: tile.on4 }} />
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center" role="img" aria-label="An inbox: the newest mail is from Fieldnote, subject 418 203 is your sign-in code">
      <div className={row}>
        <span className="size-[2.4cqw] max-h-2.5 max-w-2.5 shrink-0 rounded-full" style={{ background: tile.accent }} />
        <span className="grid size-[9cqw] max-h-9 max-w-9 shrink-0 place-items-center rounded-full font-medium" style={{ background: tile.accent, color: tile.bg, fontSize: 'clamp(11px, 4.2cqw, 16px)' }}>
          F
        </span>
        <span className="min-w-0 flex-1" style={{ fontSize: 'clamp(12px, 3.9cqw, 15px)' }}>
          <span className="flex items-baseline justify-between gap-3">
            <span className="font-medium" style={{ color: tile.on }}>
              Fieldnote
            </span>
            <span style={{ color: tile.on3, fontSize: '0.86em' }}>now</span>
          </span>
          <span className="block truncate" style={{ color: tile.on }}>
            <span className="tabular-nums font-medium">418 203</span> is your sign-in code
          </span>
        </span>
      </div>
      {['62%'].map((w) => (
        <div key={w} className={`${row} border-t`} style={{ borderColor: tile.on4 }}>
          <span className="size-[2.4cqw] max-h-2.5 max-w-2.5 shrink-0" />
          <span className="size-[9cqw] max-h-9 max-w-9 shrink-0 rounded-full" style={{ background: tile.on4 }} />
          <span className="flex min-w-0 flex-1 flex-col gap-[1.8cqw]">
            {bar('34%')}
            {bar(w)}
          </span>
        </div>
      ))}
    </div>
  )
}

/* ─── the page ────────────────────────────────────────────────────────────── */

export default function WovenExample() {
  return (
    <Page>
      <Title
        eyebrow={
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            Nap kit example: tiles woven into the body <Tag>Sample</Tag>
          </span>
        }
      >
        Sign in with a code, not a password
      </Title>
      <Lede>
        Since March, Fieldnote sends a six-digit code instead of asking for a password. <strong>Failed sign-ins fell by more than a third</strong>, and password-reset mail, once our most-sent message, is gone.
      </Lede>
      <Facts
        items={[
          { value: '2 March', label: 'switched on' },
          { value: '184,000', label: 'sign-ins since' },
          { value: '10 min', label: 'a code lasts' },
        ]}
      />

      <Section index="How it works" title="Type your address, read six digits, done">
        <Bento row={80}>
          <TileText c={5} r={4}>
            <p>
              You enter your email address and we send a code. The code is the first thing in the subject line, so on a phone it is readable from the notification and the mail never has to be opened.
            </p>
            <p>
              The field takes the digits as you type or paste them, and signs you in on the sixth. A code works once and lasts <strong>ten minutes</strong>.
            </p>
          </TileText>
          <Tile c={7} r={2} at={[6, 1]} cm={8} rm={2} rs={2}>
            <TileLabel sub="Paste works too. It signs in on the sixth digit.">The field</TileLabel>
            <div className="mt-3 flex min-h-0 flex-1">
              <CodeBoxes />
            </div>
          </Tile>
          <Tile c={7} r={2} at={[6, 3]} cm={8} rm={2} rs={2}>
            <TileLabel>What arrives</TileLabel>
            <div className="mt-2 flex min-h-0 flex-1">
              <Inbox />
            </div>
          </Tile>
        </Bento>
      </Section>

      <Section index="What changed" title="Fewer people stuck at the door">
        <Bento row={80}>
          <Tile c={4} r={3} cm={4} rm={3} cs={2} rs={3}>
            <BigNumber num="38" pre="−" unit="%" label="failed sign-ins" sub="11.2% → 6.9%" />
          </Tile>
          <Tile c={4} r={3} cm={4} rm={3} cs={2} rs={3} look="tone" tone="good">
            <BigNumber num="0" label="password resets" sub="was 3,100 a week" fade={false} />
          </Tile>
          <TileText c={4} r={3}>
            <p>Most failures were never wrong passwords. They were people who had forgotten which password, tried three, and gave up before the reset mail came.</p>
            <p>With a code there is nothing to remember, so there is nothing to get wrong.</p>
          </TileText>
          <Tile c={12} r={2} cm={8} rm={2} rs={3}>
            <Quote by="Support, week 3" tone="teal">
              We used to answer forty “can’t log in” mails a day. Yesterday it was six.
            </Quote>
          </Tile>
        </Bento>
      </Section>

      <Section index="What is left" title="Three things before we remove passwords for good">
        <Steps
          items={[
            { title: 'Shared inboxes', body: 'Teams that sign in from one address need a second way: a passkey per person.', meta: 'April' },
            { title: 'Slow mail', body: 'One code in fifty takes over a minute to arrive. We are adding a second sender.', meta: 'April', tone: 'warn' },
            { title: 'Remove the password field', body: 'Still there behind “Use a password instead”. 4% of sign-ins use it.', meta: 'June' },
          ]}
        />
        <Callout kind="note" title="This section is plain on purpose">
          A list of steps reads better in the column than beside tiles. Weave only where words and pictures are read together.
        </Callout>
        <p className="text-[12.5px] leading-[1.5] text-faint">Sample content: the product, its numbers and the quote are invented to show the layout.</p>
      </Section>
    </Page>
  )
}
