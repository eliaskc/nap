# Making a good nap

How to make a page people want to open: a report, a write-up, an explainer, a prototype. Dashboards have their own topic (`dashboards`).

## Start from the kit

For a page that is mostly content, start from this Nap's kit: a ready React project with components, charts, diagrams, and this Nap's look. Read the `kit` topic, then:

    node /tmp/nap-publish.mjs kit <dir> && cd <dir> && pnpm install   # npm install if pnpm is missing
    pnpm build                                                        # → dist/index.html

- The kit gives you parts and a look, not a layout. Arrange them for what the page has to do, and build your own components when the kit has nothing that fits. Add libraries when a page needs them.
- Plain HTML is fine without Node, and for a page that is a single canvas or a game. You may also skip the kit for a page that needs a look of its own.
- When you update a nap that was built another way, keep its approach unless the user wants it rebuilt.

## The page

1. Write for someone who opens the link cold, but do not explain what they already know.
2. Lead with what matters most. Let detail be found, behind disclosures, tabs, or a click, rather than pushed at the reader.
3. Show how things work, do not just name them: a flow, a mechanism, or a difference between options is usually a diagram, not a list. When the subject is physical or spatial, show it that way.
4. Every structure should say something true. Numbers, cards, colour, and motion carry meaning, or they go.
5. Use only real content. Mark anything derived or illustrative as such.
6. Readability and a clear hierarchy come first. The page is finished at rest, readable in light and dark, and on a phone.
7. Give the page character where seeing beats reading, and keep everything around it calm. Content is there when the page opens; motion shows a change.

## How the page opens

A page from the kit opens, and is laid out, in one of three ways. Pick one for the whole page.

- **Plain** is the default and the cheapest: a title, a lede, and sections in a column with an index beside them. Most pages should be this. It is not the lesser choice.
- **A board in front**: the page opens on a board of tiles, the few things worth seeing first, each in its own cell. The title is in the largest tile and nothing sits above the board but one quiet line. What follows the board may be long, short or nothing at all.
- **Tiles woven into the body**: a plain page where some sections set their words beside a few tiles, because there the words and the pictures are read together. Other sections of the same page stay plain.

Do not put a board in front of a page that also weaves tiles into its sections. A board is not a summary that needs a conclusion, and it is not for one kind of content: it can present a result, a plan, a person, a place or a product.

## Tiles are designed, not filled in

Aim for an Apple-level bento: every tile composed and finished with the care of a keynote slide, on a page people still read for its content. That level of craft is the aim whenever a page has tiles, not an extra.

- A tile shows one thing, and shows it well. The best picture is usually the subject itself made visible: the object, the control, the document or the screen the page is about, drawn for that one tile. Ask what the thing looks like in the world, and draw that.
- A generic chart, a progress ring or an icon dropped in a cell is rarely it: it tells the reader nothing that the number beside it does not.
- Design each tile on its own: what it says, which detail makes the thing recognisable, how it sits in its cell at every width. Then look at the board as a whole: one tile leads, and no two neighbours are the same kind of picture.
- A plain number or one sentence is a fine tile when the number or the sentence is the point. Not every tile needs a drawing; every tile needs the same finish.
- The recipes in the `kit` topic (a ring, dots, bars, a curve) are starting points for when the subject really is a share, a count or a trend. They are not a list to choose from.

How to build a board and draw in a tile is in the `kit` topic (Bento); the kit's `src/examples/BoardExample.tsx` and `WovenExample.tsx` are small whole pages to read first.

## Themes

A Nap may have more than one theme, such as a plain one and a more expressive one. A page built from the kit's tokens works in all of them, and each viewer picks theirs in the Nap bar (`kit` topic, Theme). Leave a page switchable unless it has its own colours or art; then build it for one theme only.
