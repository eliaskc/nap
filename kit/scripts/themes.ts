/**
 * The page's themes, from theme.json, for the kit's build (vite.config.ts).
 *
 * theme.json names the themes and the default. A theme can have a season,
 * `"season": { "from": "advent" | "MM-DD", "to": "MM-DD" }` (both days included, in the viewer's
 * time zone; "advent" is the first Sunday of Advent). In its season it is the page's default and
 * one of the choices; outside it, it is not offered and the page shows the normal default.
 * The season is worked out when the page opens, so a published page follows the calendar.
 */

export type Season = { from: string; to: string }
export type Theme = { id: string; label: string; season?: Season }
export type ThemeFile = { default: string; themes: Array<Theme> }

const DAY = /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

/** Throws on a theme.json the build cannot use. */
export function checkThemes(file: ThemeFile) {
  const ids = file.themes.map((theme) => theme.id)
  if (!ids.includes(file.default)) throw new Error(`theme.json: the default "${file.default}" is not one of its themes`)
  for (const theme of file.themes) {
    if (!/^[a-z][a-z0-9-]*$/.test(theme.id)) throw new Error(`theme.json: "${theme.id}" is not a theme id (lowercase letters, digits, "-")`)
    if (/[,=]/.test(theme.label)) throw new Error(`theme.json: the label "${theme.label}" may not contain "," or "="`)
    if (theme.season === undefined) continue
    const { from, to } = theme.season
    if (from !== 'advent' && !DAY.test(from)) throw new Error(`theme.json: ${theme.id}'s season starts on "${from}"; use "advent" or MM-DD`)
    if (!DAY.test(to)) throw new Error(`theme.json: ${theme.id}'s season ends on "${to}"; use MM-DD`)
    if (theme.id === file.default) throw new Error(`theme.json: the default "${theme.id}" cannot have a season`)
  }
}

/**
 * What goes in <head> for the themes: nothing for one theme, the <meta name="nap-themes"> list
 * for several, and for seasonal themes a script that picks the default and writes that list when
 * the page opens. Its meta gets `data-until` (ms since 1970) while a season is on, so Nap keeps a
 * person's other choice only until the season ends.
 */
export function themesHead(file: ThemeFile): { theme: string; head: string } {
  const plain = file.themes.every((theme) => !theme.season)
  if (plain) {
    const list = file.themes.map((theme) => `${theme.id}=${theme.label}`).join(',')
    return { theme: file.default, head: file.themes.length > 1 ? `<meta name="nap-themes" content="${list}" />` : '' }
  }
  const themes = file.themes.map((theme) => (theme.season ? [theme.id, theme.label, theme.season.from, theme.season.to] : [theme.id, theme.label]))
  return { theme: file.default, head: `<script>${SEASON_SCRIPT.replace('THEMES', JSON.stringify(themes)).replace('DEFAULT', JSON.stringify(file.default))}</script>` }
}

/** Runs in the page's <head>, before it paints. Exported for the tests. */
export const SEASON_SCRIPT = `(function(T,D){var R=document.documentElement,now=new Date(),cur=D,until=0;
function day(s,y){if(s==="advent"){var c=new Date(y,11,25),w=c.getDay();return new Date(y,11,4-(w===0?7:w))}return new Date(y,+s.slice(0,2)-1,+s.slice(3))}
function end(t){for(var y=now.getFullYear()-1;y<=now.getFullYear();y++){var a=day(t[2],y),b=day(t[3],y);if(b<a)b=day(t[3],y+1);b=new Date(b.getFullYear(),b.getMonth(),b.getDate()+1);if(now>=a&&now<b)return b.getTime()}return 0}
var list=T.filter(function(t){if(t.length<4)return true;var e=end(t);if(e&&!until){cur=t[0];until=e}return e>0});
R.setAttribute("data-theme",cur);
if(list.length>1){var m=document.createElement("meta");m.name="nap-themes";m.content=list.map(function(t){return t[0]+"="+t[1]}).join(",");if(until)m.setAttribute("data-until",String(until));document.head.appendChild(m)}
})(THEMES,DEFAULT)`