'use client'

// The page loader's switch (slice 51; the bar itself is in globals.css).
// Same-origin links and form posts only; a new tab, a download, a
// modified click or a jump within the page shows nothing. `pageshow`
// clears it when the back button restores a page from memory.
// A form that really posts (no handler took it over: the check runs after
// the event, once React has had its turn) is marked aria-busy, so a second
// tap sends nothing (globals.css); `pageshow` clears that too. Escape
// closes the phone menu and gives focus back to its button (slice 80).
// .ngz-pronta says the first screen has fully arrived (or 3 s have gone by):
// pictures a phone cannot see yet wait for it (page.module.css, slice 85).
const LOADER = `(function(){var d=document.documentElement;function on(){d.classList.add('ngz-loading')}
document.addEventListener('click',function(e){if(e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a||(a.target&&a.target!=='_self')||a.hasAttribute('download'))return;
var u=new URL(a.href,location.href);if(u.origin!==location.origin)return;
if(u.pathname===location.pathname&&u.search===location.search&&u.hash)return;on()});
document.addEventListener('submit',function(e){if(e.defaultPrevented)return;on();var f=e.target;
setTimeout(function(){if(!e.defaultPrevented&&f.setAttribute)f.setAttribute('aria-busy','true')},0)});
document.addEventListener('keydown',function(e){if(e.key!=='Escape')return;var m=document.querySelector('details[open][data-menu]');
if(m){m.removeAttribute('open');var s=m.querySelector('summary');if(s)s.focus()}});
function pronta(){d.classList.add('ngz-pronta')}
addEventListener('load',pronta);setTimeout(pronta,3000);
addEventListener('pageshow',function(){d.classList.remove('ngz-loading');
document.querySelectorAll('form[aria-busy]').forEach(function(f){f.removeAttribute('aria-busy')})})})();`

/**
 * The script above, inline in the HTML of every page, so it works before any
 * other JavaScript arrives. A client component only so that the script is in
 * the document once: a server component's output is written twice (the HTML
 * and its payload), and that kilobyte took pages past the first 14 KB, a
 * round trip before the first paint (slice 90, measured).
 */
export function PageLoader() {
  // A constant, not user data: safe under the CSP's 'unsafe-inline'.
  return <script dangerouslySetInnerHTML={{ __html: LOADER }} />
}
