/** Text, not code this package runs: scripts of ours that go into an isolated page (`isolated-page.ts`). */
import { isolatedPage } from "./isolated-page";

/**
 * Run first in an isolated page (a script for its `<head>`): in-memory stand-ins for `localStorage`, `sessionStorage`
 * and `document.cookie`. With no storage of its own, a page that touches them threw before drawing anything. What the
 * page does after it stays as it wrote it.
 */
export const STORAGE_STANDINS = `<script>(function(){
function mem(){var d={};return{getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d={}},key:function(i){var k=Object.keys(d)[i];return k===undefined?null:k},get length(){return Object.keys(d).length}}}
["localStorage","sessionStorage"].forEach(function(n){try{void window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
try{void document.cookie}catch(e){try{Object.defineProperty(document,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(_){}}
})();</script>`;

/**
 * Draws an app's page out of its parts (`AppPageParts`), in the order of `scripts`. Each script is a text of its own, so
 * that one can't end another.
 */
export const DRAW_APP_PAGE = `function (page) {
var root = document.documentElement; root.lang = page.start.appLanguage; root.dataset.theme = page.start.look.theme;
function put(tag, text) { var el = document.createElement(tag); el.textContent = text; document.head.append(el); }
page.styles.forEach(function (text) { put("style", text); });
page.scripts.forEach(function (text) { put("script", text); });
agentesKit.open(page.start);
}`;

/** An app's page as a document of its own, for the phone's web view: `parts` is their JSON, with no tag in it. */
export const appPageText = (parts: string, head: string) =>
  isolatedPage(
    `${head}${STORAGE_STANDINS}</head><body><script>(function (draw, page) {
addEventListener("load", function () { setTimeout(function () { draw(page); }); });
})(${DRAW_APP_PAGE}, ${parts});</script></body></html>`,
  );
