/**
 * Marcador que corre dentro da página isolada. Um toque assinala um bloco, outro tira.
 * Fala com a app só por mensagens; não tem acesso a mais nada.
 */
export const PICKER = String.raw`(function(){
"use strict";
// Isolada, a página não tem onde guardar nada: sem isto, muitos temas param com um erro.
try{window.localStorage.length}catch(e){var mem=function(){var m={};return{getItem:function(k){return k in m?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null},get length(){return Object.keys(m).length}}};
["localStorage","sessionStorage"].forEach(function(n){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(x){}})}
try{document.cookie}catch(e){try{Object.defineProperty(document,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(x){}}
var KNOWN=/review|loox|judgeme|jdgm|stamped|okendo|yotpo|trustpilot|testimonial|size-?chart|size-?guide|gallery|swatch|variant|bundle|kaching|accordion|collapsible|faq|trust|badge|guarantee|related|recommend|announcement|countdown|icon-with-text|multicolumn|image-with-text/i;
var marking=true,marks=[];
var say=function(m){m.pp=1;parent.postMessage(m,"*")};
var hint=function(e){return (e.id||"")+" "+(typeof e.className==="string"?e.className:"")+" "+e.tagName.toLowerCase()};
var esc=function(s){return CSS.escape(s)};
function path(e){var p=[];for(var n=e;n&&n!==document.body&&n.nodeType===1;n=n.parentElement){if(n.id&&document.querySelectorAll("#"+esc(n.id)).length===1){p.unshift("#"+esc(n.id));return p.join(">")}
var t=n.tagName.toLowerCase(),i=1;for(var s=n.previousElementSibling;s;s=s.previousElementSibling)if(s.tagName===n.tagName)i++;p.unshift(t+":nth-of-type("+i+")")}return "body>"+p.join(">")}
var find=function(s){try{return document.querySelector(s)}catch(e){return null}};
function chain(e){var out=[];for(var n=e;n&&n!==document.body&&n!==document.documentElement;n=n.parentElement){var r=n.getBoundingClientRect();if(r.width>=40&&r.height>=16)out.push(n)}return out}
function pick(e){var all=chain(e),vw=innerWidth,best=null;
for(var i=0;i<all.length;i++){var r=all[i].getBoundingClientRect();if(r.height<=2600&&r.width>=vw*0.3&&KNOWN.test(hint(all[i])))best=all[i]}
if(best)return best;
for(i=0;i<all.length;i++){r=all[i].getBoundingClientRect();if(r.width>=vw*0.55&&r.height>=60)return r.height<=1600?all[i]:(all[i-1]||all[i])}
return all[all.length-1]||e}
var KEYS=["display","flexDirection","gap","gridTemplateColumns","justifyContent","alignItems","textAlign","fontSize","fontWeight","lineHeight","color","backgroundColor","border","borderRadius","padding","margin","boxShadow","position","overflowX","aspectRatio","textTransform"];
var PLAIN=/^(none|normal|auto|static|visible|start|0px|rgba\(0, 0, 0, 0\)|0px none .*|row|inline|block)$/;
function shape(root){var left=110;return(function walk(e,d){if(left--<=0||d>10)return null;var r=e.getBoundingClientRect(),c=getComputedStyle(e);if(c.display==="none"||(!r.width&&!r.height))return null;
var o={t:e.tagName.toLowerCase(),c:typeof e.className==="string"?e.className.slice(0,80):"",w:Math.round(r.width),h:Math.round(r.height),s:{},k:[]};
KEYS.forEach(function(k){var v=c[k];if(v&&!PLAIN.test(v)&&!/url\(/.test(v))o.s[k]=v});
var t="";e.childNodes.forEach(function(n){if(n.nodeType===3)t+=n.nodeValue});t=t.replace(/\s+/g," ").trim();if(t)o.x=t.slice(0,24);
var seen={};Array.prototype.forEach.call(e.children,function(k){if(/^(SCRIPT|STYLE|LINK|TEMPLATE|PATH|G)$/i.test(k.tagName))return;var id=k.tagName+"|"+(typeof k.className==="string"?k.className:"");seen[id]=(seen[id]||0)+1;if(seen[id]>3)return;var s=walk(k,d+1);if(s)o.k.push(s)});
return o})(root,0)}
var layer=null,boxes=[];
// A moldura vai por cima da página: por dentro do bloco, as fotografias tapavam-na.
function place(){var on=document.querySelectorAll("[data-pp-mark]");if(!layer||!layer.isConnected){layer=document.createElement("div");layer.style.cssText="position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden";document.documentElement.appendChild(layer);boxes=[]}
while(boxes.length<on.length){var d=document.createElement("div");d.style.cssText="position:absolute;box-sizing:border-box;border:4px solid #2563eb;background:rgba(37,99,235,.14);border-radius:4px";layer.appendChild(d);boxes.push(d)}
while(boxes.length>on.length)boxes.pop().remove();
boxes.forEach(function(d,i){var r=on[i].getBoundingClientRect();d.style.left=Math.max(0,r.left)+"px";d.style.top=r.top+"px";d.style.width=Math.min(innerWidth,r.right)-Math.max(0,r.left)+"px";d.style.height=r.height+"px"})}
function paint(){document.querySelectorAll("[data-pp-mark]").forEach(function(e){e.removeAttribute("data-pp-mark")});marks.forEach(function(s){var e=find(s);if(e)e.setAttribute("data-pp-mark","")});place()}
function send(e,was){var r=e.getBoundingClientRect(),h="",n=e;for(var i=0;i<3&&n&&n!==document.body;i++,n=n.parentElement)h+=" "+hint(n);e.querySelectorAll("[class],[id]").forEach(function(x,i){if(i<25)h+=" "+hint(x)});
var s=path(e);marks=marks.filter(function(m){return m!==was&&m!==s});marks.push(s);paint();say({type:"mark",selector:s,was:was||"",hint:hint(e).slice(0,200)+" "+h.slice(0,1500),width:Math.round(r.width),height:Math.round(r.height),view:innerWidth,shape:shape(e)})}
addEventListener("click",function(ev){if(!ev.isTrusted)return;var t=ev.target;if(!t||t.nodeType!==1)return;
if(!marking){if(t.closest&&t.closest("a[href]"))ev.preventDefault();return}
ev.preventDefault();ev.stopImmediatePropagation();
var on=t.closest("[data-pp-mark]");if(on){var s=marks.filter(function(m){return find(m)===on})[0];if(s){marks=marks.filter(function(m){return m!==s});paint();say({type:"unmark",selector:s})}return}
send(pick(t))},true);
["mousedown","mouseup","pointerdown","pointerup","touchend"].forEach(function(n){addEventListener(n,function(e){if(marking)e.stopImmediatePropagation()},true)});
addEventListener("submit",function(e){e.preventDefault()},true);
addEventListener("message",function(ev){if(ev.source!==parent)return;var m=ev.data;if(!m||m.pp!==1)return;
if(m.type==="mode")marking=!!m.marking;
if(m.type==="marks"){marks=(m.list||[]).slice(0,40);paint()}
if(m.type==="show"){var e=find(m.selector);if(e)e.scrollIntoView({block:"center",behavior:"smooth"})}
if(m.type==="bigger"||m.type==="smaller"){var c=find(m.selector);if(!c)return;var r=c.getBoundingClientRect(),n=null;
if(m.type==="bigger"){for(n=c.parentElement;n&&n!==document.body;n=n.parentElement){var q=n.getBoundingClientRect();if(q.height>r.height+8||q.width>r.width+8)break}if(n===document.body)n=null}
else{var list=[c.firstElementChild],seen=0;while(list.length&&seen++<60){var x=list.shift();if(!x)continue;var y=x.getBoundingClientRect();if(y.height>=40&&y.width>=60&&(y.height<r.height-8||y.width<r.width-8)){n=x;break}list.push(x.nextElementSibling,x.firstElementChild)}}
if(n)send(n,m.selector)}});
function start(){addEventListener("scroll",place,true);addEventListener("resize",place);setInterval(place,300);say({type:"ready"});var n=0,i=setInterval(function(){paint();if(++n>30)clearInterval(i)},1000)}
if(document.readyState==="loading")addEventListener("DOMContentLoaded",start);else start();
})();`;
