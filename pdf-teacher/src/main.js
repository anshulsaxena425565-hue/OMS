import './style.css';
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
pdfjs.GlobalWorkerOptions.workerSrc=workerUrl;
const $=id=>document.getElementById(id);
const app=$('app'),view=$('viewport'),paper=$('paper'),base=$('pdf-canvas'),overlay=$('overlay'),ctx=overlay.getContext('2d'),laser=$('laser-dot');
let pdf=null,raw=null,filename='',page=1,boards=0,annotations={},history={},redoHistory={},tool='hand',color='#2563eb',width=3,zoom=1,fitMode='fit',pageW=612,pageH=792,draw=null,pan=null,erase=null,renderGeneration=0,renderTask=null,opening=false,exporting=false,saveTimer,toastTimer,sessionReady=false,activeDoc=0,thumbObserver=null,searchGen=0,textEdit=null,textDrag=null,textManipulation=null,lastTextSize=22,lastTextBold=false,searching=false;
const shapeTools=['line','arrow','rect','ellipse'], toolNames={hand:'Hand · drag to pan',pen:'Pen · draw freely',highlight:'Highlighter · mark important text',eraser:'Eraser · remove annotations',text:'Text · drag a box or click to type',line:'Line · drag to draw',arrow:'Arrow · drag to point',rect:'Rectangle · drag to draw',ellipse:'Circle · drag to draw',laser:'Laser · point without marking'};
const count=()=>pdf?pdf.numPages+boards:0, list=(n=page)=>annotations[n]||[], snapshot=n=>JSON.parse(JSON.stringify(list(n))), clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
function toast(msg){$('toast').textContent=msg;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,3400)}
function loading(msg){$('loading-text').textContent=msg||'';$('loading').hidden=!msg}
function sync(){const ready=!!pdf;app.classList.toggle('has-document',ready);document.querySelectorAll('[data-needs-doc]').forEach(b=>b.disabled=!ready||opening||exporting);document.querySelectorAll('[data-tool],#shapes,#colors button,#custom-color,#size,#zoom-out,#zoom-in,#zoom-level,#fit,#fit-width,#page-number').forEach(b=>b.disabled=!ready||opening);$('undo').disabled=!ready||!(history[page]?.length);$('redo').disabled=!ready||!(redoHistory[page]?.length);$('clear').disabled=!ready||!list().length;$('prev').disabled=!ready||page<=1;$('next').disabled=!ready||page>=count();$('page-number').value=ready?page:1;$('page-number').max=ready?count():1;$('page-count').textContent='/ '+(ready?count():'—');$('page-total').textContent=ready?count()+' page'+(count()===1?'':'s'):'No pages yet';$('filename').textContent=filename||'No document open';updateZoomLabel();$('focus-page-count').textContent=(ready?page:1)+' / '+(ready?count():'—');$('focus-prev').disabled=!ready||page<=1;$('focus-next').disabled=!ready||page>=count();$('tool-status').textContent=ready?toolNames[tool]:'Ready to teach';document.querySelectorAll('.thumb').forEach(b=>{b.classList.toggle('active',Number(b.dataset.page)===page);const s=b.querySelector('.annotation-count');if(s)s.textContent=list(Number(b.dataset.page)).length?list(Number(b.dataset.page)).length+' mark'+(list(Number(b.dataset.page)).length===1?'':'s'):Number(b.dataset.page)>pdf?.numPages?'Whiteboard':'PDF page'});$('export').disabled=!ready||opening||exporting;$('new-board').disabled=!ready||opening||exporting}
function setTool(t){if(!toolNames[t])return;if(t!==tool){finishTextEdit();cancelTextDrag()}tool=t;document.querySelectorAll('.tool[data-tool]').forEach(b=>b.classList.toggle('selected',b.dataset.tool===t));$('shapes').classList.toggle('selected',shapeTools.includes(t));$('shapes').setAttribute('aria-expanded','false');$('shape-menu').hidden=true;overlay.dataset.mode=t;hideLaser();if(t==='highlight'&&color!=='#f6bb32')setColor('#f6bb32');if((t==='pen'||t==='text')&&color==='#f6bb32')setColor('#2563eb');sync()}
function setColor(c){color=c;document.querySelectorAll('[data-color]').forEach(b=>b.classList.toggle('active',b.dataset.color===c));$('custom-color').value=c;if(textEdit){textEdit.color=c;updateTextEditor()}}
function saveHistory(n=page){(history[n]??=[]).push(snapshot(n));if(history[n].length>100)history[n].shift();redoHistory[n]=[]}
function commit(n=page){if(n===page)redraw();sync();scheduleSave()}
function undo(){finishTextEdit();if(!history[page]?.length)return;(redoHistory[page]??=[]).push(snapshot(page));annotations[page]=history[page].pop();commit()}
function redo(){finishTextEdit();if(!redoHistory[page]?.length)return;(history[page]??=[]).push(snapshot(page));annotations[page]=redoHistory[page].pop();commit()}
function clearPage(){finishTextEdit();if(!list().length)return;saveHistory();annotations[page]=[];commit()}
function pathStroke(c,pts){if(!pts.length)return;c.beginPath();c.moveTo(pts[0].x,pts[0].y);if(pts.length===1)c.lineTo(pts[0].x+.01,pts[0].y+.01);else for(let i=1;i<pts.length;i++){c.lineTo(pts[i].x,pts[i].y)}c.stroke()}
const TEXT_LINE_HEIGHT=1.24;
function textFont(size,bold=false){return (bold?'bold ':'')+size+'px Arial, sans-serif'}
function wrapText(c,text,maxWidth){
 const out=[];
 for(const paragraph of String(text||'').replace(/\r\n?/g,'\n').split('\n')){
  if(!Number.isFinite(maxWidth)||maxWidth<=0){out.push(paragraph);continue}
  if(!paragraph){out.push('');continue}
  let line='';
  for(const word of paragraph.match(/\S+|[ \t]+/gu)||[]){
   if(c.measureText(line+word).width<=maxWidth){line+=word;continue}
   if(line){out.push(line.trimEnd());line=''}
   if(/^\s+$/u.test(word))continue;
   if(c.measureText(word).width<=maxWidth){line=word;continue}
   // Split long unbroken strings at Unicode code points, not UTF-16 units.
   for(const ch of Array.from(word)){
    if(line&&c.measureText(line+ch).width>maxWidth){out.push(line);line=''}
    line+=ch
   }
  }
  out.push(line.trimEnd())
 }
 return out.length?out:['']
}
function textLayout(c,a){
 const fontSize=Number(a.fontSize)||22;
 c.save();c.font=textFont(fontSize,a.bold);
 const boxWidth=Number(a.boxWidth),lines=wrapText(c,a.text,boxWidth>0?boxWidth:Infinity),w=boxWidth>0?boxWidth:Math.max(fontSize,...lines.map(l=>c.measureText(l).width));
 c.restore();
 const contentHeight=lines.length*fontSize*TEXT_LINE_HEIGHT;
 return {lines,w,h:Math.max(contentHeight,Number(a.boxHeight)||0),contentHeight,fontSize}
}
function paint(c,a){c.save();c.strokeStyle=a.color;c.fillStyle=a.color;c.lineWidth=a.width;c.lineCap='round';c.lineJoin='round';if(a.kind==='pen'||a.kind==='highlight'){if(a.kind==='highlight'){c.globalAlpha=.33;c.lineWidth=Math.max(a.width*4,11);c.lineCap='square'}pathStroke(c,a.points)}
else if(a.kind==='text'){const l=textLayout(c,a);c.font=textFont(l.fontSize,a.bold);c.textBaseline='top';l.lines.forEach((line,i)=>c.fillText(line,a.start.x,a.start.y+i*l.fontSize*TEXT_LINE_HEIGHT))}
else{const {start:s,end:e}=a;let dx=e.x-s.x,dy=e.y-s.y;c.beginPath();if(a.kind==='rect')c.rect(s.x,s.y,dx,dy);else if(a.kind==='ellipse')c.ellipse(s.x+dx/2,s.y+dy/2,Math.max(.1,Math.abs(dx)/2),Math.max(.1,Math.abs(dy)/2),0,0,Math.PI*2);else{c.moveTo(s.x,s.y);c.lineTo(e.x,e.y);if(a.kind==='arrow'){const ang=Math.atan2(dy,dx),head=Math.max(11,a.width*4);c.moveTo(e.x-head*Math.cos(ang-Math.PI/6),e.y-head*Math.sin(ang-Math.PI/6));c.lineTo(e.x,e.y);c.lineTo(e.x-head*Math.cos(ang+Math.PI/6),e.y-head*Math.sin(ang+Math.PI/6))}}c.stroke()}c.restore()}
function redraw(){if(!pdf)return;ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,overlay.width,overlay.height);ctx.setTransform(overlay.width/pageW,0,0,overlay.height/pageH,0,0);list().forEach((a,i)=>{if(!textEdit||textEdit.page!==page||textEdit.index!==i)paint(ctx,a)});if(draw)paint(ctx,draw)}
function updateZoomLabel(){const label=Math.round(zoom*100)+'%';$('zoom-level').textContent=label;$('focus-zoom-level').textContent=label}
function getXY(e){const r=overlay.getBoundingClientRect();return{x:clamp((e.clientX-r.left)*pageW/r.width,0,pageW),y:clamp((e.clientY-r.top)*pageH/r.height,0,pageH)}}
function distSeg(p,a,b){const x=b.x-a.x,y=b.y-a.y,l=x*x+y*y,t=l?clamp(((p.x-a.x)*x+(p.y-a.y)*y)/l,0,1):0;return Math.hypot(p.x-a.x-t*x,p.y-a.y-t*y)}
function hit(a,p){const radius=10/zoom+Math.max(a.width||1,a.kind==='highlight'?a.width*4:0)/2;if(a.points){if(a.points.length===1)return Math.hypot(p.x-a.points[0].x,p.y-a.points[0].y)<radius;return a.points.some((v,i)=>i&&distSeg(p,v,a.points[i-1])<radius)}
const s=a.start;if(a.kind==='text'){const {w,h}=textLayout(ctx,a);return p.x>=s.x-radius&&p.x<=s.x+w+radius&&p.y>=s.y-radius&&p.y<=s.y+h+radius}
const e=a.end;if(a.kind==='rect'){const u={x:s.x,y:e.y},v={x:e.x,y:s.y};return [[s,u],[u,e],[e,v],[v,s]].some(([a,b])=>distSeg(p,a,b)<radius)}if(a.kind==='ellipse'){const rx=Math.max(1,Math.abs(e.x-s.x)/2),ry=Math.max(1,Math.abs(e.y-s.y)/2);return Math.abs(Math.hypot((p.x-(s.x+e.x)/2)/rx,(p.y-(s.y+e.y)/2)/ry)-1)*Math.min(rx,ry)<radius}return distSeg(p,s,e)<radius}
function eraseAt(p){const old=list(),next=old.filter(a=>!hit(a,p));if(next.length!==old.length){if(!erase.changed){saveHistory();erase.changed=true}annotations[page]=next;redraw();sync()}}
// The pointer and its fading trail are separate from the annotation canvas.
const laserTrail=document.createElement('div');
laserTrail.id='laser-trail';laserTrail.setAttribute('aria-hidden','true');laser.setAttribute('aria-hidden','true');laser.before(laserTrail);
const LASER_LIFE=150,LASER_LENGTH=58,LASER_SEGMENTS=24;
const laserMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
const laserSegments=Array.from({length:LASER_SEGMENTS},()=>{const el=document.createElement('span');el.className='laser-segment';laserTrail.append(el);return el});
let laserPoints=[],laserFrame=0;
function hideLaser(){
 laser.style.display='none';laserTrail.style.display='none';laserPoints=[];
 if(laserFrame){cancelAnimationFrame(laserFrame);laserFrame=0}
 for(const el of laserSegments)el.style.opacity='0'
}
function renderLaserTrail(now){
 laserFrame=0;
 // Keep a short trail in screen pixels, independent of PDF zoom and page size.
 while(laserPoints.length>1&&now-laserPoints[1].t>=LASER_LIFE)laserPoints.shift();
 let travelled=0,used=0;
 for(let i=laserPoints.length-1;i>0&&used<LASER_SEGMENTS&&travelled<LASER_LENGTH;i--){
  const b=laserPoints[i],a=laserPoints[i-1],dx=a.x-b.x,dy=a.y-b.y,distance=Math.hypot(dx,dy);
  if(distance<.5)continue;
  const age=clamp(1-(now-b.t)/LASER_LIFE,0,1);if(age<=0)break;
  const length=Math.min(distance,LASER_LENGTH-travelled),taper=1-travelled/LASER_LENGTH;
  const el=laserSegments[used++],thickness=1.5+2.7*taper;
  el.style.left=b.x+'px';el.style.top=b.y+'px';el.style.width=(length+.7)+'px';el.style.height=thickness+'px';
  el.style.transform='translateY(-50%) rotate('+Math.atan2(dy,dx)+'rad)';
  el.style.opacity=String(age*age*taper*.76);travelled+=length;
 }
 for(let i=used;i<LASER_SEGMENTS;i++)laserSegments[i].style.opacity='0';
 if(used)laserFrame=requestAnimationFrame(renderLaserTrail);
 else if(laserPoints.length>1)laserPoints=laserPoints.slice(-1)
}
function showLaser(p){
 const now=performance.now(),x=p.x/pageW*paper.clientWidth,y=p.y/pageH*paper.clientHeight;
 laser.style.display='block';laser.style.left=x+'px';laser.style.top=y+'px';
 if(laserMotion.matches){laserTrail.style.display='none';laserPoints=[];return}
 laserTrail.style.display='block';
 const last=laserPoints.at(-1);
 if(last&&(now-last.t>LASER_LIFE||Math.hypot(x-last.x,y-last.y)>140))laserPoints=[];
 if(!laserPoints.length||Math.hypot(x-laserPoints.at(-1).x,y-laserPoints.at(-1).y)>=1.5){
  laserPoints.push({x,y,t:now});if(laserPoints.length>LASER_SEGMENTS+1)laserPoints.shift();
 }
 if(!laserFrame&&laserPoints.length>1)laserFrame=requestAnimationFrame(renderLaserTrail)
}
const textEditor=$('text-editor'),textInput=$('annotation-text'),textDraft=$('text-draft'),textControls=$('text-controls'),fontSelect=$('font-size');
function fitTextBox(box){
 const w=clamp(box.w,Math.min(64,pageW),pageW),h=clamp(box.h,Math.min(28,pageH),pageH);
 return {x:clamp(box.x,0,pageW-w),y:clamp(box.y,0,pageH-h),w,h}
}
function textBoxFromDrag(a,b,fontSize=lastTextSize){
 return fitTextBox({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),w:Math.max(Math.abs(b.x-a.x),64),h:Math.max(Math.abs(b.y-a.y),fontSize*TEXT_LINE_HEIGHT+4)})
}
function defaultTextBox(p){
 return fitTextBox({x:p.x,y:p.y,w:Math.min(pageW*.65,240),h:Math.max(62,lastTextSize*TEXT_LINE_HEIGHT*2)})
}
function placeTextBox(el,b){
 const sx=paper.clientWidth/pageW,sy=paper.clientHeight/pageH;
 el.style.left=b.x*sx+'px';el.style.top=b.y*sy+'px';el.style.width=b.w*sx+'px';el.style.height=b.h*sy+'px'
}
function annotationFromEdit(e=textEdit){
 if(!e)return null;
 return {kind:'text',text:e.text,start:{x:e.box.x,y:e.box.y},boxWidth:e.box.w,boxHeight:e.box.h,fontSize:e.fontSize,bold:e.bold,color:e.color,width:1}
}
function positionTextControls(){
 if(!textEdit||textEditor.hidden)return;
 const b=textEditor.getBoundingClientRect(),v=view.getBoundingClientRect(),w=textControls.offsetWidth,h=textControls.offsetHeight;
 // Keep the formatting bar visible even when the text box is near an edge.
 const left=clamp(b.left,Math.max(v.left+5,5),Math.max(Math.max(v.left+5,5),Math.min(v.right,innerWidth)-w-5));
 const topLimit=Math.max(v.top+5,5),bottomLimit=Math.max(topLimit,Math.min(v.bottom,innerHeight)-h-7);
 const above=b.top-h-9,below=b.bottom+10;
 const y=above>=topLimit?above:below<=bottomLimit?below:clamp(b.top+4,topLimit,bottomLimit);
 textControls.style.left=left+'px';textControls.style.top=clamp(y,topLimit,bottomLimit)+'px'
}
function updateTextEditor({grow=true}={}){
 if(!textEdit||textEdit.page!==page)return;
 const e=textEdit;
 if(grow){const content=textLayout(ctx,annotationFromEdit(e)).contentHeight+2;e.box=fitTextBox({...e.box,h:Math.max(e.minHeight,content,e.fontSize*TEXT_LINE_HEIGHT+2)})}
 placeTextBox(textEditor,e.box);
 const sy=paper.clientHeight/pageH;
 textInput.style.fontSize=e.fontSize*sy+'px';textInput.style.fontWeight=e.bold?'bold':'normal';textInput.style.color=e.color;
 fontSelect.value=String(e.fontSize);$('text-color').value=e.color;
 $('text-bold').setAttribute('aria-pressed',String(e.bold));
 positionTextControls()
}
function textAt(p){
 const marks=list();
 for(let i=marks.length-1;i>=0;i--){
  const a=marks[i];if(a.kind!=='text')continue;
  const {w,h}=textLayout(ctx,a),margin=5/zoom;
  if(p.x>=a.start.x-margin&&p.x<=a.start.x+w+margin&&p.y>=a.start.y-margin&&p.y<=a.start.y+h+margin)return i
 }
 return -1
}
function startTextEdit(box,index=-1){
 finishTextEdit();
 const original=index>=0?list()[index]:null;
 if(original){const layout=textLayout(ctx,original);box=fitTextBox({x:original.start.x,y:original.start.y,w:Math.max(64,layout.w),h:Math.max(28,layout.h)})}
 textEdit={doc:activeDoc,page,index,box,minHeight:box.h,text:original?.text||'',fontSize:original?.fontSize||lastTextSize,bold:!!(original?original.bold:lastTextBold),color:original?.color||color,original:original?JSON.stringify(original):null};
 textInput.value=textEdit.text;textEditor.hidden=false;textControls.hidden=false;
 updateTextEditor();redraw();
 textInput.focus({preventScroll:true});textInput.setSelectionRange(textInput.value.length,textInput.value.length)
}
function finishTextEdit({cancel=false}={}){
 if(!textEdit)return;
 const e=textEdit;
 e.text=textInput.value;
 const result=annotationFromEdit(e);textEdit=null;textManipulation=null;
 textEditor.hidden=true;textControls.hidden=true;textInput.blur();
 if(!cancel&&e.doc===activeDoc){
  const marks=list(e.page);
  if(result.text.trim()){
   const next=JSON.stringify(result);
   if(e.index<0||next!==e.original){saveHistory(e.page);if(e.index<0)(annotations[e.page]??=[]).push(result);else marks[e.index]=result;commit(e.page)}
  }else if(e.index>=0){saveHistory(e.page);marks.splice(e.index,1);commit(e.page)}
 }
 redraw()
}
function cancelTextDrag(){textDrag=null;textDraft.hidden=true}
function beginTextDrag(e,p){
 finishTextEdit();textDrag={pointerId:e.pointerId,start:p,end:p,moved:false,existing:textAt(p)};
 overlay.setPointerCapture(e.pointerId)
}
function moveTextDrag(e,p){
 if(textDrag?.pointerId!==e.pointerId)return;
 textDrag.end=p;
 if(!textDrag.moved&&Math.hypot(p.x-textDrag.start.x,p.y-textDrag.start.y)*zoom>=5)textDrag.moved=true;
 if(textDrag.moved){textDraft.hidden=false;placeTextBox(textDraft,textBoxFromDrag(textDrag.start,p))}
}
function endTextDrag(e){
 if(textDrag?.pointerId!==e.pointerId)return false;
 const d=textDrag;
 if(e.type==='pointerup')moveTextDrag(e,getXY(e));
 cancelTextDrag();
 if(e.type!=='pointerup')return true;
 if(d.moved)startTextEdit(textBoxFromDrag(d.start,d.end));
 else if(d.existing>=0)startTextEdit(null,d.existing);
 else startTextEdit(defaultTextBox(d.start));
 return true
}
textInput.addEventListener('input',()=>{if(textEdit){textEdit.text=textInput.value;updateTextEditor()}});
fontSelect.addEventListener('change',()=>{if(!textEdit)return;lastTextSize=textEdit.fontSize=Number(fontSelect.value);updateTextEditor();textInput.focus({preventScroll:true})});
$('text-bold').addEventListener('click',()=>{if(!textEdit)return;lastTextBold=textEdit.bold=!textEdit.bold;updateTextEditor();textInput.focus({preventScroll:true})});
$('text-color').addEventListener('input',e=>{if(textEdit)setColor(e.target.value)});
$('text-done').onclick=()=>finishTextEdit();
$('text-cancel').onclick=()=>finishTextEdit({cancel:true});
textInput.addEventListener('keydown',e=>{
 if(e.key==='Escape'||((e.ctrlKey||e.metaKey)&&e.key==='Enter')){e.preventDefault();e.stopPropagation();finishTextEdit({cancel:e.key==='Escape'})}
});
document.addEventListener('pointerdown',e=>{
 if(textEdit&&!e.target.closest('#text-editor,#text-controls,#colors'))finishTextEdit()
},{capture:true});
function startTextManipulation(e,kind){
 if(!textEdit||e.button!==0)return;e.preventDefault();e.stopPropagation();
 const handle=e.currentTarget;handle.setPointerCapture(e.pointerId);
 textManipulation={id:e.pointerId,kind,x:e.clientX,y:e.clientY,box:{...textEdit.box}}
}
function moveTextManipulation(e){
 const m=textManipulation;if(!textEdit||!m||m.id!==e.pointerId)return;
 e.preventDefault();const dx=(e.clientX-m.x)*pageW/paper.clientWidth,dy=(e.clientY-m.y)*pageH/paper.clientHeight;
 if(m.kind==='move')textEdit.box=fitTextBox({...m.box,x:m.box.x+dx,y:m.box.y+dy});
 else{
  const w=clamp(m.box.w+dx,Math.min(64,pageW),pageW-m.box.x),h=clamp(m.box.h+dy,Math.min(28,pageH),pageH-m.box.y);
  textEdit.minHeight=h;textEdit.box=fitTextBox({...m.box,w,h})
 }
 updateTextEditor()
}
function endTextManipulation(e){if(textManipulation?.id!==e.pointerId)return;textManipulation=null;if(textEdit&&e.pointerType!=='touch')textInput.focus({preventScroll:true})}
for(const [id,kind] of [['text-move','move'],['text-resize','resize']]){
 const handle=$(id);handle.addEventListener('pointerdown',e=>startTextManipulation(e,kind));handle.addEventListener('pointermove',moveTextManipulation);handle.addEventListener('pointerup',endTextManipulation);handle.addEventListener('pointercancel',endTextManipulation);handle.addEventListener('lostpointercapture',endTextManipulation)
}
view.addEventListener('scroll',positionTextControls,{passive:true});window.addEventListener('resize',positionTextControls);
overlay.addEventListener('pointerdown',e=>{if(!pdf||opening||e.button!==0)return;e.preventDefault();const p=getXY(e);if(tool==='laser'){showLaser(p);return}if(tool==='text'){beginTextDrag(e,p);return}overlay.setPointerCapture(e.pointerId);if(tool==='hand'){pan={x:e.clientX,y:e.clientY,left:view.scrollLeft,top:view.scrollTop};overlay.style.cursor='grabbing';return}if(tool==='eraser'){erase={changed:false,previousRedo:redoHistory[page]||[]};eraseAt(p);return}draw={kind:tool,color,width,start:p,end:p};if(tool==='pen'||tool==='highlight')draw.points=[p];redraw()});
overlay.addEventListener('pointermove',e=>{if(!pdf||opening)return;const p=getXY(e);if(textDrag){moveTextDrag(e,p);return}if(tool==='laser'){showLaser(p);return}if(pan){view.scrollLeft=pan.left+pan.x-e.clientX;view.scrollTop=pan.top+pan.y-e.clientY;return}if(erase){eraseAt(p);return}if(draw){if(draw.points){const events=e.getCoalescedEvents?.()||[];if(events.length)events.forEach(ev=>draw.points.push(getXY(ev)));else draw.points.push(p)}else draw.end=p;redraw()}});
function endPointer(e){if(endTextDrag(e))return;if(pan){pan=null;overlay.style.cursor='';return}if(erase){const changed=erase.changed;erase=null;if(changed)commit();return}if(draw){const a=draw;draw=null;if(e.type!=='pointercancel'){if(!a.points&&Math.hypot(a.end.x-a.start.x,a.end.y-a.start.y)<2){redraw();return}saveHistory();(annotations[page]??=[]).push(a);commit()}else redraw()}}
overlay.addEventListener('pointerup',endPointer);overlay.addEventListener('pointercancel',endPointer);
overlay.addEventListener('pointerenter',e=>{if(pdf&&!opening&&tool==='laser'&&e.pointerType!=='touch')showLaser(getXY(e))});
overlay.addEventListener('pointerup',e=>{if(tool==='laser'&&e.pointerType==='touch')hideLaser()});
overlay.addEventListener('pointercancel',hideLaser);overlay.addEventListener('pointerleave',hideLaser);
view.addEventListener('scroll',hideLaser,{passive:true});
window.addEventListener('blur',hideLaser);
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>$(b.dataset.close).close()));

// Touchscreen and trackpad zoom share a document-space anchor. During a gesture
// the existing canvas scales immediately; a crisp PDF/ink render runs once at rest.
const touchPoints=new Map();
let pinch=null,pinchSequence=false,marginPan=null,gestureTimer=null,nativePinch=null;
function centerOf(a,b){return{x:(a.x+b.x)/2,y:(a.y+b.y)/2}}
function anchorAt(x,y){const r=paper.getBoundingClientRect();return{x:clamp((x-r.left)/Math.max(1,r.width),0,1),y:clamp((y-r.top)/Math.max(1,r.height),0,1)}}
function cancelCurrentInteraction(){
 if(erase?.changed&&history[page]?.length){annotations[page]=history[page].pop();redoHistory[page]=erase.previousRedo||[]}
 finishTextEdit();cancelTextDrag();draw=pan=erase=marginPan=null;overlay.style.cursor='';hideLaser();redraw();sync()
}
function beginGesture(){clearTimeout(gestureTimer);gestureTimer=null;renderGeneration++;if(renderTask){try{renderTask.cancel()}catch{}renderTask=null}fitMode=null}
function zoomAt(z,anchor,x,y){
 zoom=clamp(z,.15,4);fitMode=null;
 const w=Math.max(1,Math.round(pageW*zoom)),h=Math.max(1,Math.round(pageH*zoom));
 paper.style.width=w+'px';paper.style.height=h+'px';
 const rect=paper.getBoundingClientRect();
 view.scrollLeft+=rect.left+anchor.x*rect.width-x;
 view.scrollTop+=rect.top+anchor.y*rect.height-y;
 updateZoomLabel()
}
function finishGesture(){clearTimeout(gestureTimer);gestureTimer=null;renderPage();scheduleSave()}
function startTouchPinch(){
 const pts=[...touchPoints.entries()];if(pts.length<2)return;
 const [a,b]=pts;const center=centerOf(a[1],b[1]);
 pinch={ids:[a[0],b[0]],distance:Math.max(8,Math.hypot(a[1].x-b[1].x,a[1].y-b[1].y)),zoom,anchor:anchorAt(center.x,center.y)};
 for(const [id] of pts){try{view.setPointerCapture(id)}catch{}}
}
view.addEventListener('pointerdown',e=>{
 if(e.pointerType!=='touch'||!pdf||opening||exporting||e.target.closest('#text-editor'))return;
 touchPoints.set(e.pointerId,{x:e.clientX,y:e.clientY});
 if(touchPoints.size>=2){
   e.preventDefault();e.stopPropagation();
   if(!pinchSequence){cancelCurrentInteraction();beginGesture();pinchSequence=true;startTouchPinch()}
   else if(!pinch)startTouchPinch();
   else try{view.setPointerCapture(e.pointerId)}catch{}
 }else if(pinchSequence){e.preventDefault();e.stopPropagation()}
 else if(e.target!==overlay){marginPan={id:e.pointerId,x:e.clientX,y:e.clientY,left:view.scrollLeft,top:view.scrollTop};try{view.setPointerCapture(e.pointerId)}catch{}}
},{capture:true});
view.addEventListener('pointermove',e=>{
 if(e.pointerType!=='touch'||!touchPoints.has(e.pointerId))return;
 touchPoints.set(e.pointerId,{x:e.clientX,y:e.clientY});
 if(pinchSequence){
  e.preventDefault();e.stopPropagation();
  if(pinch){const [a,b]=pinch.ids.map(id=>touchPoints.get(id));if(a&&b){const c=centerOf(a,b),d=Math.hypot(a.x-b.x,a.y-b.y);zoomAt(pinch.zoom*d/pinch.distance,pinch.anchor,c.x,c.y)}}
 }else if(marginPan?.id===e.pointerId){e.preventDefault();e.stopPropagation();view.scrollLeft=marginPan.left+marginPan.x-e.clientX;view.scrollTop=marginPan.top+marginPan.y-e.clientY}
},{capture:true});
function finishTouch(e){
 if(e.pointerType!=='touch'||!touchPoints.has(e.pointerId))return;
 touchPoints.delete(e.pointerId);
 if(pinchSequence){
  e.preventDefault();e.stopPropagation();
  if(pinch&&pinch.ids.includes(e.pointerId)){pinch=null;if(touchPoints.size>=2)startTouchPinch()}
  if(touchPoints.size===0){pinchSequence=false;pinch=null;finishGesture()}
 }else if(marginPan?.id===e.pointerId){marginPan=null;e.stopPropagation()}
}
view.addEventListener('pointerup',finishTouch,{capture:true});
view.addEventListener('pointercancel',finishTouch,{capture:true});
view.addEventListener('wheel',e=>{
 if(!pdf||opening||exporting||(!e.ctrlKey&&!e.metaKey))return;
 e.preventDefault();if(pinchSequence||nativePinch)return;
 if(!gestureTimer){cancelCurrentInteraction();beginGesture()}
 const anchor=anchorAt(e.clientX,e.clientY),dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?view.clientHeight:1);
 zoomAt(zoom*Math.exp(-dy*.006),anchor,e.clientX,e.clientY);
 clearTimeout(gestureTimer);gestureTimer=setTimeout(finishGesture,160)
},{passive:false});
// Safari also exposes native gesture events for compatible trackpads.
view.addEventListener('gesturestart',e=>{
 if(!pdf||opening||exporting)return;e.preventDefault();if(pinchSequence)return;
 cancelCurrentInteraction();beginGesture();const r=view.getBoundingClientRect(),x=Number.isFinite(e.clientX)?e.clientX:r.left+r.width/2,y=Number.isFinite(e.clientY)?e.clientY:r.top+r.height/2;
 nativePinch={zoom,anchor:anchorAt(x,y),x,y}
},{passive:false});
view.addEventListener('gesturechange',e=>{if(!nativePinch)return;e.preventDefault();const p=nativePinch;zoomAt(p.zoom*e.scale,p.anchor,Number.isFinite(e.clientX)?e.clientX:p.x,Number.isFinite(e.clientY)?e.clientY:p.y)},{passive:false});
view.addEventListener('gestureend',e=>{if(!nativePinch)return;e.preventDefault();nativePinch=null;finishGesture()},{passive:false});

async function getPage(n){return n<=pdf.numPages?await pdf.getPage(n):null}
function fitted(){const focused=app.classList.contains('focus-mode'),padding=focused?24:app.classList.contains('presentation')?48:window.innerWidth<=740?24:72;const w=Math.max(50,view.clientWidth-padding),h=Math.max(50,view.clientHeight-(focused?76:56));return clamp(fitMode==='width'?w/pageW:Math.min(w/pageW,h/pageH),.15,4)}
function setPaperDimensions(){if(fitMode)zoom=fitted();const w=Math.round(pageW*zoom),h=Math.round(pageH*zoom);paper.style.width=w+'px';paper.style.height=h+'px';const dpr=Math.min(devicePixelRatio||1,2,4096/Math.max(w,h));overlay.width=Math.max(1,Math.round(w*dpr));overlay.height=Math.max(1,Math.round(h*dpr));redraw();sync();if(textEdit)updateTextEditor()}
async function renderPage({resetScroll=false}={}){if(!pdf)return;const gen=++renderGeneration,n=page,doc=pdf;if(renderTask){try{renderTask.cancel()}catch{}renderTask=null}cancelTextDrag();draw=pan=erase=null;hideLaser();try{const p=await getPage(n);if(gen!==renderGeneration||doc!==pdf)return;const vp=p?p.getViewport({scale:1}):{width:960,height:540};pageW=vp.width;pageH=vp.height;setPaperDimensions();if(resetScroll){view.scrollLeft=0;view.scrollTop=0}const resolution=Math.min(zoom*Math.min(devicePixelRatio||1,2),4096/Math.max(pageW,pageH));const tmp=document.createElement('canvas');tmp.width=Math.max(1,Math.ceil(pageW*resolution));tmp.height=Math.max(1,Math.ceil(pageH*resolution));const c=tmp.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,tmp.width,tmp.height);if(p){const task=p.render({canvasContext:c,viewport:p.getViewport({scale:resolution}),background:'#ffffff'});renderTask=task;await task.promise;if(gen!==renderGeneration)return;renderTask=null}if(gen!==renderGeneration)return;base.width=tmp.width;base.height=tmp.height;base.getContext('2d').drawImage(tmp,0,0);redraw();sync()}catch(err){if(err?.name!=='RenderingCancelledException'&&gen===renderGeneration){console.error(err);toast('Could not render this page. Try reopening the PDF.')}}}
function changePage(n){if(!pdf)return;const p=clamp(Math.round(Number(n)||1),1,count());if(p===page){sync();return}finishTextEdit();cancelTextDrag();page=p;sync();renderPage({resetScroll:true});document.querySelector('.thumb.active')?.scrollIntoView({block:'nearest'});scheduleSave()}
function changeZoom(z,mode=null){if(!pdf)return;finishTextEdit();fitMode=mode;zoom=clamp(z,.15,4);renderPage();scheduleSave()}
let resizeTimer;new ResizeObserver(()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(pdf&&fitMode)renderPage()},110)}).observe(view);
function buildThumbs(){thumbObserver?.disconnect();$('page-list').replaceChildren();if(!pdf)return;const doc=pdf;thumbObserver=new IntersectionObserver(async entries=>{for(const en of entries){if(!en.isIntersecting)continue;thumbObserver?.unobserve(en.target);const b=en.target,n=Number(b.dataset.page);if(doc!==pdf||n>doc.numPages)continue;try{const p=await doc.getPage(n);if(doc!==pdf)return;const vp=p.getViewport({scale:Math.min(75/p.getViewport({scale:1}).width,88/p.getViewport({scale:1}).height)*2}),c=document.createElement('canvas');c.width=Math.ceil(vp.width);c.height=Math.ceil(vp.height);await p.render({canvasContext:c.getContext('2d'),viewport:vp}).promise;if(doc===pdf)b.querySelector('.thumb-preview')?.replaceChildren(c)}catch{}}},{root:$('page-list'),rootMargin:'160px'});for(let n=1;n<=count();n++){const b=document.createElement('button');b.className='thumb';b.dataset.page=n;const preview=document.createElement('div');preview.className='thumb-preview';const icon=document.createElement('i');icon.className=n>pdf.numPages?'ph ph-chalkboard-simple':'ph ph-file-pdf';preview.append(icon);const info=document.createElement('div');info.className='thumb-info';const strong=document.createElement('strong');strong.textContent=n>pdf.numPages?'Board '+(n-pdf.numPages):'Page '+n;const small=document.createElement('small');small.className='annotation-count';info.append(strong,small);b.append(preview,info);b.addEventListener('click',()=>{changePage(n);if(innerWidth<=740)toggleSidebar(false)});$('page-list').append(b);thumbObserver.observe(b)}sync()}
function toggleSidebar(show){$('sidebar').hidden=!show;$('show-sidebar').hidden=show}
function tabSearch(show){$('pages-tab').classList.toggle('active',!show);$('search-tab').classList.toggle('active',show);$('page-list').hidden=show;$('search-panel').hidden=!show;if(show)$('search-input').focus()}
$('pages-tab').onclick=()=>tabSearch(false);$('search-tab').onclick=()=>tabSearch(true);$('hide-sidebar').onclick=()=>toggleSidebar(false);$('show-sidebar').onclick=()=>toggleSidebar(true);
$('search-form').addEventListener('submit',async e=>{e.preventDefault();const q=$('search-input').value.trim();if(!pdf||!q)return;const result=$('search-results');const doc=pdf,id=++searchGen,lower=q.toLowerCase();result.replaceChildren();const msg=document.createElement('p');msg.className='search-message';msg.textContent='Searching…';result.append(msg);let matches=0;searching=true;for(let n=1;n<=doc.numPages;n++){if(id!==searchGen||doc!==pdf)return;try{const p=await doc.getPage(n),content=await p.getTextContent(),text=content.items.map(i=>i.str||'').join(' '),idx=text.toLowerCase().indexOf(lower);if(idx!==-1){matches++;const btn=document.createElement('button');btn.className='search-result';const h=document.createElement('strong');h.textContent='Page '+n;const snippet=document.createElement('p');snippet.textContent=(idx>42?'…':'')+text.slice(Math.max(0,idx-42),idx+q.length+80)+(idx+q.length+80<text.length?'…':'');btn.append(h,snippet);btn.onclick=()=>changePage(n);result.append(btn)}}catch{}msg.textContent=matches+' page'+(matches===1?'':'s')+' found · '+n+' / '+doc.numPages}if(id===searchGen){searching=false;msg.textContent=matches?matches+' matching page'+(matches===1?'':'s'):'No matches. Scanned image-only PDFs may not contain searchable text.'}});
function setFocus(on=!app.classList.contains('focus-mode')){if(!pdf)return;finishTextEdit();app.classList.toggle('focus-mode',on);app.classList.remove('focus-tools');$('focus-dock').hidden=!on;$('focus-tools').setAttribute('aria-expanded','false');$('focus-tools').setAttribute('aria-label','Show teaching tools');$('focus-tools').classList.remove('active');$('focus-present').hidden=on;$('exit-present').hidden=on||!app.classList.contains('presentation');$('shape-menu').hidden=true;if(fitMode)renderPage()}
function setPresent(){finishTextEdit();if(app.classList.contains('focus-mode'))setFocus(false);app.classList.toggle('presentation');$('exit-present').hidden=!app.classList.contains('presentation');if(app.classList.contains('presentation'))toast('Presentation mode · press F or Esc to exit');else toast('Teaching toolbar restored');if(pdf&&fitMode)renderPage()}
$('present').onclick=$('exit-present').onclick=setPresent;
$('focus-header').onclick=$('focus-present').onclick=()=>setFocus(true);$('focus-exit').onclick=()=>setFocus(false);
$('focus-tools').onclick=()=>{const shown=app.classList.toggle('focus-tools');$('focus-tools').setAttribute('aria-expanded',String(shown));$('focus-tools').setAttribute('aria-label',shown?'Hide teaching tools':'Show teaching tools');$('focus-tools').classList.toggle('active',shown);if(!shown){$('shape-menu').hidden=true;$('shapes').setAttribute('aria-expanded','false')}};
$('focus-prev').onclick=()=>changePage(page-1);$('focus-next').onclick=()=>changePage(page+1);$('focus-zoom-out').onclick=()=>changeZoom(zoom/1.2);$('focus-zoom-in').onclick=()=>changeZoom(zoom*1.2);$('focus-zoom-level').onclick=()=>changeZoom(zoom,'fit');
$('fullscreen').onclick=$('focus-fullscreen').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else await app.requestFullscreen()}catch{toast('Full screen is not available in this browser.')}};
$('prev').onclick=()=>changePage(page-1);$('next').onclick=()=>changePage(page+1);$('page-number').addEventListener('change',e=>changePage(e.target.value));$('page-number').addEventListener('keydown',e=>{if(e.key==='Enter'){changePage(e.target.value);e.target.blur()}});
$('zoom-out').onclick=()=>changeZoom(zoom/1.2);$('zoom-in').onclick=()=>changeZoom(zoom*1.2);$('zoom-level').onclick=()=>changeZoom(1);$('fit').onclick=()=>changeZoom(zoom,'fit');$('fit-width').onclick=()=>changeZoom(zoom,'width');
$('undo').onclick=undo;$('redo').onclick=redo;$('clear').onclick=clearPage;
$('new-board').onclick=()=>{if(!pdf)return;boards++;buildThumbs();changePage(count());toast('Whiteboard added');setTool('pen');scheduleSave()};
$('help').onclick=()=>$('help-dialog').showModal();$('shapes').onclick=e=>{const visible=$('shape-menu').hidden;$('shape-menu').hidden=!visible;$('shapes').setAttribute('aria-expanded',String(visible));e.stopPropagation()};document.addEventListener('click',e=>{if(!e.target.closest('.shape-wrap')){$('shape-menu').hidden=true;$('shapes').setAttribute('aria-expanded','false')}});
document.querySelectorAll('[data-tool]').forEach(b=>b.addEventListener('click',()=>{if(pdf)setTool(b.dataset.tool)}));document.querySelectorAll('[data-color]').forEach(b=>b.addEventListener('click',()=>setColor(b.dataset.color)));$('custom-color').oninput=e=>setColor(e.target.value);$('size').oninput=e=>{width=Number(e.target.value);$('size-value').textContent=width};
document.addEventListener('keydown',e=>{if(textEdit){if(e.key==='Escape'){e.preventDefault();finishTextEdit({cancel:true})}else if((e.ctrlKey||e.metaKey)&&e.key==='Enter'){e.preventDefault();finishTextEdit()}return}if(e.target.matches('input,textarea,select')||document.querySelector('dialog[open]'))return;const k=e.key.toLowerCase();if(k==='escape'&&app.classList.contains('focus-mode')){e.preventDefault();setFocus(false);return}if(k==='escape'&&app.classList.contains('presentation')){setPresent();return}if(!pdf)return;const cmd=e.ctrlKey||e.metaKey;if(cmd&&k==='z'){e.preventDefault();e.shiftKey?redo():undo();return}if(cmd&&k==='y'){e.preventDefault();redo();return}if(cmd||e.altKey)return;const tools={h:'hand',p:'pen',m:'highlight',e:'eraser',t:'text',l:'line',a:'arrow',r:'rect',o:'ellipse',v:'laser'};if(tools[k]){e.preventDefault();setTool(tools[k])}else if(k==='arrowright'||k==='pagedown'){e.preventDefault();changePage(page+1)}else if(k==='arrowleft'||k==='pageup'){e.preventDefault();changePage(page-1)}else if(k==='+'||k==='='){e.preventDefault();changeZoom(zoom*1.2)}else if(k==='-'){e.preventDefault();changeZoom(zoom/1.2)}else if(k==='0'){e.preventDefault();changeZoom(zoom,'fit')}else if(k==='f'){e.preventDefault();setPresent()}else if(k==='g'){e.preventDefault();setFocus()}});
let dbPromise;
function getDB(){if(!dbPromise)dbPromise=new Promise((resolve,reject)=>{if(!window.indexedDB){reject(new Error('Storage not available'));return}const req=indexedDB.open('bucket-pdf-classroom',1);req.onupgradeneeded=()=>req.result.createObjectStore('sessions');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)});return dbPromise}
async function readSession(){const db=await getDB();return new Promise((resolve,reject)=>{const req=db.transaction('sessions','readonly').objectStore('sessions').get('latest');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})}
async function persist(){if(!pdf||!raw)return;const id=activeDoc;const data={bytes:raw,filename,page,boards,annotations:JSON.parse(JSON.stringify(annotations)),zoom,fitMode};try{const db=await getDB();if(id!==activeDoc)return;await new Promise((resolve,reject)=>{const txn=db.transaction('sessions','readwrite');txn.objectStore('sessions').put(data,'latest');txn.oncomplete=resolve;txn.onerror=()=>reject(txn.error);txn.onabort=()=>reject(txn.error)});if(id===activeDoc)$('save-state').textContent='· Saved on device'}catch{if(id===activeDoc)$('save-state').textContent='· Not saved locally'}}
function scheduleSave(){if(!pdf)return;$('save-state').textContent='· Saving…';clearTimeout(saveTimer);saveTimer=setTimeout(persist,350)}
async function openPdf(bytes,name,restore=null){if(opening||exporting)return;finishTextEdit();cancelTextDrag();opening=true;sync();loading('Opening PDF…');let task;try{const data=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);task=pdfjs.getDocument({data:data.slice(),isEvalSupported:false,enableXfa:false,cMapUrl:'/pdfjs/cmaps/',cMapPacked:true,standardFontDataUrl:'/pdfjs/standard_fonts/'});task.onPassword=(update,reason)=>{const pass=prompt(reason===2?'Incorrect password. Try again:':'This PDF is password protected. Enter its password:');if(pass===null)task.destroy();else update(pass)};const doc=await task.promise;if(!doc.numPages)throw Error('Empty PDF');if(renderTask){try{renderTask.cancel()}catch{}}renderGeneration++;searchGen++;clearTimeout(saveTimer);activeDoc++;const old=pdf;pdf=doc;raw=data;filename=name;page=restore?clamp(Number(restore.page)||1,1,doc.numPages+(restore.boards||0)):1;boards=restore?.boards||0;annotations=restore?.annotations||{};history={};redoHistory={};zoom=restore?.zoom||1;fitMode=restore?restore.fitMode:'fit';$('empty').hidden=true;$('page-host').hidden=false;$('search-input').value='';$('search-results').replaceChildren();tabSearch(false);buildThumbs();setTool('hand');if(innerWidth>740)toggleSidebar(true);else toggleSidebar(false);await renderPage({resetScroll:true});old?.destroy().catch(()=>{});scheduleSave();toast('PDF ready · choose a teaching tool')}catch(err){console.error(err);toast('Could not open PDF. Check the file or password and try again.')}finally{opening=false;loading(null);sync()}}
async function openFile(file){if(!file)return;if(!/\.pdf$/i.test(file.name)&&file.type!=='application/pdf'){toast('Please choose a PDF file.');return}if(file.size>100*1024*1024){toast('Please choose a PDF smaller than 100 MB.');return}if(pdf&& !confirm('Open a different PDF? Your current lesson will be replaced in local autosave. Export it first if needed.'))return;try{await openPdf(await file.arrayBuffer(),file.name)}catch{toast('Unable to read this file.')}}
$('open').onclick=$('choose').onclick=()=>$('file').click();$('file').onchange=e=>{const f=e.target.files[0];e.target.value='';openFile(f)};
let dragDepth=0;view.addEventListener('dragenter',e=>{e.preventDefault();dragDepth++;$('dropzone').classList.add('dragging')});view.addEventListener('dragover',e=>{e.preventDefault();e.dataTransfer.dropEffect='copy'});view.addEventListener('dragleave',e=>{e.preventDefault();dragDepth--;if(dragDepth<=0)$('dropzone').classList.remove('dragging')});view.addEventListener('drop',e=>{e.preventDefault();dragDepth=0;$('dropzone').classList.remove('dragging');openFile(e.dataTransfer.files[0])});
$('resume').onclick=async()=>{try{const s=await readSession();if(s?.bytes)await openPdf(s.bytes,s.filename,s);else toast('No saved lesson found.')}catch{toast('No saved lesson available.')}};
readSession().then(s=>{if(s?.bytes)$('resume').hidden=false}).catch(()=>{});
async function sample(){try{const d=await PDFDocument.create(),bold=await d.embedFont(StandardFonts.HelveticaBold),regular=await d.embedFont(StandardFonts.Helvetica);const navy=rgb(.13,.18,.29),muted=rgb(.33,.39,.49),purple=rgb(.33,.28,.8),light=rgb(.94,.93,1);const add=(title,description)=>{const p=d.addPage([800,560]);p.drawRectangle({x:0,y:0,width:800,height:560,color:rgb(1,1,1)});p.drawRectangle({x:0,y:505,width:800,height:55,color:purple});p.drawText('PDF CLASSROOM   /   SAMPLE SCIENCE LESSON',{x:32,y:527,size:12,font:bold,color:rgb(1,1,1)});p.drawText(title,{x:42,y:450,size:33,font:bold,color:navy});p.drawText(description,{x:44,y:412,size:16,font:regular,color:muted});return p};const p=add('The Water Cycle','How water moves through our environment');const steps=[['Evaporation','Water warms and becomes vapor.'],['Condensation','Water vapor cools into clouds.'],['Precipitation','Water falls as rain or snow.'],['Collection','Water gathers in rivers and oceans.']];for(let i=0;i<steps.length;i++){const y=344-i*75;p.drawRectangle({x:44,y:y-34,width:712,height:60,color:light,borderColor:rgb(.88,.86,.98),borderWidth:1});p.drawText(String(i+1),{x:63,y:y-10,size:21,font:bold,color:purple});p.drawText(steps[i][0],{x:108,y:y+1,size:17,font:bold,color:navy});p.drawText(steps[i][1],{x:108,y:y-20,size:13,font:regular,color:muted})}const p2=add('Think & discuss','Use your pen to answer the questions below.');const questions=['1. What makes water evaporate?','2. How do clouds form?','3. Why is the water cycle important?'];questions.forEach((q,i)=>{const y=345-i*104;p2.drawText(q,{x:45,y,size:19,font:bold,color:navy});p2.drawLine({start:{x:45,y:y-50},end:{x:755,y:y-50},thickness:.8,color:rgb(.79,.82,.88)})});await openPdf(await d.save(),'Water Cycle - Sample Lesson.pdf')}catch(err){console.error(err);toast('Could not open the sample lesson.')}};
$('demo').onclick=sample;
async function exportPdf(){if(!pdf||exporting)return;finishTextEdit();exporting=true;sync();const doc=pdf,marks=JSON.parse(JSON.stringify(annotations)),total=count();try{const result=await PDFDocument.create();for(let n=1;n<=total;n++){loading('Preparing page '+n+' of '+total+'…');const p=n<=doc.numPages?await doc.getPage(n):null;const v=p?p.getViewport({scale:1}):{width:960,height:540};const scale=Math.min(2,2800/Math.max(v.width,v.height));const canvas=document.createElement('canvas');canvas.width=Math.ceil(v.width*scale);canvas.height=Math.ceil(v.height*scale);const c=canvas.getContext('2d');c.fillStyle='white';c.fillRect(0,0,canvas.width,canvas.height);if(p)await p.render({canvasContext:c,viewport:p.getViewport({scale}),background:'#ffffff'}).promise;c.setTransform(canvas.width/v.width,0,0,canvas.height/v.height,0,0);(marks[n]||[]).forEach(a=>paint(c,a));const blob=await new Promise((res,rej)=>canvas.toBlob(b=>b?res(b):rej(Error('Could not render page')),'image/png'));const image=await result.embedPng(await blob.arrayBuffer());const dest=result.addPage([v.width,v.height]);dest.drawImage(image,{x:0,y:0,width:v.width,height:v.height});canvas.width=canvas.height=0;await new Promise(r=>setTimeout(r,0))}const data=await result.save();const url=URL.createObjectURL(new Blob([data],{type:'application/pdf'}));const a=document.createElement('a');a.href=url;a.download=filename.replace(/\.pdf$/i,'')+' - annotated.pdf';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);toast('Annotated PDF exported.')}catch(err){console.error(err);toast('Export failed. Try a smaller PDF or free device memory.')}finally{exporting=false;loading(null);sync()}}
$('export').onclick=exportPdf;setColor(color);setTool(tool);if(innerWidth<=740)toggleSidebar(false);sync();

