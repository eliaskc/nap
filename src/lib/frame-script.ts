/**
 * The script Nap adds first to every page it shows in a frame below its page at <root>/<name>:
 * naps in Nap's sandboxed frame (artifact-viewer.ts) and naps on their own host
 * (site-serving.ts). It runs in the nap's page and talks to Nap's page (`viewerOrigin`) with
 * postMessage; the viewer script (nap-toolbar.ts) is the other end.
 *
 * - Tell the viewer the page's path (below `prefix`), title, and icon links, so the address bar
 *   and the tab follow. A nap on its own host is another origin than Nap's page, which cannot load
 *   its files, so its icons are sent as data: URLs (`inlineIcons`).
 * - Themes: a page that lists its themes in <meta name="nap-themes" content="id=Label,…"> and
 *   styles them by <html data-theme> can switch. Tell the viewer the list, and set the theme the
 *   viewer asks for: at the start through the frame's name ("nap-theme:<id>", before the page
 *   paints), later by message. A page whose default is seasonal (kit/scripts/themes.ts) puts the
 *   season's end on the meta tag as data-until, and the viewer keeps another choice only until then.
 * - `memoryStorage`: an opaque origin has no localStorage or sessionStorage, and touching them
 *   throws. Give the page in-memory stand-ins, so it works. Data does not last after a reload;
 *   naps in the frame that need that use window.nap.db.
 * - `sealed`: a sealed nap (network.ts) has no popups. A click on a link to another site asks the
 *   viewer to open it (nap:open), which asks the person first. It is a convenience, not a
 *   boundary: the page may post the same message itself.
 */
export function frameScript(
  prefix: string,
  viewerOrigin: string,
  options: { memoryStorage: boolean; inlineIcons: boolean; sealed?: boolean },
) {
  return `(function(){var P=${JSON.stringify(prefix)},O=${JSON.stringify(viewerOrigin)},I=${options.inlineIcons ? "true" : "false"};
${
  options.memoryStorage
    ? `function mem(){var m=new Map();return{get length(){return m.size},key:function(i){var k=Array.from(m.keys())[i];return k===undefined?null:k},getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},setItem:function(k,v){m.set(String(k),String(v))},removeItem:function(k){m.delete(String(k))},clear:function(){m.clear()}}}
["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(e2){}}});
`
    : ""
}if(window.parent===window)return;
var C={};
function icons(done){var links=Array.prototype.slice.call(document.querySelectorAll('link[rel~="icon"]'));if(!I)return done(links.map(function(l){return{href:l.href,type:l.type,sizes:l.getAttribute("sizes")||""}}));var out=[],left=links.length;if(!left)return done(out);links.forEach(function(l,i){var h=l.href;function put(d){out[i]=d?{href:d,type:l.type,sizes:l.getAttribute("sizes")||""}:null;if(--left===0)done(out.filter(Boolean))}if(/^data:image\\//.test(h))return put(h);if(h in C)return put(C[h]);fetch(h).then(function(r){return r.ok?r.blob():null}).then(function(b){if(!b||b.size>65536||!/^image\\//.test(b.type))return null;return new Promise(function(ok){var f=new FileReader();f.onload=function(){ok(String(f.result))};f.onerror=function(){ok(null)};f.readAsDataURL(b)})}).then(function(d){C[h]=d;put(d)},function(){C[h]=null;put(null)})})}
function post(){try{var p=location.pathname;if(P&&p.indexOf(P)===0)p=p.slice(P.length)||"/";var m={type:"nap:location",path:p+location.search+location.hash,title:document.title};icons(function(list){m.icons=list;try{parent.postMessage(m,O)}catch(e){}})}catch(e){}}
["pushState","replaceState"].forEach(function(n){var o=history[n];history[n]=function(){var r=o.apply(this,arguments);post();return r}});
addEventListener("popstate",post);addEventListener("hashchange",post);
addEventListener("DOMContentLoaded",function(){post();var t=document.querySelector("title");if(t)new MutationObserver(post).observe(t,{childList:true,characterData:true,subtree:true})});
post();
var R=document.documentElement,themes=null,until=0,want=/^nap-theme:/.test(window.name)?window.name.slice(10):"";
function setTheme(id){if(!themes||!themes.some(function(t){return t.id===id}))return;R.setAttribute("data-theme",id);try{parent.postMessage({type:"nap:themes",themes:themes,current:id,until:until},O)}catch(e){}}
function findThemes(){if(themes)return true;var m=document.querySelector('meta[name="nap-themes"]');if(!m)return false;themes=(m.getAttribute("content")||"").split(",").map(function(p){var i=p.indexOf("="),id=(i<0?p:p.slice(0,i)).trim();return{id:id,label:(i<0?id:p.slice(i+1)).trim().slice(0,40)||id}}).filter(function(t){return/^[a-z][a-z0-9-]{0,31}$/.test(t.id)}).slice(0,12);until=Number(m.getAttribute("data-until"))||0;var now=R.getAttribute("data-theme")||"";if(want&&want!==now&&themes.some(function(t){return t.id===want}))setTheme(want);else try{parent.postMessage({type:"nap:themes",themes:themes,current:now,until:until},O)}catch(e){}return true}
if(!findThemes()){var mo=new MutationObserver(function(){if(findThemes())mo.disconnect()});mo.observe(R,{childList:true,subtree:true});addEventListener("DOMContentLoaded",function(){findThemes();mo.disconnect()})}
addEventListener("message",function(e){if(e.source!==parent||e.origin!==O)return;var d=e.data;if(d&&d.type==="nap:theme"&&typeof d.theme==="string"){want=d.theme;setTheme(d.theme)}});
${
  options.sealed
    ? `function open(e){if(e.defaultPrevented||e.button>1||!e.target||!e.target.closest)return;var a=e.target.closest("a[href],area[href]");if(!a)return;var u;try{u=new URL(a.getAttribute("href"),document.baseURI)}catch(x){return}if(u.origin===location.origin||!/^https?:$/.test(u.protocol))return;e.preventDefault();try{parent.postMessage({type:"nap:open",url:u.href},O)}catch(x){}}
addEventListener("click",open);addEventListener("auxclick",open);
`
    : ""
}})();`;
}
