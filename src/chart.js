import { createDepthSync } from './depth-sync.js';
import {serializeCSV,capturePNG,downloadBlob} from './exports.js';
import {pricePrecision} from './numbers.js';
import {axisPriceFormat,displayPrice} from './currency.js';
import {rangeForPreset,zoomRange,windowInfo,classifyRange,historyCursor} from './chart-window.js';
import {palette} from './theme.js';
import {mergeCandleHistory,parseLiveQuote,usableQuote} from './market-integrity.js';
import {parsePartialBook} from './live-market.js';
import {normalizeTrade} from './order-flow.js';
import {createChart,CandlestickSeries,BarSeries,LineSeries,ColorType,CrosshairMode,createSeriesMarkers} from 'lightweight-charts';
import {renderStudies,normalizeStudyIds,STUDIES} from './studies.js';
import {buildAutoSetup,chartSignalEvents} from './auto-setup.js';
import {peakVolumeVwap,previousPeriodLevels,structureTools} from './structure-tools.js';
import {heikinAshi,technicalSummary,normalizeCandles} from './analytics.js';
import {AUTO_GUIDES,TWO_POINT_DRAWINGS,normalizePreferences} from './preferences.js';
import {api,peekApiCache} from './api.js';import {esc,download,toast} from './ui.js';
import {chartScrollOptions,isChartTouch} from './phone-layout.js';
const seconds={'1m':60,'5m':300,'15m':900,'1h':3600,'4h':14400,'1d':86400};
const HISTORY_LIMIT=4000;
const HISTORY_EDGE=34;
const HISTORY_GESTURE_MS=1800,HISTORY_RETRY_MS=3000,DAY=86400;
const periodGuides=new Set(['prev-day','prev-week','daily-pivots']);
const sameBar=(a,b)=>a.time===b.time&&a.open===b.open&&a.high===b.high&&a.low===b.low&&a.close===b.close&&a.volume===b.volume;
const types={candles:CandlestickSeries,bars:BarSeries,line:LineSeries,heikin:CandlestickSeries};
export function parseStreamBar(d){const k=d?.k;if(!k)return null;return normalizeCandles([{time:Math.floor(+k.t/1000),open:+k.o,high:+k.h,low:+k.l,close:+k.c,volume:+k.v}])[0]??null;}
export class TerminalChart {
 constructor({host,workspace,save,onQuote,onSummary,onBook,onTrade,onStatus,onDrawings,onToolChange,onWindow,phoneView,deskMode='pro'}){Object.assign(this,{host,workspace,save,onQuote,onSummary,onBook,onTrade,onStatus,onDrawings,onToolChange,onWindow,phoneView,deskMode});this.studyBars=[];this.bars=[];this.visibleSignals=[];this.confirmedThrough=0;this.latestSnapshotAt=0;this.confirmedStreamBars=new Set();this.analysisRevision=0;this.generation=0;this.drawMode='cursor';this.magnet=false;this.pendingPoint=null;this.previewPoint=null;this.drawPointerDown=null;this.previewFrame=0;this.disposed=false;this.historyStatus='idle';this.indicators={ema:true,sma:false,bb:false,vwap:false};this.period=20;this.rsiPeriod=14;this.oscillator='rsi';this.style='candles';this.interval='1h';this.instrument={venue:'binance',symbol:'BTCUSDT',base:'BTC',quote:'USDT'};this.streamState='connecting';this.lastStream=0;this.liveRevision=0;this.barRevisions=new Map();this.barEvents=new Map();const p=normalizePreferences(workspace.preferences);this.indicators=p.indicators;this.period=p.period;this.smaPeriods=p.smaPeriods;this.rsiPeriod=p.rsiPeriod;this.oscillator=p.oscillator;this.autoGuide=deskMode==='basic'&&['zones','profile'].includes(p.autoGuide)?'range':p.autoGuide;this.signalKinds=p.signalKinds;const defaultStudies=!p.studyIds&&p.indicators.ema&&!p.indicators.sma&&!p.indicators.bb&&!p.indicators.vwap&&p.oscillator==='rsi'?['ema','supertrend','rsi','volume']:[...Object.keys(p.indicators).filter(x=>p.indicators[x]),p.oscillator];this.studyIds=normalizeStudyIds((deskMode==='basic'?p.basicStudyIds??p.studyIds:p.studyIds)??defaultStudies);this.style=p.style;this.markers=p.markers;this.viewPreset=p.view;}
 activeStudies(){return this.studyIds.filter(id=>this.deskMode==='pro'||!STUDIES[id]?.proOnly);}
 get key(){return `${this.instrument.venue}:${this.instrument.symbol}:${this.interval}`;}
 status(s){if(this.streamState!==s){this.streamState=s;this.onStatus(s);}}
 fetch(path){return api(path,{signal:this.networkController?.signal});}
 currentQuote(now=Date.now()){return usableQuote(this.quote,this.instrument,now);}
 freshStream(){return this.lastStream>0&&Date.now()-this.lastStream<20000;}
 async refresh(){if(this.disposed)return;if(this.historyAnchor||!this.bars.length)return this.load(this.instrument,this.interval,{before:this.historyAnchor});return Promise.allSettled([this.poll(this.generation),this.reconcile(this.generation)]);}
 async load(instrument=this.instrument,interval=this.interval,{before=null,initialQuote=null}={}){
  if(this.disposed)return;
  this.clearSignalFocus();
  this.lastRangeGesture=null;this.historyRetryAt=0;
  this.referenceDays=[];this.referenceRequest=null;this.referenceCursor=null;this.referenceRetryAt=0;this.periodBeforeAt=null;
  this.instrument=instrument;this.interval=interval;this.historyAnchor=before;this.generation++;const gen=this.generation;this.stopNetwork();this.networkController=new AbortController();this.gestureController?.abort();this.liveRevision=0;this.confirmedThrough=0;this.latestSnapshotAt=0;this.confirmedStreamBars.clear();this.studyBars=[];this.visibleSignals=[];this.markerDescriptions=null;this.autoSetup=null;this.barRevisions=new Map();this.barEvents=new Map();this.observer?.disconnect();this.chart?.remove();this.chart=null;this.series=null;this.svg=null;this.bars=[];this.historyStatus='idle';this.historyNotice='';this.quote=initialQuote;this.candleMeta=null;this.lastStream=0;this.lastSocketFrame=0;this.reconnectAttempt=0;this.wsEndpointIdx=0;this.lastKlineReceived=0;this.lastBookAt=0;this.lastTradeAt=0;this.bookSequence=0;this.pendingPoint=null;this.previewPoint=null;this.drawPointerDown=null;this.lastLiveSummaryAt=0;this.lastLiveSummaryPrice=null;this.status('loading');this.onWindow?.({visible:0,total:0,start:null,end:null});this.onQuote(initialQuote);this.onBook(null);this.onTrade?.(null);this.onSummary({ready:false});this.onDrawings();

  const candlePath=`candles?venue=${instrument.venue}&symbol=${instrument.symbol}&interval=${interval}${before?'&before='+before:''}`;
  const warm=!before?peekApiCache(candlePath,{maxAgeMs:300_000}):null;
  let warmPainted=false;
  if(warm?.data?.bars?.length){
   const warmBars=normalizeCandles(warm.data.bars);
   if(warmBars.length){
    this.bars=warmBars;this.candleMeta=warm;this.latestSnapshotAt=this.snapshotCutoff(warm,Date.now());
    this.observeStudyBars(this.bars,this.latestSnapshotAt);
    this.build();this.updateSummary();this.status('snapshot');
    if(!this.quote)this.onQuote({price:this.bars.at(-1).close,source:'candle',updatedAt:warm.fetchedAt,stale:warm.cache==='stale'});
    warmPainted=true;
   }
  }
  if(!warmPainted){
   this.host.innerHTML='<div class="chart-loading"><span class="loader"></span> Connecting to '+esc(instrument.venue)+' market data…</div>';
  }
  // Open live WebSocket in parallel with candle REST fetch so real-time prices stream with zero wait!
  if(!before&&typeof WebSocket==='function')this.connect(gen,{reconcileOnOpen:false});

  try{
   const requestedAt=Date.now();
   let response;
   try{response=await this.fetch(candlePath);}
   catch(firstErr){
    if(gen!==this.generation||this.disposed||firstErr?.name==='AbortError'||(firstErr?.status&&firstErr.status<500))throw firstErr;
    await new Promise(r=>setTimeout(r,350));
    if(gen!==this.generation||this.disposed)return;
    response=await this.fetch(candlePath);
   }
   if(gen!==this.generation||this.disposed)return;
   if(warmPainted){
    this.applyHistory(response,this.liveRevision,requestedAt);
    if(!this.freshStream())this.status(response.cache==='stale'?'stale':'snapshot');
   }else{
    this.bars=normalizeCandles(response.data?.bars??[]).filter(bar=>!before||bar.time<before);
    if(!this.bars.length)throw Error(before?'No provider candles before that date for this pair and interval.':'No valid candles available');
    this.candleMeta=response;this.latestSnapshotAt=this.snapshotCutoff(response,requestedAt);
    this.observeStudyBars(this.bars,Math.min(before??Infinity,this.latestSnapshotAt));
    this.build();this.updateSummary();
    if(!this.freshStream())this.status(before?'archive':response.cache==='stale'?'stale':'snapshot');
    if(!before&&!this.quote)this.onQuote({price:this.bars.at(-1).close,source:'candle',updatedAt:response.fetchedAt,stale:response.cache==='stale'});
   }
   if(before)return;
   if(!this.socket&&typeof WebSocket==='function')this.connect(gen,{reconcileOnOpen:false});
   this.poll(gen);
   this.pollTimer=setInterval(()=>{if(!document.hidden)this.poll(gen);},10000);
   this.healthTimer=setInterval(()=>this.checkConnection(gen),5000);
  }catch(e){
   if(gen!==this.generation||this.disposed)return;
   if(warmPainted){
    if(!this.freshStream())this.status('delayed');
    this.pollTimer=setInterval(()=>{if(!document.hidden)this.poll(gen);},10000);
    this.healthTimer=setInterval(()=>this.checkConnection(gen),5000);
    return;
   }
   // A ticker may arrive during the REST retry. Retire that connection and
   // any scheduled reconnect before reporting that the chart is unavailable.
   this.stopNetwork();
   this.lastStream=0;this.lastSocketFrame=0;this.lastBookAt=0;this.lastTradeAt=0;
   this.quote=null;this.onQuote(null);this.onBook(null);this.onTrade?.(null);
   this.host.innerHTML=`<div class="chart-loading error-state"><strong>Chart unavailable</strong><p>${esc(e.message)}</p><button data-action="retry-chart" class="button">Retry connection</button><small>Select another venue or instrument. No synthetic candles are shown.</small></div>`;this.status('unavailable');this.historyStatus='unavailable';this.onWindow?.({visible:0,total:0,historyStatus:'unavailable'});
  }
 }
 build(){
  if(this.rangeFrame){cancelAnimationFrame(this.rangeFrame);this.rangeFrame=0;}this.lastRangeGesture=null;
  const p=palette();const range=this.chart?.timeScale().getVisibleLogicalRange();this.observer?.disconnect();this.chart?.remove();this.host.innerHTML='<div class="chart-canvas"></div><svg class="drawing-layer" aria-hidden="true"></svg><div class="crosshair-hud"></div>';const el=this.host.querySelector('.chart-canvas');this.svg=this.host.querySelector('svg');
  this.chart=createChart(el,{autoSize:true,layout:{background:{type:ColorType.Solid,color:p.panel},textColor:p.text,fontSize:11,fontFamily:'ui-monospace, monospace',attributionLogo:true,panes:{separatorColor:p.border,separatorHoverColor:p.accent,enableResize:true}},grid:{vertLines:{color:p.grid},horzLines:{color:p.grid}},crosshair:{mode:CrosshairMode.Normal,vertLine:{color:p.text,labelBackgroundColor:p.border},horzLine:{color:p.text,labelBackgroundColor:p.border}},rightPriceScale:{borderColor:p.border,scaleMargins:{top:.08,bottom:.14}},timeScale:{borderColor:p.border,timeVisible:true,secondsVisible:false,rightOffset:9,minBarSpacing:.2,fixLeftEdge:true},handleScroll:chartScrollOptions(this.drawMode,this.phoneView?.matches),handleScale:true});
  const options={upColor:p.up,downColor:p.down,borderVisible:false,wickUpColor:p.up,wickDownColor:p.down,color:p.accent,lineWidth:2,priceFormat:axisPriceFormat(pricePrecision(this.bars.at(-1)?.close),this.instrument.quote)};
  this.series=this.chart.addSeries(types[this.style],options);const display=this.style==='heikin'?heikinAshi(this.bars):this.bars;this.series.setData(this.style==='line'?display.map(b=>({time:b.time,value:b.close})):display);this.seriesFirstTime=this.bars[0]?.time;this.seriesLastTime=this.bars.at(-1)?.time;
  this.studyView=null;this.anchoredVwapSeries=null;this.host.classList.remove('stacked-study-panes');this.markerApi=createSeriesMarkers(this.series,[]);this.renderIndicators();
  if(range)this.chart.timeScale().setVisibleLogicalRange(range);else this.setViewPreset(this.viewPreset==='recent'?'recent':'all');this.notifyWindow();
  this.chart.subscribeCrosshairMove(p=>{
   const el=this.host.querySelector('.crosshair-hud');
   if(el){
    const b=p.seriesData.get(this.series),show=value=>displayPrice(value,this.instrument.quote);
    el.textContent=b?('open'in b?`O ${show(b.open)}   H ${show(b.high)}   L ${show(b.low)}   C ${show(b.close)}`:`Price ${show(b.value)}`)+(this.markerDescriptions?.has(p.time)?' · '+this.markerDescriptions.get(p.time):''):'';
   }
  });
  this.gestureController?.abort();
  this.gestureController=new AbortController();
  const drawSignal={signal:this.gestureController.signal};
  const listenerOptions={capture:true,passive:true,signal:this.gestureController.signal};
  // Native pointer-driven drawing handler avoids Lightweight Charts' 500ms double-click suppression
  // and supports both Click-Move-Click (at any speed) and Press-Drag-Release on desktop & touch.
  el.addEventListener('pointerdown',event=>{
   if(this.drawMode==='cursor'||event.button!==0||event.isPrimary===false)return;
   const pos=this.pointerToChartCoords(event);
   if(!pos||pos.x<0||pos.x>pos.plotWidth||pos.y<0)return;
   if(pos.y>pos.paneHeight){
    if(pos.y<pos.height-26)toast('Click inside the upper price candle pane to draw.');
    return;
   }
   if(this.drawMode==='erase'){
    this.drawPointerDown={x:pos.x,y:pos.y,pointerId:event.pointerId,hadPending:false};
    return;
   }
   const point=this.resolveChartPoint({point:{x:pos.x,y:pos.y}});
   if(!point){toast('Click inside the price range above $0 to draw.');return;}
   const hadPending=Boolean(this.pendingPoint);
   this.drawPointerDown={x:pos.x,y:pos.y,pointerId:event.pointerId,hadPending};
   if(TWO_POINT_DRAWINGS.has(this.drawMode)&&!hadPending){
    this.pendingPoint=point;this.previewPoint=point;this.draw();
   }
  },drawSignal);
  el.addEventListener('pointermove',event=>{
   if(this.drawMode==='cursor'||!this.pendingPoint||!TWO_POINT_DRAWINGS.has(this.drawMode))return;
   const pos=this.pointerToChartCoords(event);
   if(!pos||pos.x<0||pos.x>pos.plotWidth||pos.y<0||pos.y>pos.paneHeight)return;
   const next=this.resolveChartPoint({point:{x:pos.x,y:pos.y}});
   if(next){
    this.previewPoint=next;
    if(!this.previewFrame){
     this.previewFrame=requestAnimationFrame(()=>{this.previewFrame=0;if(!this.disposed)this.draw();});
    }
   }
  },drawSignal);
  window.addEventListener('pointerup',event=>{
   const down=this.drawPointerDown;
   this.drawPointerDown=null;
   if(!down||this.drawMode==='cursor')return;
   if(event.pointerId!==undefined&&down.pointerId!==undefined&&event.pointerId!==down.pointerId)return;
   const pos=this.pointerToChartCoords(event);
   if(!pos)return;
   const insidePlot=el.contains(event.target)&&pos.x>=0&&pos.x<=pos.plotWidth&&pos.y>=0&&pos.y<=pos.paneHeight;
   const dragDist=Math.hypot(pos.x-down.x,pos.y-down.y);
   if(this.drawMode==='erase'){
    if(!insidePlot||dragDist>=14)return;
    const target=this.findDrawingNear(pos.x,pos.y);
    if(target){
     this.workspace.drawings[this.key]=(this.workspace.drawings[this.key]??[]).filter(x=>x.id!==target.id);
     this.save();this.draw();this.onDrawings();
     toast('Drawing erased.');
    }else toast('Click directly on a manual drawing to erase it.');
    return;
   }
   if(!TWO_POINT_DRAWINGS.has(this.drawMode)){
    if(!insidePlot||dragDist>=14)return;
    const point=this.resolveChartPoint({point:{x:pos.x,y:pos.y}});
    if(!point)return;
    this.addDrawing([point]);
    this.setTool('cursor');
    return;
   }
   if(!down.hadPending&&dragDist<14){
    if(insidePlot)toast('Move pointer and click the second anchor (Esc to cancel).');
    return;
   }
   if(down.hadPending&&!insidePlot)return;
   const cx=Math.max(0,Math.min(pos.plotWidth,pos.x));
   const cy=Math.max(0,Math.min(pos.paneHeight,pos.y));
   const point=this.resolveChartPoint({point:{x:cx,y:cy}});
   if(!point||!this.pendingPoint)return;
   const x1=this.resolveTimeCoord(this.pendingPoint.time),y1=this.series.priceToCoordinate(this.pendingPoint.price);
   const x2=this.resolveTimeCoord(point.time),y2=this.series.priceToCoordinate(point.price);
   if(Number.isFinite(x1)&&Number.isFinite(y1)&&Number.isFinite(x2)&&Number.isFinite(y2)&&Math.hypot(x2-x1,y2-y1)<8){
    toast('Second anchor is too close — move further away on the chart.');
    return;
   }
   this.addDrawing([this.pendingPoint,point]);
   this.pendingPoint=null;this.previewPoint=null;
   this.setTool('cursor');
  },drawSignal);
  window.addEventListener('pointercancel',()=>{this.drawPointerDown=null;},drawSignal);
  const gesture=()=>{this.markViewportGesture();this.scheduleRangeRender();};
  let touchStart;
  this.host.addEventListener('wheel',gesture,listenerOptions);
  this.host.addEventListener('touchstart',event=>{touchStart=event.touches[0];},listenerOptions);
  this.host.addEventListener('touchmove',event=>{
   if(this.drawMode==='cursor'&&(!this.phoneView?.matches||isChartTouch(touchStart,event.touches)))gesture();
  },listenerOptions);
  this.host.addEventListener('pointermove',event=>{if(this.drawMode==='cursor'&&event.buttons&&event.pointerType!=='touch')gesture();},listenerOptions);
  this.chart.timeScale().subscribeVisibleLogicalRangeChange(()=>this.scheduleRangeRender());
  this.chart.timeScale().subscribeSizeChange(()=>{
   if(['all','recent'].includes(this.viewPreset))requestAnimationFrame(()=>this.resizeView());
   else this.scheduleRangeRender();
  });
  this._lastSize={w:el.clientWidth,h:el.clientHeight};
  this.observer=new ResizeObserver(()=>requestAnimationFrame(()=>{
   if(this.disposed||!this.chart)return;
   const w=this.host.clientWidth,h=this.host.clientHeight;
   if(w>20&&h>20&&(this._lastSize.w<20||this._lastSize.h<20||Math.abs(w-this._lastSize.w)>2||Math.abs(h-this._lastSize.h)>2)){
    this._lastSize={w,h};
    this.chart.resize(w,h);
   }
   this.resizeView();
  }));
  this.observer.observe(this.host);this.draw();requestAnimationFrame(()=>{if(!this.disposed)this.notifyWindow();});
 }
 renderIndicators(incremental=false,{refreshAnalysis=true}={}){
  if(!this.chart)return;const p=palette(),cutoff=this.completedCutoff();
  const compact=this.host?.clientWidth>0?this.host.clientWidth<520:Boolean(this.phoneView?.matches);
  this.studyView=renderStudies(this.chart,this.series,this.studyView,this.bars,this.activeStudies(),{period:this.period,smaPeriods:this.smaPeriods,rsiPeriod:this.rsiPeriod,interval:this.interval,completedBefore:cutoff,palette:p,incremental,confirmed:this.studyBars,quote:this.instrument.quote,customStudies:this.workspace?.customStudies??[],compact});
  if(refreshAnalysis)this.renderAnalysis(cutoff,p);
  else if(periodGuides.has(this.autoGuide)&&Math.floor(this.bars.at(-1)?.time/DAY)!==this.periodBeforeAt){
   this.syncPeriodGuide(cutoff);
   this.analysisRevision++;
   this.updateSummary();
  }
  if(this.studyView.paneChanged){
   const panes=this.chart.panes();
   this.host.classList.toggle('stacked-study-panes',panes.length>2);
   for(const pane of panes.slice(1))pane.setHeight(96);
   if(panes.length>1)panes[0].setHeight(Math.max(140,this.host.clientHeight-22-96*(panes.length-1)));
   else if(panes.length===1&&this.host.clientHeight>60)panes[0].setHeight(this.host.clientHeight);
  }
  this.draw();
 }
 applyCurrency(){
  if(!this.series)return;
  const priceFormat=axisPriceFormat(pricePrecision(this.bars.at(-1)?.close),this.instrument.quote);
  this.series.applyOptions({priceFormat});
  this.anchoredVwapSeries?.applyOptions({priceFormat});
  for(const item of this.studyView?.series.values()??[]){
   if(item.usesQuote)item.series.applyOptions({priceFormat});
  }
  const hud=this.host.querySelector('.crosshair-hud');
  if(hud)hud.textContent='';
  this.draw();
 }
 renderAnalysis(cutoff,colors){
  const step=seconds[this.interval];
  const closed=this.studyBars.filter(bar=>bar.time+step<=cutoff);
  const kinds=this.deskMode==='basic'?['range']:[...this.signalKinds,...(this.markers?['ema']:[])];
  this.visibleSignals=chartSignalEvents(this.bars,closed,{step,kinds,rsiPeriod:this.rsiPeriod});
  this.analysisRevision++;
  const stale=this.candleMeta?.cache==='stale'&&!this.confirmedStreamBars.has(closed.at(-1)?.time);
  this.autoSetup=buildAutoSetup(closed,{interval:this.interval,completedBefore:cutoff,nowSeconds:this.historyAnchor??Date.now()/1000,stale,events:this.visibleSignals});
  if(this.deskMode==='pro'){
   const extra=structureTools(closed,step,cutoff);
   const smartGuides=[],smartLevels=[];
   const primaryZones=(extra.zones?.levels??[]).filter(lv=>lv.shortLabel==='R1'||lv.shortLabel==='S1');
   if(primaryZones.length){
    for(const lv of primaryZones){
     smartLevels.push(lv);
     const match=extra.guides.find(g=>g.id.startsWith('zones-')&&g.label===lv.name);
     if(match)smartGuides.push({...match,id:'auto-all-'+match.id});
    }
   }else if(this.autoSetup.range){
    const lastClose=closed.at(-1)?.close;
    const dist=p=>lastClose>0?(p/lastClose-1)*100:null;
    smartLevels.push({name:'Range high',price:this.autoSetup.range.high,distancePct:dist(this.autoSetup.range.high)},{name:'Range low',price:this.autoSetup.range.low,distancePct:dist(this.autoSetup.range.low)});
    for(const g of this.autoSetup.guides.filter(g=>g.id.startsWith('range-')))smartGuides.push({...g,id:'auto-all-'+g.id,shortLabel:g.id==='range-high'?'Range High':'Range Low'});
   }
   const trendGuide=this.autoSetup.guides.find(g=>g.id==='swing-trend');
   if(trendGuide)smartGuides.push({...trendGuide,id:'auto-all-trend',shortLabel:trendGuide.label.includes('rising')?'Rising Trend':'Falling Trend'});
   const latestBreak=extra.guides.filter(g=>g.id.startsWith('structure-break-')).at(-1);
   if(latestBreak){
    smartGuides.push({...latestBreak,id:'auto-all-break'});
    const brLevel=extra.structure?.levels?.[0];
    if(brLevel)smartLevels.push(brLevel);
   }
   const topZone=extra.guides.find(g=>g.id.startsWith('fvg-')||g.id.startsWith('order-blocks-'));
   if(topZone){
    smartGuides.push({...topZone,id:'auto-all-zone'});
    const zLevel=(extra.fvg?.levels??extra['order-blocks']?.levels??[])[0];
    if(zLevel)smartLevels.push(zLevel);
   }
   const smartSummary=smartGuides.length?{label:'Smart Auto Structure',detail:'Combines nearest confirmed Support/Resistance (or 20-bar range), active swing trendline, latest BOS/CHoCH break, and nearest unmitigated imbalance zone without chart clutter.',levels:smartLevels}:null;
   this.autoSetup={...this.autoSetup,zones:extra.zones,profile:extra.profile,fvg:extra.fvg,'order-blocks':extra['order-blocks'],'atr-bands':extra['atr-bands'],structure:extra.structure,'auto-all':smartSummary,guides:[...this.autoSetup.guides,...extra.guides,...smartGuides]};
  }
  this.syncPeriodGuide(cutoff);
  this.syncAnchoredVwap(cutoff,colors);
  const marks=new Map();
  this.markerDescriptions=new Map();
  for(const signal of this.visibleSignals){
   const {time,label,price,direction,id}=signal,key=`${time}:${direction}`,up=direction==='up';
   this.markerDescriptions.set(time,[this.markerDescriptions.get(time),label].filter(Boolean).join(' · '));
   if(!marks.has(key))marks.set(key,{time,price,id,position:up?'atPriceBottom':'atPriceTop',shape:up?'arrowUp':'arrowDown',color:up?colors.up:colors.down});
  }
  this.signalMarks=[...marks.values()];
  if(this.focusedSignal){
   const latest=this.visibleSignals.find(event=>event.id===this.focusedSignal.id)??null;
   this.setFocusedSignal(latest);
  }else this.paintSignalMarkers(colors);
 }
 setAutoGuide(key){
  if(!AUTO_GUIDES.includes(key))return false;
  this.autoGuide=key;
  const cutoff=this.completedCutoff();
  this.syncPeriodGuide(cutoff);
  this.syncAnchoredVwap(cutoff);
  this.analysisRevision++;
  this.draw();
  return true;
 }
 syncAnchoredVwap(cutoff,colors=palette()){
  if(!this.chart||!this.autoSetup)return;
  const result=this.autoGuide==='anchored-vwap'&&!this.manualDrawing
   ?peakVolumeVwap(this.studyBars,seconds[this.interval],cutoff):null;
  this.autoSetup['anchored-vwap']=result;
  if(!result){
   if(this.anchoredVwapSeries)this.chart.removeSeries(this.anchoredVwapSeries);
   this.anchoredVwapSeries=null;
   return;
  }
  this.anchoredVwapSeries??=this.chart.addSeries(LineSeries,{color:colors.cyan,lineWidth:2,lastValueVisible:true,priceLineVisible:false,
   priceFormat:axisPriceFormat(pricePrecision(this.bars.at(-1)?.close),this.instrument.quote)});
  this.anchoredVwapSeries.setData(result.series);
 }
 syncPeriodGuide(cutoff){
  const key=this.autoGuide,visibleTime=this.bars.at(-1)?.time;
  if(!this.autoSetup||!periodGuides.has(key)||!Number.isFinite(visibleTime))return;
  this.periodBeforeAt=Math.floor(visibleTime/DAY);
  const result=previousPeriodLevels(this.studyBars,seconds[this.interval],visibleTime,cutoff,key)
   ?? previousPeriodLevels(this.referenceDays??[],DAY,visibleTime,cutoff,key);
  this.autoSetup[key]=result;
  this.autoSetup.guides=this.autoSetup.guides.filter(guide=>!guide.id.startsWith(key+'-'));
  if(result)this.autoSetup.guides.push(...result.guides);
  else if(this.interval!=='1d')this.fetchPeriodGuide(visibleTime);
 }
 fetchPeriodGuide(visibleTime){
  const cursor=Math.floor(visibleTime/DAY)*DAY;
  if(this.referenceRequest||this.referenceCursor===cursor||Date.now()<(this.referenceRetryAt??0))return;
  const generation=this.generation,{venue,symbol}=this.instrument,request={};
  this.referenceRequest=request;
  this.fetch(`candles?venue=${venue}&symbol=${symbol}&interval=1d&before=${cursor}`)
   .then(response=>{
    if(this.disposed||this.generation!==generation||this.referenceRequest!==request)return;
    this.referenceDays=normalizeCandles(response.data?.bars??[]).filter(bar=>bar.time+DAY<=cursor);
    this.referenceCursor=cursor;
    this.syncPeriodGuide(this.completedCutoff());
    this.analysisRevision++;
    this.draw();
    this.updateSummary();
   })
   .catch(()=>{if(this.generation===generation)this.referenceRetryAt=Date.now()+HISTORY_RETRY_MS;})
   .finally(()=>{if(this.referenceRequest===request)this.referenceRequest=null;});
 }
 paintSignalMarkers(colors=palette()){
  const marks=this.signalMarks??[],selected=this.focusedSignal;
  if(!selected){this.markerApi?.setMarkers(marks);return;}
  const point={id:'selected:'+selected.id,time:selected.time,price:selected.price,position:'atPriceMiddle',shape:'circle',color:colors.gold,size:1.6};
  // Lightweight Charts requires the sequence to remain time-ordered.
  this.markerApi?.setMarkers([...marks,point].sort((a,b)=>a.time-b.time));
 }
 setFocusedSignal(signal){
  this.focusedSignal=signal;
  this.paintSignalMarkers();
  this.onSignalFocus?.(signal);
 }
 clearSignalFocus(){
  if(this.focusedSignal)this.setFocusedSignal(null);
 }
 focusSignal(id){
  const signal=this.visibleSignals.find(item=>item.id===id);
  if(!signal||!this.chart||!this.series)return false;
  const scale=this.chart.timeScale(),index=scale.timeToIndex(signal.time);
  if(index===null)return false;
  const view=scale.getVisibleLogicalRange();
  const span=Math.min(this.bars.length+4,Math.max(16,Math.min(80,view?view.to-view.from:32)));
  const from=Math.max(-1,Math.min(this.bars.length+3-span,index-span/2));
  this.viewPreset='custom';
  this.lastRangeGesture=null;
  scale.setVisibleLogicalRange({from,to:from+span});
  this.chart.setCrosshairPosition(signal.price,signal.time,this.series);
  this.setFocusedSignal(signal);
  this.notifyWindow();
  return true;
 }
 snapshotCutoff(response,requestedAt=Date.now()){const fetched=Date.parse(response?.fetchedAt);return Number.isFinite(fetched)?Math.floor(Math.min(fetched,requestedAt)/1000):0;}
 observeStudyBars(bars,cutoff,{stale=false,revision=Infinity}={}){
  const interval=seconds[this.interval];
  const confirmed=bars.filter(b=>b.time%interval===0&&b.time+interval<=cutoff);
  if(!confirmed.length)return false;
  const previous=this.studyBars;
  const merged=mergeCandleHistory(previous,confirmed,this.barRevisions,revision,{limit:HISTORY_LIMIT,stale});
  if(previous.length===merged.length&&previous.every((bar,i)=>sameBar(bar,merged[i])))return false;
  this.studyBars=merged;
  this.confirmedThrough=merged.at(-1).time+interval;
  return true;
 }
 completedCutoff(now=Math.floor(Date.now()/1000)){return Math.min(now,this.historyAnchor??Infinity,this.confirmedThrough);}
 getLiveBar(){
  if(this.historyAnchor||!this.bars.length)return null;
  const step=seconds[this.interval];
  const last=this.bars.at(-1);
  if(!last||!step)return null;
  const lastClosedTime=this.studyBars.at(-1)?.time??0;
  const q=this.currentQuote();
  const qPrice=Number.isFinite(q?.price)&&q.price>0?q.price:null;
  if(last.time>lastClosedTime){
   if(!qPrice)return last;
   return {...last,close:qPrice,high:Math.max(last.high,qPrice),low:Math.min(last.low,qPrice)};
  }
  if(!qPrice)return null;
  const nowSec=Math.floor(Date.now()/1000);
  const openTime=Math.max(lastClosedTime+step,Math.floor(nowSec/step)*step);
  const base=last.close;
  return {time:openTime,open:base,high:Math.max(base,qPrice),low:Math.min(base,qPrice),close:qPrice,volume:0};
 }
 applyLiveQuoteToFormingBar(quote){
  if(this.disposed||this.historyAnchor||!this.bars.length||!quote||!Number.isFinite(quote.price)||quote.price<=0)return;
  const step=seconds[this.interval];
  if(!step)return;
  const last=this.bars.at(-1);
  const lastClosedTime=this.studyBars.at(-1)?.time??0;
  if(this.confirmedStreamBars.has(last.time))return;
  const nowSec=Math.floor(Date.now()/1000);
  const bucket=Math.floor(nowSec/step)*step;
  const price=quote.price;
  if(last.time===bucket&&last.time>lastClosedTime){
   const nextHigh=Math.max(last.high,price),nextLow=Math.min(last.low,price);
   if(last.close===price&&last.high===nextHigh&&last.low===nextLow)return;
   this.bars[this.bars.length-1]={...last,close:price,high:nextHigh,low:nextLow};
   if(this.series&&this.style!=='heikin'){
    const updated=this.bars.at(-1);
    this.series.update(this.style==='line'?{time:updated.time,value:updated.close}:updated);
   }
  }else if(this.instrument.venue==='coinbase'&&bucket>last.time&&bucket>lastClosedTime){
   const open=last.close;
   const forming={time:bucket,open,high:Math.max(open,price),low:Math.min(open,price),close:price,volume:0};
   this.bars.push(forming);
   if(this.bars.length>HISTORY_LIMIT)this.bars.shift();
   if(this.series&&this.style!=='heikin'){
    this.series.update(this.style==='line'?{time:forming.time,value:forming.close}:forming);
    this.seriesLastTime=forming.time;
   }
  }
 }
 scheduleLiveSummary(price,{immediate=false}={}){
  if(this.disposed||this.historyAnchor||!this.studyBars.length)return;
  if(typeof document!=='undefined'&&document.hidden)return;
  const now=Date.now();
  const elapsed=now-(this.lastLiveSummaryAt??0);
  const moved=Number.isFinite(price)&&Number.isFinite(this.lastLiveSummaryPrice)&&this.lastLiveSummaryPrice>0
   ?Math.abs(price-this.lastLiveSummaryPrice)/this.lastLiveSummaryPrice>=0.0012
   :false;
  const fire=()=>{
   clearTimeout(this.liveSummaryTimer);
   this.liveSummaryTimer=null;
   if(this.disposed||this.historyAnchor)return;
   this.lastLiveSummaryAt=Date.now();
   if(Number.isFinite(price))this.lastLiveSummaryPrice=price;
   this.updateSummary();
  };
  if(immediate||elapsed>=1200||(moved&&elapsed>=350)){
   fire();
   return;
  }
  if(!this.liveSummaryTimer){
   this.liveSummaryTimer=setTimeout(fire,Math.max(120,1200-elapsed));
  }
 }
 updateSummary(){const cutoff=this.completedCutoff();this.onSummary(technicalSummary(this.studyBars.filter(b=>b.time<cutoff)));}
 applyHistory(response,revision,requestedAt=Date.now()){
  const incoming=normalizeCandles(response.data?.bars??[]);if(!incoming.length)throw Error('Invalid historical candles');
  const previous=this.bars,stale=response.cache==='stale',cutoff=this.snapshotCutoff(response,requestedAt);
  const previousStale=this.candleMeta?.cache==='stale';
  if(cutoff&&cutoff<this.latestSnapshotAt)return;
  this.latestSnapshotAt=Math.max(this.latestSnapshotAt,cutoff);
  const confirmed=this.studyBars.length?new Set(this.studyBars.map(bar=>bar.time)):new Set();
  const candidates=incoming.filter(bar=>!this.confirmedStreamBars.has(bar.time)&&
   (!confirmed.has(bar.time)||bar.time+seconds[this.interval]<=cutoff));
  const changedStudy=this.observeStudyBars(candidates,cutoff,{stale,revision});
  this.bars=mergeCandleHistory(previous,candidates,this.barRevisions,revision,{stale,limit:HISTORY_LIMIT});this.candleMeta=response;
  if(previous.length===this.bars.length&&previous.every((b,i)=>sameBar(b,this.bars[i]))){
   if(changedStudy||previousStale!==stale){this.renderIndicators();this.updateSummary();}
   if(stale&&!this.freshStream())this.status('stale');
   return;
  }
  const retained=new Set(this.bars.map(b=>b.time));for(const time of this.barRevisions.keys())if(!retained.has(time)){this.barRevisions.delete(time);this.barEvents.delete(time);this.confirmedStreamBars.delete(time);}
  this.updateSeries();this.updateSummary();if(response.cache==='stale'&&!this.freshStream())this.status('stale');
 }
 async poll(gen){
  if(this.disposed||gen!==this.generation)return;if(this.polling&&this.pollingGeneration===gen)return this.pollingPromise;
  const token=this.pollToken=Symbol();this.polling=true;this.pollingGeneration=gen;const {venue,symbol}=this.instrument,revision=this.liveRevision,requestedAt=Date.now();
  const current=()=>gen===this.generation&&!this.disposed;
  this.pollingPromise=Promise.allSettled([
   this.deskMode==='pro'?this.fetch(`book?venue=${venue}&symbol=${symbol}`).then(r=>{if(current()&&Date.now()-(this.lastBookAt??0)>5000)this.onBook(r);}).catch(()=>{if(current()&&Date.now()-(this.lastBookAt??0)>5000)this.onBook(null);}):Promise.resolve(),
   this.deskMode==='pro'&&Date.now()-(this.lastTradeAt??0)>6000?this.fetch(`trades?venue=${venue}&symbol=${symbol}`).then(r=>{if(current()&&Array.isArray(r.data?.trades))this.onTrade?.({kind:'snapshot',trades:r.data.trades,provider:r.provider,cache:r.cache,fetchedAt:r.fetchedAt});}).catch(()=>{}):Promise.resolve(),
   this.fetch(`ticker?venue=${venue}&symbol=${symbol}`).then(r=>{if(!current()||this.freshStream())return;const d=r.data,value=+(d.lastPrice??d.last),open=+(d.openPrice??d.open),time=Date.parse(d.observedAt??r.fetchedAt),previous=Date.parse(this.quote?.updatedAt);if(!Number.isFinite(value)||value<=0||!Number.isFinite(time)||Number.isFinite(previous)&&time<=previous)return;this.quote={venue,symbol,price:value,change:d.priceChangePercent!==null&&d.priceChangePercent!==''&&Number.isFinite(+d.priceChangePercent)?+d.priceChangePercent:open>0?(value/open-1)*100:null,high:+(d.highPrice??d.high)||null,low:+(d.lowPrice??d.low)||null,updatedAt:new Date(time).toISOString(),stale:r.cache==='stale',source:'REST'};this.onQuote(this.quote);this.applyLiveQuoteToFormingBar(this.quote);this.scheduleLiveSummary(this.quote.price);}),
   (!this.freshStream()||venue==='coinbase'||Date.now()-(this.lastKlineReceived??0)>15000)?this.fetch(`candles?venue=${venue}&symbol=${symbol}&interval=${this.interval}`).then(r=>{if(current())this.applyHistory(r,revision,requestedAt);}).catch(()=>{if(current()&&!this.freshStream())this.status('delayed');}):Promise.resolve()
  ]).finally(()=>{if(this.pollToken===token){this.polling=false;this.pollingPromise=null;}});
  return this.pollingPromise;
 }
 async reconcile(gen){
  const requestedAt=Date.now(),revision=this.liveRevision,instrument={...this.instrument},interval=this.interval;
  try{const r=await this.fetch(`candles?venue=${instrument.venue}&symbol=${instrument.symbol}&interval=${interval}`);if(this.disposed||gen!==this.generation)return;this.applyHistory(r,revision,requestedAt);}catch{if(!this.disposed&&gen===this.generation&&!this.freshStream())this.status('delayed');}
 }
 connect(gen,{reconcileOnOpen=true}={}){
  if(this.disposed||gen!==this.generation)return;const {venue,symbol}=this.instrument;
  const streams=`${symbol.toLowerCase()}@kline_${this.interval}/${symbol.toLowerCase()}@ticker${this.deskMode==='pro'?'/'+symbol.toLowerCase()+'@depth20/'+symbol.toLowerCase()+'@depth@100ms/'+symbol.toLowerCase()+'@aggTrade':''}`;
  const subscribed=new Set(streams.split('/'));
  const binanceHosts=['wss://data-stream.binance.vision/stream?streams=','wss://stream.binance.com:9443/stream?streams='];
  const endpoint=venue==='binance'?binanceHosts[(this.wsEndpointIdx??0)%binanceHosts.length]+streams:'wss://ws-feed.exchange.coinbase.com';
  if(this.socket)return;
  clearTimeout(this.reconnectTimer);
  let socket;
  try{socket=new WebSocket(endpoint);}catch{
   this.wsEndpointIdx=(this.wsEndpointIdx??0)+1;
   this.retrySocket(gen);
   return;
  }
  this.socket=socket;
  this.lastSocketFrame=Date.now();
  const current=()=>gen===this.generation&&!this.disposed&&socket===this.socket;
  const depth=venue==='binance'&&this.deskMode==='pro'?createDepthSync(symbol):null;
  let syncing=false,retryAt=0,usingDiff=false;
  const publish=book=>{
   if(!current()||!book||book.sequence<(this.bookSequence??0))return;
   if(book.invalid){
    if(usingDiff){this.onBook(null);this.lastBookAt=0;usingDiff=false;}
    return;
   }
   usingDiff=!!book.reconstructed;
   this.bookSequence=book.sequence;
   this.lastBookAt=Date.now();
   this.lastSocketFrame=this.lastBookAt;
   this.onBook({data:book,provider:'Binance WebSocket',cache:'live',fetchedAt:new Date().toISOString()});
  };
  const snapshot=async()=>{
   if(!depth?.waiting||syncing||Date.now()<retryAt)return;
   syncing=true;retryAt=Date.now()+15000;
   const controller=this.depthRequest=new AbortController();
   const timer=setTimeout(()=>controller.abort(),4500);
   try{
    const response=await fetch('https://data-api.binance.vision/api/v3/depth?limit=500&symbol='+encodeURIComponent(symbol),
     {signal:controller.signal,cache:'no-store',redirect:'error'});
    if(!response.ok)return;
    const data=await response.json();
    if(current()&&!controller.signal.aborted)publish(depth.seed(data));
   }catch{/* The independent depth20 stream remains available. */}
   finally{clearTimeout(timer);syncing=false;if(this.depthRequest===controller)this.depthRequest=null;}
  };
  socket.onopen=()=>{
   if(!current())return;
   if(venue==='coinbase'){
    try{socket.send(JSON.stringify({type:'subscribe',product_ids:[symbol],channels:this.deskMode==='pro'?['ticker','matches','heartbeat']:['ticker','heartbeat']}));}
    catch{this.retrySocket(gen,socket);return;}
   }
   if(reconcileOnOpen&&this.bars.length)this.reconcile(gen);
  };
  socket.onmessage=event=>{
   if(!current())return;
   let message;
   try{
    const frame=JSON.parse(event.data);
    if(venue==='binance'&&frame?.stream!==undefined&&!subscribed.has(frame.stream))return;
    message=frame?.data??frame;
    if(venue==='binance'&&frame?.stream!==undefined){
     if(message?.lastUpdateId!==undefined&&frame.stream!==symbol.toLowerCase()+'@depth20')return;
     if(message?.e==='depthUpdate'&&frame.stream!==symbol.toLowerCase()+'@depth@100ms')return;
    }
   }catch{return;}
   if(!message)return;
   if(depth&&message.e==='depthUpdate'&&message.s===symbol){
    publish(depth.push(message));
    if(depth.waiting)void snapshot();
    return;
   }
   if(message.lastUpdateId!==undefined){
    if(depth)publish(parsePartialBook(message));
    return;
   }
   if((venue==='binance'&&message.e==='aggTrade'&&message.s===symbol)||(venue==='coinbase'&&(message.type==='match'||message.type==='last_match')&&message.product_id===symbol)){
    const trade=normalizeTrade(message,venue);
    if(!trade||trade.time>Date.now()+2000||trade.time<Date.now()-12000)return;
    this.lastTradeAt=Date.now();
    this.lastSocketFrame=this.lastTradeAt;
    this.onTrade?.({kind:'live',trade,provider:venue==='binance'?'Binance WebSocket':'Coinbase WebSocket',fetchedAt:new Date().toISOString()});
    return;
   }
   if(message.e==='kline'){
    if(!this.acceptKline(message,symbol,gen))return;
   }else if(message.e==='24hrTicker'||message.type==='ticker'){
    const quote=parseLiveQuote(message,this.instrument,this.quote);
    if(!quote)return;
    this.quote=quote;this.onQuote(quote);
    this.applyLiveQuoteToFormingBar(quote);
    this.scheduleLiveSummary(quote.price);
   }else if(venue==='coinbase'&&message.type==='heartbeat'&&message.product_id===symbol){
    this.lastSocketFrame=Date.now();
    this.reconnectAttempt=0;
    return;
   }else return;
   this.lastStream=Date.now();
   this.lastSocketFrame=this.lastStream;
   this.reconnectAttempt=0;
   this.status('streaming');
  };
  socket.onerror=socket.onclose=()=>{if(current())this.retrySocket(gen,socket);};
 }
 retrySocket(generation,socket){
  if(this.disposed||generation!==this.generation||socket&&socket!==this.socket)return;
  this.closeSocket();
  this.wsEndpointIdx=(this.wsEndpointIdx??0)+1;
  this.lastStream=0;
  this.lastBookAt=0;
  this.lastTradeAt=0;
  this.onTrade?.(null);
  this.onBook?.(null);
  this.status('polling');
  if(socket&&this.bars.length)this.poll(generation);
  clearTimeout(this.reconnectTimer);
  const wait=Math.min(16000,550*2**Math.min(this.reconnectAttempt??0,4));
  this.reconnectAttempt=(this.reconnectAttempt??0)+1;
  this.reconnectTimer=setTimeout(()=>this.connect(generation),wait);
 }
 checkConnection(generation,now=Date.now()){
  if(this.disposed||generation!==this.generation)return;
  if(this.socket&&now-this.lastSocketFrame>25000)this.retrySocket(generation,this.socket);
  if(this.lastStream&&now-this.lastStream>20000&&this.streamState==='streaming')this.status('delayed');
  if(this.lastBookAt&&now-this.lastBookAt>12000){this.lastBookAt=0;this.poll(generation);}
  if(!this.historyAnchor&&this.studyBars.length&&!(typeof document!=='undefined'&&document.hidden)){
   const step=seconds[this.interval],lastClosedEnd=this.confirmedThrough||0;
   if(step&&lastClosedEnd&&Math.floor(now/1000)>=lastClosedEnd+step&&now-(this.lastKlineReceived??0)>5000){
    this.reconcile(generation);
   }
   if(now-(this.lastLiveSummaryAt??0)>=15000){
    this.scheduleLiveSummary(this.currentQuote(now)?.price??this.bars.at(-1)?.close,{immediate:true});
   }
  }
  this.onStatus(this.streamState);
 }
 closeSocket(){
  this.depthRequest?.abort();this.depthRequest=null;
  const socket=this.socket;
  if(!socket)return;
  this.socket=null;
  socket.onclose=socket.onmessage=socket.onerror=socket.onopen=null;
  try{socket.close();}catch{}
 }
 acceptKline(message,symbol,generation){
  const k=message.k,bar=parseStreamBar(message),step=seconds[this.interval],now=Date.now(),eventTime=Number(message.E);
  if(!bar||k.s!==symbol||k.i!==this.interval||typeof k.x!=='boolean'||bar.time%step!==0)return false;
  if(!Number.isSafeInteger(eventTime)||now-eventTime>30000||eventTime-now>5000||eventTime<=(this.barEvents.get(bar.time)??0))return false;
  if(bar.time*1000>eventTime||k.x&&eventTime<(bar.time+step)*1000-1000||this.confirmedStreamBars.has(bar.time))return false;

  const last=this.bars.at(-1),historical=Boolean(last&&bar.time<last.time);
  if(historical&&!k.x)return false;
  const index=historical?this.bars.findIndex(item=>item.time===bar.time):this.bars.length-(last?.time===bar.time?1:0);
  if(index<0){this.reconcile(generation);return false;}
  this.barEvents.set(bar.time,eventTime);
  this.barRevisions.set(bar.time,++this.liveRevision);
  this.lastKlineReceived=now;
  if(last&&bar.time>last.time+step)this.reconcile(generation);
  this.bars[index]=bar;
  if(this.bars.length>HISTORY_LIMIT){
   const removed=this.bars.shift();
   this.barRevisions.delete(removed.time);
   this.barEvents.delete(removed.time);
   this.confirmedStreamBars.delete(removed.time);
  }
  if(k.x){
   this.confirmedStreamBars.add(bar.time);
   this.observeStudyBars([bar],bar.time+step);
  }
  this.updateSeries({live:!historical,closed:k.x});
  if(k.x){this.lastLiveSummaryAt=now;this.lastLiveSummaryPrice=bar.close;this.updateSummary();}
  else this.scheduleLiveSummary(bar.close);
  return true;
 }
 markViewportGesture(now=Date.now()){this.viewPreset='custom';this.lastRangeGesture=now;}
 maybeFetchViewportHistory(range,now=Date.now()){
  if(!range||range.from>=HISTORY_EDGE||!Number.isFinite(this.lastRangeGesture)
   ||now-this.lastRangeGesture>HISTORY_GESTURE_MS||this.viewPreset!=='custom')return;
  const retry=this.historyStatus==='error';
  if(retry&&(now<(this.historyRetryAt??0)||this.lastRangeGesture<=(this.historyFailureAt??0)))return;
  this.loadOlder({automatic:true,retry});
 }
 scheduleRangeRender(){
  if(this.rangeFrame)return;const chart=this.chart;
  this.rangeFrame=requestAnimationFrame(()=>{this.rangeFrame=0;
   if(this.disposed||chart!==this.chart)return;this.draw();this.notifyWindow();
   this.maybeFetchViewportHistory(chart?.timeScale().getVisibleLogicalRange());
  });
 }
 loadOlder({automatic=false,retry=false}={}){
  if(this.disposed||!this.bars.length||['end','limit'].includes(this.historyStatus)||automatic&&!retry&&this.historyStatus==='error')return;
  if(this.historyPage?.generation===this.generation)return this.historyPage.promise;
  if(this.bars.length>=HISTORY_LIMIT){this.historyStatus='limit';this.notifyWindow();return;}
  const task={generation:this.generation};
  task.promise=this.fetchOlderPage(automatic).finally(()=>{if(this.historyPage===task)this.historyPage=null;});
  this.historyPage=task;
  return task.promise;
 }
 async fetchOlderPage(automatic){
  const before=this.bars[0].time,gen=this.generation,{venue,symbol}=this.instrument,interval=this.interval;
  const isCurrent=()=>!this.disposed&&this.generation===gen;
  this.historyStatus='loading';this.historyNotice='';this.notifyWindow();
  try{
   const result=await this.fetch(`candles?venue=${venue}&symbol=${symbol}&interval=${interval}&before=${before}`);
   if(!isCurrent())return;
   if(!Array.isArray(result.data?.bars)||result.data.before!==undefined&&result.data.before!==before)throw Error('Invalid history page');
   const room=HISTORY_LIMIT-this.bars.length;if(room<=0){this.historyStatus='limit';return;}
   const old=normalizeCandles(result.data.bars).filter(b=>b.time<Math.min(before,this.bars[0].time)).slice(-room);
   if(!old.length){
    if(result.cache==='stale')throw Error('No fresh history page');
    this.historyStatus='end';return;
   }
   const scale=this.chart?.timeScale(),range=scale?.getVisibleLogicalRange();
   this.bars=[...old,...this.bars];this.observeStudyBars(old,before,{stale:result.cache==='stale'});this.historyStatus=this.bars.length>=HISTORY_LIMIT?'limit':'ready';
   if(result.cache==='stale')this.historyNotice='Older candles served from cache';
   this.updateSeries({preserveIndexShift:old.length});
   this.updateSummary();
   if(!automatic&&range&&scale){
    this.viewPreset='custom';const span=range.to-range.from;
    // Move one screen left from the old boundary; retain a sliver of overlap for orientation.
    const to=Math.min(this.bars.length+3,old.length+Math.min(12,span*.12));scale.setVisibleLogicalRange({from:Math.max(-1,to-span),to});
   }
  }catch(error){if(isCurrent()){
   this.historyStatus='error';this.historyFailureAt=Date.now();this.historyRetryAt=this.historyFailureAt+HISTORY_RETRY_MS;
   this.historyNotice='Past data is temporarily unavailable. Pan or zoom again to retry.';
  }}
  finally{if(isCurrent())this.notifyWindow();}
 }
 updateSeries({live=false,closed=false,preserveIndexShift=0}={}){
  if(!this.series||!this.bars.length)return;const display=this.style==='heikin'?heikinAshi(this.bars):this.bars,last=display.at(-1),point=this.style==='line'?{time:last.time,value:last.close}:last;
  if(live&&this.seriesFirstTime===this.bars[0].time&&last.time>=this.seriesLastTime)this.series.update(point);
  else {const scale=this.chart?.timeScale(),visible=scale?.getVisibleRange?.(),logical=scale?.getVisibleLogicalRange?.();const wasFollowing=logical&&this.seriesLastTime!==last.time&&logical.to>=this.bars.length-2;
   this.series.setData(this.style==='line'?display.map(b=>({time:b.time,value:b.close})):display);
   if(logical&&preserveIndexShift)scale.setVisibleLogicalRange({from:logical.from+preserveIndexShift,to:logical.to+preserveIndexShift});
   else if(wasFollowing&&this.viewPreset==='recent')scale.setVisibleLogicalRange(rangeForPreset(this.bars.length,'recent'));
   else if(visible&&scale.setVisibleRange)scale.setVisibleRange(visible);else if(logical)scale.setVisibleLogicalRange(logical);}
  this.seriesFirstTime=this.bars[0].time;this.seriesLastTime=this.bars.at(-1).time;
  if(live&&!closed)this.renderIndicators(true,{refreshAnalysis:false});
  else {this.renderIndicators(live);this.notifyWindow();}
 }
 notifyWindow(){if(!this.chart)return;this.onWindow?.({...windowInfo(this.bars,this.chart.timeScale().getVisibleLogicalRange()),preset:this.viewPreset,selection:classifyRange(this.chart.timeScale().getVisibleLogicalRange(),this.bars.length),historyStatus:this.historyStatus,historyNotice:this.historyNotice,historyAnchor:this.historyAnchor});}
 resizeView(){if(this.disposed||!this.chart)return;if(['all','recent'].includes(this.viewPreset))this.setViewPreset(this.viewPreset);this.draw();}
 jumpToDate(date){const before=historyCursor(date,seconds[this.interval]);if(!before)return false;this.load(this.instrument,this.interval,{before});return true;}
 resetView(){
  this.clearSignalFocus();
  if(this.historyAnchor){this.viewPreset='recent';return this.load();}
  this.series?.priceScale?.()?.applyOptions({autoScale:true});
  this.setViewPreset('recent');
 }
 showLatest(){return this.resetView();}
 setViewPreset(preset){if(!this.chart||!['all','recent'].includes(preset))return;this.viewPreset=preset;this.lastRangeGesture=null;if(preset==='all')this.chart.timeScale().fitContent();else this.chart.timeScale().setVisibleLogicalRange(rangeForPreset(this.bars.length,preset));this.notifyWindow();}
 zoom(factor){if(!this.chart)return;const range=zoomRange(this.chart.timeScale().getVisibleLogicalRange(),factor,this.bars.length);if(range){this.viewPreset='custom';this.chart.timeScale().setVisibleLogicalRange(range);this.notifyWindow();if(factor>1&&range.from<HISTORY_EDGE)this.loadOlder({automatic:true});}}
 syncScrollOptions(){this.chart?.applyOptions({handleScroll:chartScrollOptions(this.drawMode,this.phoneView?.matches)});}
 setMagnet(value){this.magnet=Boolean(value);}
 setTool(mode,label=''){
  this.drawMode=mode;
  this.drawLabel=(label||'').trim();
  this.pendingPoint=null;this.previewPoint=null;this.drawPointerDown=null;
  this.syncScrollOptions();
  this.host.classList.toggle('drawing',mode!=='cursor');
  this.onToolChange?.(mode);
  this.draw();
 }
 pointerToChartCoords(event){
  const surface=this.host?.querySelector('.chart-canvas')??this.host;
  if(!surface||!this.chart)return null;
  const rect=surface.getBoundingClientRect();
  const x=event.clientX-rect.left,y=event.clientY-rect.top;
  const plotWidth=this.chart.timeScale().width();
  const paneHeight=this.chart.panes()[0]?.getHeight()??rect.height;
  return {x,y,plotWidth,paneHeight,height:rect.height};
 }
 resolveTimeCoord(timestamp){
  if(!this.chart||!Number.isFinite(timestamp))return null;
  const scale=this.chart.timeScale();
  const direct=scale.timeToCoordinate(timestamp);
  if(Number.isFinite(direct))return direct;
  if(!this.bars.length)return null;
  const step=seconds[this.interval]||3600;
  const first=this.bars[0],last=this.bars.at(-1);
  let logical;
  if(timestamp<=first.time){
   logical=(timestamp-first.time)/step;
  }else if(timestamp>=last.time){
   logical=(this.bars.length-1)+(timestamp-last.time)/step;
  }else{
   let lo=0,hi=this.bars.length-1;
   while(lo<hi){const mid=(lo+hi)>>1;if(this.bars[mid].time<timestamp)lo=mid+1;else hi=mid;}
   const prev=this.bars[Math.max(0,lo-1)],curr=this.bars[lo];
   const span=Math.max(1,curr.time-prev.time);
   logical=Math.max(0,lo-1)+(timestamp-prev.time)/span;
  }
  const coord=scale.logicalToCoordinate(logical);
  return Number.isFinite(coord)?coord:null;
 }
 resolveChartPoint(param){
  if(!this.chart||!this.series||!param?.point||!this.bars.length)return null;
  let value=this.series.coordinateToPrice(param.point.y);
  if(!Number.isFinite(value)||value<=0)return null;
  const step=seconds[this.interval]||3600;
  let time=Number.isFinite(+param.time)?+param.time:null;
  if(time===null){
   const logical=this.chart.timeScale().coordinateToLogical(param.point.x);
   if(!Number.isFinite(logical))return null;
   const idx=Math.round(logical);
   if(idx>=0&&idx<this.bars.length)time=this.bars[idx].time;
   else if(idx<0)time=this.bars[0].time+idx*step;
   else time=this.bars.at(-1).time+(idx-(this.bars.length-1))*step;
  }
  if(!Number.isFinite(time)||time<=0)return null;
  if(this.magnet){
   const bar=this.bars.find(b=>b.time===time);
   if(bar){
    const candidates=[bar.open,bar.high,bar.low,bar.close];
    let best=candidates[0],bestDist=Infinity;
    for(const c of candidates){
     const cy=this.series.priceToCoordinate(c);
     const d=Number.isFinite(cy)?Math.abs(cy-param.point.y):Infinity;
     if(d<bestDist){bestDist=d;best=c;}
    }
    if(bestDist<=28&&best>0)value=best;
   }
  }
  return {time,price:value};
 }
 findDrawingNear(px,py){
  const manual=this.workspace.drawings[this.key]??[];
  if(!manual.length||!this.chart||!this.series)return null;
  const plotWidth=this.chart.timeScale().width(),paneHeight=this.chart.panes()[0]?.getHeight()??this.host.clientHeight;
  const distToSeg=(x,y,x1,y1,x2,y2)=>{
   const dx=x2-x1,dy=y2-y1,lenSq=dx*dx+dy*dy;
   if(lenSq<1e-6)return Math.hypot(x-x1,y-y1);
   const t=Math.max(0,Math.min(1,((x-x1)*dx+(y-y1)*dy)/lenSq));
   return Math.hypot(x-(x1+t*dx),y-(y1+t*dy));
  };
  let best=null,bestDist=16;
  for(let i=manual.length-1;i>=0;i--){
   const d=manual[i];
   const pts=d.points.map(pt=>({x:this.resolveTimeCoord(pt.time),y:this.series.priceToCoordinate(pt.price)}));
   const [a,b]=pts;
   let dist=Infinity;
   if(d.type==='horizontal'&&Number.isFinite(a?.y))dist=Math.abs(py-a.y);
   else if(d.type==='vertical'&&Number.isFinite(a?.x))dist=Math.abs(px-a.x);
   else if(d.type==='label'&&Number.isFinite(a?.x)&&Number.isFinite(a?.y))dist=Math.hypot(px-a.x,py-a.y);
   else if(b&&[a?.x,a?.y,b.x,b.y].every(Number.isFinite)){
    if(d.type==='trend')dist=distToSeg(px,py,a.x,a.y,b.x,b.y);
    else if(d.type==='ray'){
     const dx=b.x-a.x,dy=b.y-a.y;
     let ex=b.x,ey=b.y;
     if(Math.abs(dx)>1e-3){const t=(dx>0?plotWidth-a.x:-a.x)/dx;if(t>1){ex=a.x+dx*t;ey=a.y+dy*t;}}
     dist=distToSeg(px,py,a.x,a.y,ex,ey);
    }else if(d.type==='rect'||d.type==='measure'){
     const lx=Math.min(a.x,b.x),rx=Math.max(a.x,b.x),ty=Math.min(a.y,b.y),by=Math.max(a.y,b.y);
     dist=px>=lx-6&&px<=rx+6&&py>=ty-6&&py<=by+6?0:Math.min(distToSeg(px,py,lx,ty,rx,ty),distToSeg(px,py,lx,by,rx,by),distToSeg(px,py,lx,ty,lx,by),distToSeg(px,py,rx,ty,rx,by));
    }else if(d.type==='fib'){
     const lx=Math.min(a.x,b.x),rx=Math.max(lx+60,Math.max(a.x,b.x));
     for(const r of [0,.236,.382,.5,.618,.786,1]){
      const fy=a.y+(b.y-a.y)*r;
      dist=Math.min(dist,distToSeg(px,py,lx,fy,rx,fy));
     }
    }
   }
   if(dist<=bestDist){bestDist=dist;best=d;}
  }
  return best;
 }
 undoDrawing(){
  const list=this.workspace.drawings[this.key]??[];
  if(!list.length){toast('No manual drawings to undo on this chart.');return false;}
  list.pop();
  this.save();this.draw();this.onDrawings();
  toast('Removed last drawing.');
  return true;
 }
 clearDrawings(){
  const had=(this.workspace.drawings[this.key]?.length??0)>0||Boolean(this.pendingPoint);
  this.workspace.drawings[this.key]=[];
  this.pendingPoint=null;this.previewPoint=null;
  this.save();this.draw();this.onDrawings();
  return had;
 }
 clearAllVisuals(){
  this.studyIds=[];
  if(Array.isArray(this.workspace.customStudies)){
   for(const cs of this.workspace.customStudies)cs.enabled=false;
  }
  this.autoGuide='none';
  this.manualDrawing=false;
  this.signalKinds=[];
  this.markers=false;
  this.visibleSignals=[];
  this.signalMarks=[];
  this.markerDescriptions=new Map();
  this.clearSignalFocus();
  this.markerApi?.setMarkers([]);
  if(this.anchoredVwapSeries&&this.chart){
   try{this.chart.removeSeries(this.anchoredVwapSeries);}catch{}
   this.anchoredVwapSeries=null;
  }
  this.workspace.drawings[this.key]=[];
  this.pendingPoint=null;this.previewPoint=null;
  this.setTool('cursor');
  this.save();
  if(this.bars.length)this.renderIndicators();
  this.draw();
  this.onDrawings();
 }
 addDrawing(points){
  const a=this.workspace.drawings[this.key]??=[];
  if(a.length>=40){toast('Maximum 40 drawings per chart. Clear or delete old ones first.');return;}
  const defaultLabels={horizontal:'Level',vertical:'Event',trend:'Trend',ray:'Ray',fib:'Fib',rect:'Zone',measure:'Measure',label:'Note'};
  const label=(this.drawLabel||'').trim()||defaultLabels[this.drawMode]||'';
  a.push({id:crypto.randomUUID(),type:this.drawMode,points,label});
  this.save();this.draw();this.onDrawings();
  toast(`${defaultLabels[this.drawMode]??'Drawing'} saved. Use Eraser, Undo or Saved drawings to edit.`);
 }
 draw(){
  if(!this.chart||!this.svg)return;
  const guidePrefix={'auto-all':'auto-all-',range:'range-',trend:'swing-trend',fibonacci:'fibonacci-',zones:'zones-',structure:'structure-',fvg:'fvg-','order-blocks':'order-blocks-','atr-bands':'atr-bands-',profile:'profile-','prev-day':'prev-day-','prev-week':'prev-week-','daily-pivots':'daily-pivots-'}[this.autoGuide];
  const automatic=!this.manualDrawing&&guidePrefix
   ? (this.autoSetup?.guides??[]).filter(({id})=>id.startsWith(guidePrefix))
   : [];
  const manual=this.deskMode==='pro'?this.workspace.drawings[this.key]??[]:[];
  const preview=this.deskMode==='pro'&&this.pendingPoint&&this.previewPoint&&TWO_POINT_DRAWINGS.has(this.drawMode)
   ? [{id:'__preview__',type:this.drawMode,points:[this.pendingPoint,this.previewPoint],label:this.drawLabel||'',_preview:true}]
   : [];
  if(!automatic.length&&!manual.length&&!preview.length){
   if(this.svg.childElementCount)this.svg.replaceChildren();
   return;
  }
  const colors=palette(),scale=this.chart.timeScale();
  const {clientWidth:width,clientHeight:height}=this.host;
  const plotWidth=scale.width(),paneHeight=this.chart.panes()[0]?.getHeight()??height;
  const anchors=drawing=>drawing.points.map(({time,price})=>({x:this.resolveTimeCoord(time),y:this.series.priceToCoordinate(price)}));
  const timeAfter=timestamp=>{
   let left=0,right=this.bars.length;
   while(left<right){const mid=(left+right)>>1;if(this.bars[mid].time<timestamp)left=mid+1;else right=mid;}
   const nearest=this.bars[left]?.time;
   return Number.isFinite(nearest)?scale.timeToCoordinate(nearest):null;
  };
  const compactPlot=plotWidth<460;
  const placedLabels=[];
  const placeY=(rawY,xAnchor,minGap=compactPlot?16:18)=>{
   let y=Math.max(14,Math.min(paneHeight-8,rawY));
   const xSpan=compactPlot?190:120;
   for(let tries=0;tries<10;tries++){
    const clash=placedLabels.find(p=>Math.abs(p.y-y)<minGap&&Math.abs(p.x-xAnchor)<xSpan);
    if(!clash)break;
    y=clash.y+minGap;
    if(y>paneHeight-8)y=Math.max(14,clash.y-minGap);
   }
   placedLabels.push({x:xAnchor,y});
   return y;
  };
  const pill=(text,x,y,color,align='end')=>{
   const clean=esc(text.slice(0,compactPlot?20:36));
   const charW=compactPlot?5.6:6.3;
   const fontSize=compactPlot?9:10;
   const pillH=compactPlot?14:15.5;
   const estWidth=Math.max(28,clean.length*charW+11);
   let rx=align==='end'?x-estWidth:align==='middle'?x-estWidth/2:x;
   rx=Math.max(4,Math.min(rx,Math.max(4,plotWidth-estWidth-6)));
   const tx=rx+5.5;
   return `<g class="auto-pill"><rect x="${rx.toFixed(1)}" y="${(y-pillH+3.5).toFixed(1)}" width="${estWidth.toFixed(1)}" height="${pillH.toFixed(1)}" rx="3.5" fill="${colors.panel}" fill-opacity="0.92" stroke="${color}" stroke-opacity="0.52" stroke-width="0.9"/><text x="${tx.toFixed(1)}" y="${y.toFixed(1)}" fill="${color}" font-size="${fontSize}" font-weight="600" text-anchor="start">${clean}</text></g>`;
  };
  const shortTitle=drawing=>{
   if(drawing.shortLabel)return drawing.shortLabel;
   if(drawing.id==='range-high')return 'Range High';
   if(drawing.id==='range-low')return 'Range Low';
   if(drawing.id.startsWith('fibonacci-')){
    if(drawing.id==='fibonacci-leg')return 'Fib Leg';
    const pctVal=Math.round(Number(drawing.id.slice('fibonacci-'.length))*1000)/10;
    return Number.isFinite(pctVal)?`${pctVal}%`:'Fib';
   }
   return (drawing.label||drawing.type).slice(0,22);
  };
  const autoLine=drawing=>{
   const [first,second]=anchors(drawing);
   const color=colors[drawing.color]??colors.gold;
   if(drawing.type==='pivot'){
    if(!Number.isFinite(first?.x)||!Number.isFinite(first?.y)||first.x<6||first.x>plotWidth-6||first.y<6||first.y>paneHeight-6)return '';
    const above=drawing.side==='high';
    const py=placeY(above?first.y-10:first.y+18,first.x,16);
    return `<circle data-auto-guide="${drawing.id}" cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3.2" fill="${color}" stroke="${colors.panel}" stroke-width="1"/>`+pill(shortTitle(drawing),first.x,py,color,'middle');
   }
   if(drawing.type==='zone'){
    if(!Number.isFinite(first?.y)||!Number.isFinite(second?.y))return '';
    const x1=first.x??timeAfter(drawing.points[0].time);
    if(!Number.isFinite(x1)||x1>=plotWidth)return '';
    const clampedX1=Math.max(0,x1),rectW=Math.max(1,plotWidth-clampedX1);
    const topY=Math.min(first.y,second.y),botY=Math.max(first.y,second.y);
    if(botY<0||topY>paneHeight)return '';
    const clippedTop=Math.max(0,topY),clippedBot=Math.min(paneHeight,botY);
    const rectH=Math.max(3,clippedBot-clippedTop);
    const onRightSide=clampedX1>plotWidth*0.62;
    const lx=onRightSide?Math.max(8,clampedX1-6):Math.max(8,Math.min(clampedX1+6,plotWidth-130));
    const midY=placeY((clippedTop+clippedBot)/2+4,lx,compactPlot?16:18);
    return `<rect data-auto-guide="${drawing.id}" x="${clampedX1.toFixed(1)}" y="${clippedTop.toFixed(1)}" width="${rectW.toFixed(1)}" height="${rectH.toFixed(1)}" fill="${color}" fill-opacity="0.13" stroke="${color}" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="4 3"/>`+pill(shortTitle(drawing),lx,midY,color,onRightSide?'end':'start');
   }
   const trend=drawing.type==='trend';
   if(!Number.isFinite(first?.y)||trend&&(!second||![first.x,second.x,second.y].every(Number.isFinite)))return '';
   const x1=first.x??timeAfter(drawing.points[0].time);
   const boundedEnd=drawing.bounded&&Number.isFinite(second?.x)?Math.min(plotWidth,second.x):plotWidth;
   const x2=trend?second.x:boundedEnd,y2=trend?second.y:first.y;
   const bothAbove=first.y<0&&y2<0,bothBelow=first.y>paneHeight&&y2>paneHeight;
   if(!Number.isFinite(x1)||Math.min(x1,x2)>=plotWidth||Math.max(x1,x2)<0||bothAbove||bothBelow)return '';
   const clampedX1=Math.max(0,x1);
   const dash=trend?'stroke-width="1.6"':'stroke-dasharray="5 4" stroke-width="1.15"';
   const line=`<line data-auto-guide="${drawing.id}" x1="${clampedX1}" y1="${first.y}" x2="${x2}" y2="${y2}" stroke="${color}" ${dash}/>`;
   const tag=shortTitle(drawing);
   const isFib=drawing.id.startsWith('fibonacci-')&&drawing.id!=='fibonacci-leg';
   let text='';
   if(trend){
    const midX=Math.max(42,Math.min(plotWidth-120,(clampedX1+x2)/2));
    const midY=placeY((first.y+y2)/2-6,midX,compactPlot?16:18);
    text=drawing.id==='fibonacci-leg'?'':pill(tag,midX,midY,color,'middle');
   }else if(isFib){
    const fx=Math.max(44,plotWidth-4);
    const fy=placeY(first.y+3,fx,compactPlot?12.5:14.5);
    const clean=esc(tag);
    const fs=compactPlot?8.5:9.5;
    const h=compactPlot?11.5:13;
    const w=Math.max(24,clean.length*(compactPlot?5.2:5.8)+8);
    const rx=Math.max(4,fx-w);
    text=`<g class="auto-pill"><rect x="${rx.toFixed(1)}" y="${(fy-h+3).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${colors.panel}" fill-opacity="0.92" stroke="${color}" stroke-opacity="0.48" stroke-width="0.8"/><text x="${(rx+4).toFixed(1)}" y="${fy.toFixed(1)}" fill="${color}" font-size="${fs}" font-weight="600" text-anchor="start">${clean}</text></g>`;
   }else if(drawing.bounded){
    const bx=Math.max(40,Math.min(plotWidth-95,x2));
    const by=placeY(first.y-5,bx,compactPlot?16:18);
    text=pill(tag,bx,by,color,'end');
   }else{
    const onRightSide=clampedX1>plotWidth*0.62;
    const lx=onRightSide?Math.max(8,clampedX1-6):Math.max(8,Math.min(clampedX1+6,plotWidth-130));
    const ly=placeY(first.y-4,lx,compactPlot?16:18);
    text=pill(tag,lx,ly,color,onRightSide?'end':'start');
   }
   return line+text+(trend?`<circle cx="${x1}" cy="${first.y}" r="3.2" fill="${color}"/><circle cx="${x2}" cy="${y2}" r="3.2" fill="${color}"/>`:'');
  };
  const step=seconds[this.interval]||3600;
  const manualLine=drawing=>{
   const [first,second]=anchors(drawing);
   const rawLabel=(drawing.label||'').trim();
   const wrap=inner=>drawing._preview?`<g class="drawing-preview" opacity="0.78">${inner}</g>`:`<g data-drawing-id="${esc(drawing.id)}">${inner}</g>`;
   if(drawing.type==='horizontal'){
    if(!Number.isFinite(first?.y)||first.y<0||first.y>paneHeight)return '';
    const py=placeY(first.y-5,16,compactPlot?15:17);
    const tag=`${rawLabel||'Level'} · ${displayPrice(drawing.points[0].price,this.instrument.quote)}`;
    return wrap(`<line x1="0" y1="${first.y.toFixed(1)}" x2="${plotWidth}" y2="${first.y.toFixed(1)}" stroke="${colors.gold}" stroke-width="1.4" stroke-dasharray="5 4"/>`+pill(tag,10,py,colors.gold,'start'));
   }
   if(drawing.type==='vertical'){
    if(!Number.isFinite(first?.x)||first.x<0||first.x>plotWidth)return '';
    const dt=new Date(drawing.points[0].time*1000).toISOString().slice(5,16).replace('T',' ')+' UTC';
    const tag=rawLabel&&rawLabel!=='Event'?`${rawLabel} · ${dt}`:dt;
    return wrap(`<line x1="${first.x.toFixed(1)}" y1="0" x2="${first.x.toFixed(1)}" y2="${paneHeight}" stroke="${colors.cyan}" stroke-width="1.3" stroke-dasharray="5 4"/>`+pill(tag,first.x,placeY(18,first.x,16),colors.cyan,'middle'));
   }
   if(drawing.type==='label'){
    if(!Number.isFinite(first?.x)||!Number.isFinite(first?.y)||first.x<-20||first.x>plotWidth+20||first.y<0||first.y>paneHeight)return '';
    const py=placeY(first.y-10,first.x+8,compactPlot?16:18);
    const tag=`${rawLabel||'Note'} · ${displayPrice(drawing.points[0].price,this.instrument.quote)}`;
    return wrap(`<circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="4" fill="${colors.accent}" stroke="${colors.panel}" stroke-width="1.2"/>`+pill(tag,first.x+8,py,colors.accent,'start'));
   }
   if(!second||![first?.x,first?.y,second.x,second.y].every(Number.isFinite))return '';
   const [from,to]=drawing.points;
   const chgPct=from.price>0?((to.price/from.price-1)*100):0;
   const chgSign=chgPct>=0?'+':'';
   if(drawing.type==='trend'){
    const midX=Math.max(44,Math.min(plotWidth-44,(first.x+second.x)/2));
    const midY=placeY((first.y+second.y)/2-7,midX,compactPlot?15:17);
    const tag=`${rawLabel&&rawLabel!=='Trend'?rawLabel+' · ':''}${chgSign}${chgPct.toFixed(2)}%`;
    return wrap(`<line x1="${first.x.toFixed(1)}" y1="${first.y.toFixed(1)}" x2="${second.x.toFixed(1)}" y2="${second.y.toFixed(1)}" stroke="${colors.accent}" stroke-width="2" ${drawing._preview?'stroke-dasharray="6 4"':''}/><circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3.5" fill="${colors.accent}"/><circle cx="${second.x.toFixed(1)}" cy="${second.y.toFixed(1)}" r="3.5" fill="${colors.accent}"/>`+pill(tag,midX,midY,colors.accent,'middle'));
   }
   if(drawing.type==='ray'){
    const dx=second.x-first.x,dy=second.y-first.y;
    let ex=second.x,ey=second.y;
    if(Math.abs(dx)>0.5){
     const edgeX=dx>0?plotWidth:0;
     const t=(edgeX-first.x)/dx;
     if(t>1){ex=edgeX;ey=first.y+dy*t;}
    }else if(Math.abs(dy)>0.5){
     ey=dy>0?paneHeight:0;
    }
    const midX=Math.max(44,Math.min(plotWidth-44,(first.x+second.x)/2));
    const midY=placeY((first.y+second.y)/2-7,midX,compactPlot?15:17);
    const tag=`${rawLabel&&rawLabel!=='Ray'?rawLabel+' · ':''}Ray ${chgSign}${chgPct.toFixed(2)}%`;
    return wrap(`<line x1="${first.x.toFixed(1)}" y1="${first.y.toFixed(1)}" x2="${second.x.toFixed(1)}" y2="${second.y.toFixed(1)}" stroke="${colors.cyan}" stroke-width="2"/><line x1="${second.x.toFixed(1)}" y1="${second.y.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${colors.cyan}" stroke-width="1.5" stroke-dasharray="6 4" opacity="0.85"/><circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3.5" fill="${colors.cyan}"/><circle cx="${second.x.toFixed(1)}" cy="${second.y.toFixed(1)}" r="3.5" fill="${colors.cyan}"/>`+pill(tag,midX,midY,colors.cyan,'middle'));
   }
   if(drawing.type==='rect'){
    const lx=Math.min(first.x,second.x),rx=Math.max(first.x,second.x),ty=Math.min(first.y,second.y),by=Math.max(first.y,second.y);
    const w=Math.max(4,rx-lx),h=Math.max(4,by-ty);
    const hi=Math.max(from.price,to.price),lo=Math.min(from.price,to.price);
    const spanPct=lo>0?((hi/lo-1)*100):0;
    const tag=`${rawLabel||'Zone'} · ${spanPct.toFixed(2)}%`;
    const ly=placeY(ty-5,lx+6,compactPlot?15:17);
    return wrap(`<rect x="${lx.toFixed(1)}" y="${ty.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${colors.gold}" fill-opacity="0.14" stroke="${colors.gold}" stroke-width="1.4" ${drawing._preview?'stroke-dasharray="5 4"':''}/><circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3" fill="${colors.gold}"/><circle cx="${second.x.toFixed(1)}" cy="${second.y.toFixed(1)}" r="3" fill="${colors.gold}"/>`+pill(tag,Math.max(6,lx+4),ly,colors.gold,'start'));
   }
   if(drawing.type==='measure'){
    const lx=Math.min(first.x,second.x),rx=Math.max(first.x,second.x),ty=Math.min(first.y,second.y),by=Math.max(first.y,second.y);
    const w=Math.max(4,rx-lx),h=Math.max(4,by-ty);
    const up=to.price>=from.price;
    const col=up?colors.up:colors.down;
    const barCount=Math.max(1,Math.round(Math.abs(to.time-from.time)/step));
    const diffStr=displayPrice(Math.abs(to.price-from.price),this.instrument.quote);
    const tag=`${up?'+':'-'}${diffStr} (${chgSign}${chgPct.toFixed(2)}%) · ${barCount} ${barCount===1?'bar':'bars'}`;
    const cx=Math.max(60,Math.min(plotWidth-60,(lx+rx)/2));
    const cy=placeY((ty+by)/2+4,cx,compactPlot?16:18);
    return wrap(`<rect x="${lx.toFixed(1)}" y="${ty.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="${col}" fill-opacity="0.14" stroke="${col}" stroke-width="1.3" stroke-dasharray="4 3"/><line x1="${first.x.toFixed(1)}" y1="${first.y.toFixed(1)}" x2="${second.x.toFixed(1)}" y2="${second.y.toFixed(1)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="3 3"/><circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3.2" fill="${col}"/><circle cx="${second.x.toFixed(1)}" cy="${second.y.toFixed(1)}" r="3.2" fill="${col}"/>`+pill(tag,cx,cy,col,'middle'));
   }
   // Fibonacci retracement with golden pocket shading + collision-free pills!
   const left=Math.max(0,Math.min(first.x,second.x)),rawRight=Math.max(first.x,second.x);
   const right=Math.min(plotWidth,Math.max(rawRight,left+Math.min(110,plotWidth*0.24)));
   const fibHeight=Math.abs(second.y-first.y);
   const ratios=fibHeight<62?[0,.5,.618,1]:[0,.236,.382,.5,.618,.786,1];
   const gp1=first.y+(second.y-first.y)*0.5,gp2=first.y+(second.y-first.y)*0.618;
   const gpTop=Math.min(gp1,gp2),gpH=Math.abs(gp2-gp1);
   const pocket=gpH>=2?`<rect x="${left.toFixed(1)}" y="${gpTop.toFixed(1)}" width="${Math.max(1,right-left).toFixed(1)}" height="${gpH.toFixed(1)}" fill="${colors.violet}" fill-opacity="0.14"/>`:'';
   const leg=`<line x1="${first.x.toFixed(1)}" y1="${first.y.toFixed(1)}" x2="${second.x.toFixed(1)}" y2="${second.y.toFixed(1)}" stroke="${colors.violet}" stroke-opacity="0.55" stroke-width="1.1" stroke-dasharray="3 3"/>`;
   const align=right>plotWidth-118?'end':'start';
   const anchorX=align==='end'?right-4:right+6;
   const lines=ratios.map(ratio=>{
    const y=first.y+(second.y-first.y)*ratio,value=from.price+(to.price-from.price)*ratio;
    if(y<-4||y>paneHeight+4)return '';
    const isGolden=ratio===0.5||ratio===0.618;
    const lbl=`${Math.round(ratio*1000)/10}% · ${displayPrice(value,this.instrument.quote)}`;
    const py=placeY(y+3.5,anchorX,compactPlot?13.5:15.5);
    return `<line x1="${left.toFixed(1)}" y1="${y.toFixed(1)}" x2="${right.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${colors.violet}" stroke-opacity="${isGolden?0.92:0.65}" stroke-width="${isGolden?1.5:1}"/>`+pill(lbl,anchorX,py,colors.violet,align);
   }).join('');
   return wrap(pocket+leg+lines+`<circle cx="${first.x.toFixed(1)}" cy="${first.y.toFixed(1)}" r="3.2" fill="${colors.violet}"/><circle cx="${second.x.toFixed(1)}" cy="${second.y.toFixed(1)}" r="3.2" fill="${colors.violet}"/>`);
  };
  const orderedAuto=[...automatic].sort((a,b)=>{
   const ya=this.series.priceToCoordinate(a.points[0]?.price);
   const yb=this.series.priceToCoordinate(b.points[0]?.price);
   return (Number.isFinite(ya)?ya:Infinity)-(Number.isFinite(yb)?yb:Infinity);
  });
  this.svg.setAttribute('viewBox',`0 0 ${width} ${height}`);
  this.svg.innerHTML=[...orderedAuto.map(autoLine),...manual.map(manualLine),...preview.map(manualLine)].join('');
  this.svg.style.clipPath=`inset(0 ${Math.max(0,width-plotWidth)}px ${Math.max(0,height-paneHeight)}px 0)`;
 }
 exportCSV(){
  if(!this.bars.length){toast('Wait for market history before exporting.');return;}
  const cutoff=this.completedCutoff(),step=seconds[this.interval];
  const confirmed=new Set(this.studyBars.filter(bar=>bar.time+step<=cutoff).map(bar=>bar.time));
  download(`cryptoz-${this.instrument.venue}-${this.instrument.symbol}-${this.interval}.csv`,serializeCSV(['time','open','high','low','close','volume','venue','quote','closed'],this.bars.map(b=>[new Date(b.time*1000).toISOString(),b.open,b.high,b.low,b.close,b.volume,this.instrument.venue,this.instrument.quote,confirmed.has(b.time)])),'text/csv');
 }
 async exportPNG(){
  if(!this.chart||!this.svg||this.exporting)return;this.exporting=true;const instrument={...this.instrument},interval=this.interval;
  try{const blob=await capturePNG({chart:this.chart,overlay:new XMLSerializer().serializeToString(this.svg),watermark:`CRYPTOZ · ${instrument.venue.toUpperCase()} ${instrument.symbol} ${interval} · exported ${new Date().toISOString()}`,color:palette().accent});downloadBlob(`cryptoz-${instrument.venue}-${instrument.symbol}-${interval}.png`,blob);}catch(error){toast('Snapshot export failed: '+error.message);}finally{this.exporting=false;}
 }
 stopNetwork(){if(this.rangeFrame){cancelAnimationFrame(this.rangeFrame);this.rangeFrame=0;}if(this.previewFrame){cancelAnimationFrame(this.previewFrame);this.previewFrame=0;}this.lastRangeGesture=null;this.networkController?.abort();this.historyPage=null;this.pollToken=null;clearInterval(this.pollTimer);clearInterval(this.healthTimer);clearTimeout(this.reconnectTimer);clearTimeout(this.liveSummaryTimer);this.liveSummaryTimer=null;this.closeSocket();this.polling=false;}
 dispose(){this.disposed=true;this.generation++;this.stopNetwork();this.gestureController?.abort();this.observer?.disconnect();this.chart?.remove();}
}
