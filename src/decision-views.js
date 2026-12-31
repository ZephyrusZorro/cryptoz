import {esc,icon,num,pct,price,tone} from './ui.js';
import {displayPrice,moneyMarkup} from './currency.js';
import {getAnalystResearch} from './analyst-research.js';
import {renderAnalystChartCard,renderAssetNewsStrip,renderStanceAndSynthesis} from './analyst-desk.js';
import {summarizeForecasts,summarizeObservations} from './forecast-ledger.js';
import {FORECAST_VERSION} from './adaptive-study.js';

export function analystPanel(asset,marketQuote=null,{candleMetrics=null,candleLoading=false,candleError='',candleQuote='USDT',newsItems=[],viewFilter='all'}={}){
 const analysis=getAnalystResearch(asset);
 const {name,symbol}=analysis.asset;
 const title=name===symbol||!symbol?esc(name):`${esc(name)} <small class="analyst-ticker">${esc(symbol)}</small>`;
 const reviewed=new Date(analysis.asOf+'T00:00:00Z').toLocaleDateString(undefined,{dateStyle:'medium',timeZone:'UTC'});
 const spot=Number.isFinite(marketQuote?.price)&&marketQuote.price>0?marketQuote.price:(Number.isFinite(candleMetrics?.latestClose)?candleMetrics.latestClose:null);
 const summary=analysis.summary;
 const turnover=marketQuote?.marketCap>0&&Number.isFinite(marketQuote?.volume)&&marketQuote.volume>0?(marketQuote.volume/marketQuote.marketCap)*100:null;
 const contextStrip=(spot||analysis.views.length)?`<dl class="analyst-context-bar">
  ${spot?`<div><dt>Live spot</dt><dd>${moneyMarkup(spot,'USD')}${Number.isFinite(marketQuote?.change)?` <small class="${tone(marketQuote.change)}">${pct(marketQuote.change)}</small>`:''}</dd></div>`:''}
  ${Number.isFinite(marketQuote?.change7d)?`<div><dt>7-day change</dt><dd class="${tone(marketQuote.change7d)}">${pct(marketQuote.change7d)}</dd></div>`:''}
  ${Number.isFinite(marketQuote?.marketCap)&&marketQuote.marketCap>0?`<div><dt>Market cap</dt><dd>${moneyMarkup(marketQuote.marketCap,'USD','compact')}</dd></div>`:''}
  ${Number.isFinite(marketQuote?.volume)&&marketQuote.volume>0?`<div><dt>24h volume</dt><dd>${moneyMarkup(marketQuote.volume,'USD','compact')}${turnover!==null?` <small>(${num(turnover,2)}%)</small>`:''}</dd></div>`:''}
  <div><dt>Verified notes</dt><dd>${summary.totalViews}${summary.publishers.length?` <small>· ${summary.publishers.length} ${summary.publishers.length===1?'firm':'firms'}</small>`:''}</dd></div>
  ${summary.latestPublished?`<div><dt>Latest note</dt><dd><time datetime="${esc(summary.latestPublished)}">${esc(new Date(summary.latestPublished+'T00:00:00Z').toLocaleDateString(undefined,{dateStyle:'medium',timeZone:'UTC'}))}</time></dd></div>`:''}
 </dl>`:'';
 const stanceTone=s=>/Cautious/i.test(s)?'analyst-pill-warn':/Neutral/i.test(s)?'analyst-pill-neutral':'analyst-pill-positive';
 const targetCount=analysis.views.filter(v=>Number.isFinite(v.targetUsd)&&v.targetUsd>0).length;
 const datedCount=analysis.views.filter(v=>Boolean(v.periodEnd)).length;
 const filteredViews=analysis.views.filter(v=>{
  if(viewFilter==='targets')return Number.isFinite(v.targetUsd)&&v.targetUsd>0;
  if(viewFilter==='dated')return Boolean(v.periodEnd);
  if(viewFilter==='frameworks')return !v.periodEnd;
  return true;
 });
 const filterBar=analysis.views.length>1?`<div class="analyst-filter-bar" role="group" aria-label="Filter institutional notes">
  <button type="button" class="chip ${viewFilter==='all'?'selected':''}" data-action="analyst-filter" data-filter="all" aria-pressed="${viewFilter==='all'}">All notes (${analysis.views.length})</button>
  ${targetCount?`<button type="button" class="chip ${viewFilter==='targets'?'selected':''}" data-action="analyst-filter" data-filter="targets" aria-pressed="${viewFilter==='targets'}">Valuation scenarios (${targetCount})</button>`:''}
  ${datedCount?`<button type="button" class="chip ${viewFilter==='dated'?'selected':''}" data-action="analyst-filter" data-filter="dated" aria-pressed="${viewFilter==='dated'}">Dated outlooks (${datedCount})</button>`:''}
  ${analysis.views.length-datedCount>0?`<button type="button" class="chip ${viewFilter==='frameworks'?'selected':''}" data-action="analyst-filter" data-filter="frameworks" aria-pressed="${viewFilter==='frameworks'}">Frameworks (${analysis.views.length-datedCount})</button>`:''}
 </div>`:'';
 const visualsGrid=analysis.views.length?`<div class="analyst-visuals-grid">
  <div id="analyst-quant-chart">${renderAnalystChartCard(candleMetrics,{symbol,quote:candleQuote,loading:candleLoading,error:candleError})}</div>
  ${renderStanceAndSynthesis(analysis,spot)}
 </div>`:(candleMetrics||candleLoading?`<div id="analyst-quant-chart">${renderAnalystChartCard(candleMetrics,{symbol,quote:candleQuote,loading:candleLoading,error:candleError})}</div>`:'');
 const newsSection=renderAssetNewsStrip(newsItems,analysis.asset);
 return `<header class="analyst-banner panel era-surface">
  <div class="analyst-banner-head">
   <div><h2>${title}</h2><p>${esc(analysis.coverage)}</p></div>
   ${symbol?`<button type="button" class="button" data-action="analyst-open-chart" data-symbol="${esc(symbol)}">Open live chart ${icon('arrow-up-right')}</button>`:''}
  </div>
  ${contextStrip}
  <p>${esc(analysis.synthesis)}${analysis.views.length?` <span class="source">Sources reviewed <time datetime="${esc(analysis.asOf)}">${esc(reviewed)}</time></span>`:''}</p>
 </header>${visualsGrid}${newsSection}${filterBar}${filteredViews.length?`<div class="analyst-grid">${filteredViews.map(view=>{
  const impliedGap=spot&&Number.isFinite(view.targetUsd)?((view.targetUsd/spot-1)*100):null;
  const targetLine=Number.isFinite(view.targetUsd)?`<div class="analyst-target-row"><span>Stated scenario level</span><strong>${moneyMarkup(view.targetUsd,'USD')}${impliedGap!==null?` <small class="${tone(impliedGap)}">(${pct(impliedGap)} vs spot)</small>`:''}</strong></div>`:'';
  const points=(view.drivers.length||view.keyRisks.length)?`<dl class="analyst-points">${view.drivers.length?`<div><dt>Key drivers</dt><dd>${view.drivers.map(d=>`<span>${esc(d)}</span>`).join('')}</dd></div>`:''}${view.keyRisks.length?`<div><dt>Risks / conditions</dt><dd>${view.keyRisks.map(r=>`<span>${esc(r)}</span>`).join('')}</dd></div>`:''}</dl>`:'';
  const statusPill=view.periodEnded?'<span class="analyst-pill analyst-pill-neutral">Horizon ended</span>':view.periodEnd?'<span class="analyst-pill analyst-pill-positive">Active horizon</span>':'<span class="analyst-pill">Framework</span>';
  return `<article class="panel analyst-card era-surface">
   <div class="analyst-meta"><strong>${esc(view.publisher)}</strong><time datetime="${esc(view.published)}">${esc(new Date(view.published+'T00:00:00Z').toLocaleDateString(undefined,{dateStyle:'medium',timeZone:'UTC'}))}</time></div>
   <div class="analyst-tags"><span class="analyst-pill ${stanceTone(view.stance)}">${esc(view.stance)}</span><span class="analyst-pill">${esc(view.lens)}</span>${statusPill}</div>
   <h3><a href="${esc(view.url)}" target="_blank" rel="noopener noreferrer">${esc(view.title)} ${icon('arrow-up-right')}</a></h3>
   ${view.author?`<p class="source">${esc(view.author)}</p>`:''}<p>${esc(view.view)}</p>${targetLine}${points}<div class="analyst-scope"><span>${esc(view.type)}${view.period?' · '+esc(view.period):''}${view.periodEnded?' · Horizon ended':''}</span><small>${esc(view.context)}</small></div>
  </article>`;
 }).join('')}</div>`:(analysis.views.length?'<p class="data-note">No notes match this filter. Choose All notes to see the full research list.</p>':'')}`;
}

export function chartGuide(pov,setup,mode,studies=[],studyCatalog={}){
 const quote=pov.instrument?.quote??'';
 const out=pov.outlook;
 const live=pov.live?.active?pov.live:null;
 const shiftBadge=live&&Number.isFinite(out?.convictionShift)&&Math.abs(out.convictionShift)>=4
  ?`<span class="chart-outlook-shift ${out.convictionShift>0?'positive':'negative'}">${out.convictionShift>0?'+':''}${out.convictionShift} live</span>`:'';
 const convictionBadge=live&&Number.isFinite(out?.conviction)
  ?`<span class="chart-outlook-score">Conviction ${out.conviction>0?'+':''}${out.conviction}</span>`:'';
 const breachLine=out?.activeBreach
  ?`<p class="chart-breach-note ${out.activeBreach.kind==='up'?'positive':'negative'}">${out.activeBreach.kind==='up'?'Live breakout test':'Live breakdown test'} · Spot ${pct(out.activeBreach.pct)} ${out.activeBreach.kind==='up'?'above':'below'} prior ${esc(out.activeBreach.label.toLowerCase())} (${moneyMarkup(out.activeBreach.level,quote)})</p>`:'';
 const inf=out?.inflection??null;
 const inflectionBanner=inf?.warning
  ?`<div class="chart-inflection-banner ${inf.kind==='rebound-risk'?'inf-up':inf.kind==='pullback-risk'?'inf-down':'inf-squeeze'}"><strong>${inf.kind==='rebound-risk'?'Reversal / Rebound Watch':inf.kind==='pullback-risk'?'Exhaustion / Pullback Watch':'Volatility Squeeze Watch'}</strong><p>${esc(inf.warning)}</p></div>`:'';
 const balanceStrip=live&&inf?`<div class="chart-balance-wrap" aria-label="Live upside versus downside pressure balance">
  <div class="chart-balance-labels"><span class="positive">Upside pressure ${inf.upLeanPct}%</span><span class="chart-balance-pivot">VWAP magnet ${moneyMarkup(inf.meanReversionTarget,quote)}</span><span class="negative">Downside ${inf.downLeanPct}%</span></div>
  <div class="chart-balance-bar"><span class="bal-up" style="width:${inf.upLeanPct}%"></span><span class="bal-down" style="width:${inf.downLeanPct}%"></span></div>
 </div>`:'';
 const val=out?.validity;
 const validityLine=val?`<p class="chart-validity-foot"><strong>Data basis &amp; assumptions:</strong> Observed ${val.closedBars} closed candles + live forming bar (${val.elapsedPct}% elapsed)${val.hasTape?` + ${val.tapeCount} executed trades`:''}${val.hasBook?' + L2 depth':''}.${val.bookContradictsTape?' Resting L2 walls currently diverge from executed market trades — executed tape carries higher weight.':''} Pressure reflects indicator strength. Forecast probabilities are tested separately.</p>`:'';
 const outlookCard=pov.ready&&out?`<section class="chart-outlook" aria-label="Technical bias and price path">
  <div class="chart-outlook-head">
   <strong class="${out.biasTone==='up'?'positive':out.biasTone==='down'?'negative':''}">${esc(out.bias)}</strong>
   <div class="chart-outlook-badges">${convictionBadge}${shiftBadge}<span class="chart-outlook-score">${out.score>0?'+':''}${out.score} / ${out.maxScore} factors</span></div>
  </div>
  ${inflectionBanner}
  <p>${esc(out.summary)}</p>
  ${breachLine}
  ${balanceStrip}
  <dl class="chart-path-grid">
   <div><dt>Upside trigger${out.upsideLabel?' ('+esc(out.upsideLabel)+')':''} → target${Number.isFinite(out.upsideDistPct)?' <small class="path-dist">'+pct(out.upsideDistPct)+'</small>':''}</dt><dd class="positive">${moneyMarkup(out.upsideTrigger,quote)} → ${moneyMarkup(out.upsideTarget,quote)}${out.upsideTargetLabel?` <small class="path-basis">(${esc(out.upsideTargetLabel)})</small>`:''}</dd></div>
   <div><dt>Downside break${out.downsideLabel?' ('+esc(out.downsideLabel)+')':''} → risk${Number.isFinite(out.downsideDistPct)?' <small class="path-dist">'+pct(out.downsideDistPct)+'</small>':''}</dt><dd class="negative">${moneyMarkup(out.downsideTrigger,quote)} → ${moneyMarkup(out.downsideTarget,quote)}${out.downsideTargetLabel?` <small class="path-basis">(${esc(out.downsideTargetLabel)})</small>`:''}</dd></div>
  </dl>
  <ul class="chart-factor-pills">${out.factors.map(f=>`<li class="factor-${f.tone}"><span>${esc(f.label)}</span><strong><i class="factor-dot" aria-hidden="true"></i>${esc(f.state)}</strong></li>`).join('')}</ul>
  ${validityLine}
 </section>`:'';
 const closedIso=pov.ready?new Date(pov.closedAt*1000).toISOString():'';
 const updatedIso=live?new Date(live.updatedAt*1000).toISOString():closedIso;
 const stateHeader=live
  ?`<div class="chart-reading-state"><span class="reading-live-pill"><i class="live-dot" aria-hidden="true"></i>Live</span><strong>${esc(pov.trend)}</strong><span class="reading-live-meta">${moneyMarkup(live.price,quote)} <em class="${tone(live.barChangePct)}">${pct(live.barChangePct)} bar</em> · closes in ${esc(live.countdown)}</span><time datetime="${updatedIso}" title="Last confirmed candle ${closedIso.slice(0,16).replace('T',' ')} UTC">Updated ${updatedIso.slice(11,19)} UTC</time></div>`
  :`<div class="chart-reading-state"><strong>${esc(pov.trend)}</strong><time datetime="${closedIso}">${closedIso.slice(0,16).replace('T',' ')} UTC</time></div>`;
 const core=pov.ready?`${stateHeader}
 ${outlookCard}
 <dl class="chart-observations">${pov.observations.map(x=>`<div><dt>${esc(x.label)}</dt><dd>${esc(x.text)}${mode!=='basic'?'<small>'+esc(x.detail)+'</small>':''}</dd></div>`).join('')}</dl>`:`<p class="source">${esc(pov.reason)}</p>`;
 const latestSetup=setup?.ready&&!setup.stale?setup.events?.at(-1):null;
 const selectedGuide=setup?.[setup.activeGuide];
 return `${pov.stale?'<p class="source warn">Latest confirmed history is delayed.</p>':''}${core}
 ${pov.ready?`<details class="guide-disclosure"><summary>What to watch next (price paths)</summary><dl class="chart-observations">${pov.scenarios.map(s=>`<div><dt>${esc(s.label)}</dt><dd>${esc(s.text)}</dd></div>`).join('')}</dl></details>`:''}
 <details class="guide-disclosure"><summary>How to read a candle</summary><p>The body shows the opening and closing price. The thin lines show the highest and lowest prices. The unfinished candle can change until its interval ends.</p><a href="#learn?view=readings" class="text-link">Try a guided chart</a></details>
 ${studies.length?`<details class="guide-disclosure"><summary>What your studies mean</summary><dl class="chart-observations">${studies.filter(id=>studyCatalog[id]).map(id=>`<div><dt>${esc(studyCatalog[id].label)}</dt><dd>${esc(studyCatalog[id].meaning)} <small>${esc(studyCatalog[id].check)}</small></dd></div>`).join('')}</dl></details>`:''}
 ${setup&&setup.activeGuide!=='none'?`<details class="guide-disclosure"><summary>${esc(selectedGuide?.label??'Automatic drawing')}</summary><p>${esc(selectedGuide?.detail??setup.reason??'No confirmed anchors for this setup yet.')}</p>${selectedGuide?.anchors?.length?`<dl class="chart-observations">${selectedGuide.anchors.map(a=>`<div><dt>${esc(a.kind)} · ${price(a.price,'')}</dt><dd>Anchor ${new Date(a.time*1000).toISOString().slice(0,16).replace('T',' ')} UTC</dd></div>`).join('')}</dl>`:''}${selectedGuide?.levels?.length?`<dl class="fib-levels">${selectedGuide.levels.map(level=>`<div><dt>${(level.ratio*100).toFixed(1)}%</dt><dd>${price(level.price,'')}</dd></div>`).join('')}</dl>`:''}</details>`:''}
 ${latestSetup?`<p class="setup-event"><b>Last closed-bar event</b><br>${esc(latestSetup.label)} <time datetime="${new Date(latestSetup.confirmedAt*1000).toISOString()}">${esc(new Date(latestSetup.confirmedAt*1000).toISOString().slice(0,16).replace('T',' '))} UTC</time><br><small>${esc(latestSetup.detail)}</small></p>`:''}`;
}

function renderForecastFanSvg(corridor,interval,horizon,quote){
 const pts=corridor?.trajectory;
 if(!Array.isArray(pts)||pts.length<3)return '';
 const vals=pts.flatMap(p=>[p.wideLow,p.bear,p.base,p.bull,p.wideHigh]).filter(Number.isFinite);
 if(!vals.length)return '';
 const minV=Math.min(...vals),maxV=Math.max(...vals),span=Math.max(maxV-minV,vals[0]*0.002,1e-9);
 const w=440,h=116,padL=10,padR=74,padT=12,padB=20,plotW=w-padL-padR,plotH=h-padT-padB;
 const xOf=i=>padL+(i/(pts.length-1))*plotW;
 const yOf=v=>padT+(1-(v-minV)/span)*plotH;
 const poly=(upperKey,lowerKey)=>{
  const top=pts.map((p,i)=>`${xOf(i).toFixed(1)},${yOf(p[upperKey]).toFixed(1)}`).join(' ');
  const bot=[...pts].reverse().map((p,i)=>`${xOf(pts.length-1-i).toFixed(1)},${yOf(p[lowerKey]).toFixed(1)}`).join(' ');
  return `${top} ${bot}`;
 };
 const baseLine=pts.map((p,i)=>`${i===0?'M':'L'}${xOf(i).toFixed(1)},${yOf(p.base).toFixed(1)}`).join(' ');
 const startY=yOf(pts[0].base);
 const last=pts.at(-1);
 const endX=xOf(pts.length-1);
 const fmt=v=>displayPrice(v,quote);
 const rawBullY=yOf(last.bull),rawBaseY=yOf(last.base),rawBearY=yOf(last.bear);
 const baseY=Math.max(padT+14,Math.min(h-padB-14,rawBaseY));
 const bullY=Math.min(baseY-12,Math.max(padT+5,rawBullY));
 const bearY=Math.max(baseY+12,Math.min(h-padB+1,rawBearY));
 return `<div class="forecast-fan-box">
  <div class="forecast-fan-head"><span>Projected ${horizon}-${esc(interval)} probability cone</span><small>10–90% outer · 25–75% core · base median</small></div>
  <svg viewBox="0 0 ${w} ${h}" class="forecast-fan-svg" role="img" aria-label="Projected price trajectory cone">
   <line x1="${padL}" y1="${startY.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${startY.toFixed(1)}" stroke="currentColor" stroke-opacity="0.18" stroke-dasharray="3 3"/>
   <polygon points="${poly('wideHigh','wideLow')}" fill="var(--lime)" fill-opacity="0.08"/>
   <polygon points="${poly('bull','bear')}" fill="var(--lime)" fill-opacity="0.19"/>
   <path d="${baseLine}" fill="none" stroke="var(--lime)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
   <circle cx="${padL}" cy="${startY.toFixed(1)}" r="3" fill="var(--text)"/>
   <circle cx="${endX.toFixed(1)}" cy="${yOf(last.base).toFixed(1)}" r="3.6" fill="var(--lime)"/>
   <text x="${(endX+6).toFixed(1)}" y="${(bullY+3).toFixed(1)}" fill="var(--positive)" font-size="9.5" font-weight="600">${esc(fmt(last.bull))}</text>
   <text x="${(endX+6).toFixed(1)}" y="${(baseY+3).toFixed(1)}" fill="var(--text)" font-size="9.5" font-weight="700">${esc(fmt(last.base))}</text>
   <text x="${(endX+6).toFixed(1)}" y="${(bearY+3).toFixed(1)}" fill="var(--negative)" font-size="9.5" font-weight="600">${esc(fmt(last.bear))}</text>
   <text x="${padL}" y="${h-4}" fill="currentColor" fill-opacity="0.55" font-size="9">Now</text>
   <text x="${endX.toFixed(1)}" y="${h-4}" fill="currentColor" fill-opacity="0.55" font-size="9" text-anchor="end">+${horizon} ${esc(interval)}</text>
  </svg>
 </div>`;
}

function forecastRiskDetails(result) {
 const risk=result.risk;
 if(!risk || !result.regime)return '';
 const {rule,marketCount,modelBrier,minimum,allPaths,scorePaths,matchedPaths}=risk;
 const net=value=>Number.isFinite(value)?pct(value):'–';
 const rows=[['All tests',allPaths],['Same score band',scorePaths],['Same band and market',matchedPaths]];
 const {structure,volatility}=result.regime;
 return `<details class="guide-disclosure" data-disclosure="path-risk">
  <summary>Market conditions and spot exits</summary>
  <p>${esc(structure)} · ${esc(volatility.toLowerCase())} volatility. ${marketCount} ${marketCount===1?"test matched":"tests matched"} both conditions. The model’s probability error was ${Number.isFinite(modelBrier)?modelBrier.toFixed(4):'unavailable'} against 0.2500 for even chance. Both directions require at least ${minimum} matches and lower error.</p>
  <p>Each simulation buys at the next open. The target is ${rule.targetAtr} ATR above entry and the stop is ${rule.stopAtr} ATR below. ATR uses only candles through the forecast close. Remaining positions exit at the end of ${result.horizon} ${result.horizon===1?'bar':'bars'}. Each side includes ${rule.feeBps/100}% fees and ${rule.slipBps/100}% slippage.</p>
  <table class="forecast-comparison"><thead><tr><th>Spot tests</th><th>Target / stop / expiry</th><th>Mean net</th></tr></thead><tbody>${rows.map(([label,p])=>`<tr><th scope="row">${label} (${p.count})</th><td>${p.targets} / ${p.stops} / ${p.expired}</td><td>${net(p.averageNetPct)}</td></tr>`).join('')}</tbody></table>
  <p>${allPaths.ambiguous} ${allPaths.ambiguous===1?"ambiguous candle counted as a stop":"ambiguous candles counted as stops"}. Gaps below the stop use the opening price. ${allPaths.missing} ${allPaths.missing===1?"test":"tests"} lacked usable levels. These are simulated entries across test windows, including unverified estimates.</p>
  <p>Upside calls require at least ${minimum} complete entries in the current score band, with no missing paths and a positive mean after removing the best result (${net(scorePaths.withoutBestPct)}). When at least ${minimum} also match market conditions, their mean must be positive.</p>
 </details>`;
}

export function forecastPanel(result,{archive=false,recorded=null,superseded=false,macro=null}={}){
 const number=x=>Number.isFinite(x)?x.toFixed(3):'—';
 const percent=x=>Number.isFinite(x)?(100*x).toFixed(1)+'%':'—';
 const timestamp=t=>Number.isFinite(t)?new Date(t*1000).toISOString().slice(0,16).replace('T',' ')+' UTC':'—';
 const quote=result.venue==='coinbase'?'USD':'USDT';
 const evidence=result.evidence,f=archive||superseded?null:result.forecast,baseline=evidence?.strongestBaseline,calibration=result.reliability,bands=calibration?.bands?.filter(x=>x.count>0)??[],sample=result.scenarios;
 const proj=archive||superseded?null:result.projection,analogs=result.analogs,drivers=result.drivers??[],regime=result.regime;
 const matchingRecord=recorded&&f&&recorded.originClose===f.originClose&&recorded.probabilityUp===f.probabilityUp;
 const comparators=evidence?.baselines??[];
 const checks=evidence?[
  ['sample','At least 50 test windows',`${evidence.count} separate forecasts`],
  ['bothOutcomes','At least 8 of each outcome',`${evidence.upCount} higher · ${evidence.notUpCount} flat or lower`],
  ['brierGain','Beat the strongest baseline by 0.010',`${number((baseline?.brier??evidence.baselineBrier)-evidence.modelBrier)} improvement`],
  ['accuracy','Match or exceed baseline accuracy',`${percent(evidence.modelAccuracy)} model · ${percent(baseline?.accuracy??evidence.baselineAccuracy)} baseline`],
  ['stability','Improve in at least 3 blocks, including the latest',`${evidence.winningBlocks} / ${evidence.blockCount} time blocks improved`]
 ]:[];
 const blocks=evidence?.blocks??[];
 const fng=macro?.sentiment,glob=macro?.global;
 const macroChips=[];
 if(Number.isFinite(fng?.value)){
  const note=fng.value<=25?'contrarian rebound zone':fng.value>=75?'crowded euphoria risk':'balanced sentiment';
  macroChips.push(`Fear & Greed ${fng.value}/100 (${fng.label} · ${note})`);
 }
 if(Number.isFinite(glob?.btcDominance)){
  macroChips.push(`BTC.D ${glob.btcDominance.toFixed(1)}%`);
 }
 const macroContextRow=macroChips.length?`<p class="forecast-macro-strip"><strong>Context only</strong> · ${esc(macroChips.join(' · '))}</p>`:'';
 const quantStrip=proj?.corridor?`<dl class="forecast-quant-strip">
  <div><dt>Expected move</dt><dd class="${tone(proj.corridor.expectedReturnPct)}">${pct(proj.corridor.expectedReturnPct)}</dd></div>
  <div><dt>Payoff skew</dt><dd>${Number.isFinite(proj.corridor.skewRatio)?proj.corridor.skewRatio.toFixed(2)+'× up/dn':'—'}</dd></div>
  <div><dt>Expert votes</dt><dd>${proj.consensus?`${proj.consensus.upVotes} up · ${proj.consensus.downVotes} down <small>· ${proj.consensus.total-proj.consensus.upVotes-proj.consensus.downVotes} neutral</small>`:'-'}</dd></div>
  <div><dt>Hurst dynamics</dt><dd>${esc(regime?.dynamics??'—')}</dd></div>
 </dl>`:'';
 const projectionCard=proj?`<section class="forecast-projection" aria-label="Learned price projection">
  <div class="forecast-proj-head">
   <div>
    <span class="forecast-badge ${proj.verifiedCall?'forecast-badge-verified':'forecast-badge-context'}">${proj.verifiedCall?'Verified walk-forward signal':'Research estimate'}</span>
    <h4 class="${proj.leanTone==='up'?'positive':proj.leanTone==='down'?'negative':''}">${esc(proj.lean)} · ${percent(proj.probabilityUp)} higher-close probability</h4>
   </div>
   <small>Horizon: ${result.horizon} ${esc(result.interval)} ${result.horizon===1?'bar':'bars'} (target ${timestamp(result.targetCloseAt)})</small>
  </div>
  ${quantStrip}
  ${renderForecastFanSvg(proj.corridor,result.interval,result.horizon,quote)}
  ${proj.corridor?`<dl class="forecast-corridor">
   <div><dt>Bear case (25th %ile)</dt><dd>${moneyMarkup(proj.corridor.bearPrice,quote,'parallel')}<small class="${tone(proj.corridor.bearPct)}">${pct(proj.corridor.bearPct)}</small></dd></div>
   <div class="forecast-corridor-base"><dt>Base median target</dt><dd>${moneyMarkup(proj.corridor.basePrice,quote,'parallel')}<small class="${tone(proj.corridor.basePct)}">${pct(proj.corridor.basePct)}</small></dd></div>
   <div><dt>Bull case (75th %ile)</dt><dd>${moneyMarkup(proj.corridor.bullPrice,quote,'parallel')}<small class="${tone(proj.corridor.bullPct)}">${pct(proj.corridor.bullPct)}</small></dd></div>
  </dl>
  <p class="forecast-evidence-label">${esc(proj.corridor.source)} · 10th–90th band: ${moneyMarkup(proj.corridor.wideLowPrice,quote)} to ${moneyMarkup(proj.corridor.wideHighPrice,quote)}${proj.invalidation?` · Structure support ${moneyMarkup(proj.invalidation.supportLevel,quote)} / resistance ${moneyMarkup(proj.invalidation.resistanceLevel,quote)}`:''}</p>`:''}
  ${macroContextRow}
  ${proj.reasons?.length?`<div class="forecast-reasons"><h5>Quantitative rationale</h5><ul>${proj.reasons.map(r=>`<li>${esc(r)}</li>`).join('')}</ul></div>`:''}
 </section>`:'';
 const driversSection=drivers.length?`<details class="guide-disclosure" data-disclosure="drivers"><summary>Learned coin drivers (13 factors) &amp; 5-expert ensemble weights</summary>
  <dl class="forecast-drivers">${drivers.slice(0,8).map(d=>`<div><dt>${esc(d.label)}</dt><dd class="${d.direction==='up'?'positive':d.direction==='down'?'negative':''}">${d.direction==='up'?'Bullish push':d.direction==='down'?'Bearish drag':'Neutral'} <small>(score ${d.contribution>=0?'+':''}${d.contribution.toFixed(3)})</small></dd></div>`).join('')}</dl>
  ${proj?.expertWeights?.length?`<p>Each expert counts once in the vote split. Estimates from 48% through 52% are neutral. The forecast uses learned weights.</p><table class="forecast-comparison"><thead><tr><th>Ensemble expert</th><th>Learned weight</th><th>Higher-close est.</th></tr></thead><tbody>${proj.expertWeights.map(w=>`<tr><th scope="row">${esc(w.label)}</th><td>${w.weightPct}%</td><td>${percent(w.probabilityUp)}</td></tr>`).join('')}</tbody></table>`:''}
 </details>`:'';
 const analogSection=analogs?`<details class="guide-disclosure" data-disclosure="analogs"><summary>Closest regime-matched historical setups · ${analogs.count} analogs</summary>
  <p>${analogs.upCount} higher · ${analogs.downCount} flat/lower (${percent(analogs.upRate)} higher-close rate · raw median move ${pct(analogs.medianReturn*100)}).</p>
  <table class="forecast-comparison"><thead><tr><th>Past setup (UTC)</th><th>Similarity</th><th>Start close</th><th>After ${result.horizon} ${result.horizon===1?'bar':'bars'}</th></tr></thead><tbody>${analogs.topMatches.map(m=>`<tr><th scope="row">${timestamp(m.asOf)}</th><td>${m.similarityPct}%</td><td>${moneyMarkup(m.originClose,quote)}</td><td class="${tone(m.forwardReturn*100)}">${pct(m.forwardReturn*100)}</td></tr>`).join('')}</tbody></table>
 </details>`:'';
 return `<div class="forecast-outcome"><strong>${f?'Verified walk-forward signal · leans '+(f.direction==='up'?'higher':'flat or lower'):archive?'Historical test only':superseded?'New candle available or data changed':'Walk-forward edge gate unconfirmed'}</strong><small>${f?`Higher-close estimate ${percent(f.probabilityUp)} · target ${timestamp(f.targetCloseAt)}.${matchingRecord?' Recorded in this browser.':recorded?' The journal retains the original result for this window.':''}`:`${archive?'Use Reset view to return to live candles for a current study.':superseded?'Refresh the study with the latest confirmed candles.':esc(result.reason??'Insufficient evidence.')}`}</small></div>
 ${projectionCard}
 ${result.closedCount?`<p>${result.closedCount.toLocaleString()} consecutive closed candles · ${timestamp(result.sampleStart)} to ${timestamp(result.asOf)} · ${result.horizon} ${result.horizon===1?'candle':'candles'} ahead at ${esc(result.interval)} each${regime?` · Regime: ${esc(regime.structure)}, ${esc(regime.dynamics.toLowerCase())}, ${esc(regime.stretch.toLowerCase())}`:''}.</p>`:''}
 ${result.incompleteHistory?'<p class="forecast-evidence-label">The requested window could not be filled. The results below use the available contiguous sample.</p>':result.gap?'<p class="forecast-evidence-label">A gap limits the sample to the latest consecutive candles.</p>':''}
 ${evidence?`<dl class="forecast-metrics"><div><dt>Training examples in latest fit</dt><dd>${evidence.trainingCount}</dd></div><div><dt>Historical tests</dt><dd>${evidence.count}</dd></div><div><dt>Model probability error</dt><dd>${number(evidence.modelBrier)}</dd></div><div><dt>Best baseline error</dt><dd>${number(baseline?.brier??evidence.baselineBrier)}</dd></div></dl>
 <p class="forecast-interpretation">The strongest comparison is ${esc(baseline?.label??'Historical up rate')}. A lower probability error means scores were closer to what happened in the historical tests.</p>
 <ul class="forecast-checks" aria-label="Evidence checks">${checks.map(([key,label,detail])=>`<li><strong>${evidence.checks?.[key]?'Met':'Missed'} · ${label}</strong><small>${detail}</small></li>`).join('')}</ul>
 ${result.shadow&&Number.isFinite(evidence.shadowBrier)?`<details class="guide-disclosure" data-disclosure="shadow">
 <summary>Model comparison · ${evidence.count} historical tests</summary>
 <p>The comparison model moves scores toward 50% when past estimates were unreliable. It learns from up to 60 earlier outcomes. It has no effect on signals.</p>
 <table class="forecast-comparison"><thead><tr><th>Method</th><th>Probability error</th></tr></thead><tbody>
 <tr><th scope="row">Current model</th><td>${evidence.modelBrier.toFixed(5)}</td></tr>
 <tr><th scope="row">Comparison model</th><td>${evidence.shadowBrier.toFixed(5)}</td></tr>
 <tr><th scope="row">Even chance</th><td>0.25000</td></tr></tbody></table>
 <p>Lower is better. These scores use the same historical windows. The journal scores new observations separately.</p></details>`:''}
 ${forecastRiskDetails(result)}${driversSection}${analogSection}
 <details class="guide-disclosure" data-disclosure="test"><summary>How the study was tested</summary><p>${timestamp(evidence.start)} to ${timestamp(evidence.end)}. ${esc(result.method)}. Each test uses earlier outcomes only. The estimate adjusts for persistent errors in prior scores. The fan interpolates between the last close and the horizon. Net returns assume a spot purchase and sale at the displayed costs.</p>
 ${comparators.length?`<table class="forecast-comparison"><thead><tr><th>Method</th><th>Error</th><th>Accuracy</th></tr></thead><tbody><tr><th scope="row">Forecast model</th><td>${number(evidence.modelBrier)}</td><td>${percent(evidence.modelAccuracy)}</td></tr>${comparators.map(row=>`<tr><th scope="row">${esc(row.label)}</th><td>${number(row.brier)}</td><td>${percent(row.accuracy)}</td></tr>`).join('')}</tbody></table>`:''}
 ${blocks.length?`<table class="forecast-comparison"><thead><tr><th>Time block</th><th>Cases</th><th>Model error</th><th>Baseline error</th></tr></thead><tbody>${blocks.map((block,index)=>`<tr><th scope="row">${index+1}${index===blocks.length-1?' · latest':''}</th><td>${block.count}</td><td>${number(block.modelBrier)}</td><td>${number(block.baselineBrier)}</td></tr>`).join('')}</tbody></table>`:''}
 <button class="button" data-action="forecast-csv">Download test cases</button></details>`:''}
 ${bands.length?`<details class="guide-disclosure" data-disclosure="reliability"><summary>How often test scores matched outcomes</summary><p>Each band shows the observed higher-close rate and the number of comparable tests.${calibration.current?` The current score band has ${calibration.current.count} comparable cases. At least ${calibration.current.minimumCount} are required before checking directional support.`:''}</p><div class="calibration-bars">${bands.map(b=>`<div><span>${percent(b.lower)}–${percent(b.upper)}</span><meter min="0" max="1" value="${b.observedRate}" aria-label="Observed higher-close rate">${percent(b.observedRate)}</meter><span>${percent(b.observedRate)} · ${b.count}</span></div>`).join('')}</div></details>`:''}
 ${sample?`<details class="guide-disclosure" data-disclosure="scenarios"><summary>Historical price changes after ${result.horizon} ${result.horizon===1?'candle':'candles'}</summary><p>${sample.up} higher, ${sample.flat} flat, ${sample.down} lower. The middle outcome was ${percent(sample.median)}. The 10th to 90th percentile range was ${percent(sample.lower)} to ${percent(sample.upper)} across ${sample.count} historical tests.</p></details>`:''}`;
}
export function forecastJournal(rows){
 if(!rows.length)return '<p class="data-note">Complete live studies with at least 50 test windows are saved here. This browser checks outcomes when the matching chart loads the exact target close.</p>';
 const time=t=>new Date(t*1000).toISOString().slice(0,16).replace('T',' ')+' UTC';
 const all=summarizeObservations(rows),calls=summarizeForecasts(rows);
 const loss=n=>Number.isFinite(n)?n.toFixed(5):'—';
 const scores=all.settled?`<table class="forecast-comparison"><thead><tr><th>Live probability error</th><th>All estimates</th><th>Verified only</th></tr></thead><tbody>
  <tr><th scope="row">Windows scored</th><td>${all.settled}</td><td>${calls.settled}</td></tr>
  <tr><th scope="row">Current model</th><td>${loss(all.modelBrier)}</td><td>${loss(calls.modelBrier)}</td></tr>
  <tr><th scope="row">Comparison model</th><td>${loss(all.shadowBrier)}</td><td>${loss(calls.shadowBrier)}</td></tr>
  <tr><th scope="row">Selected benchmark</th><td>${loss(all.baselineBrier)}</td><td>${loss(calls.baselineBrier)}</td></tr>
  <tr><th scope="row">Even chance</th><td>0.25000</td><td>${calls.settled?'0.25000':'—'}</td></tr>
 </tbody></table>`:'<p class="data-note">Waiting for a complete, non-overlapping window from this version.</p>';
 return `<details class="guide-disclosure" data-disclosure="journal"><summary>Recorded forecasts · ${all.settled} scored · ${all.unresolved} pending</summary>
 <p class="data-note">${esc(FORECAST_VERSION)} · ${all.total} ${all.total===1?'estimate':'estimates'} · ${all.waiting} without a signal · ${all.calls} verified. ${all.overlapping} overlapping ${all.overlapping===1?'window':'windows'} excluded from the overall score. Each column uses the first estimate per candle and skips overlapping windows in that group. Lower error is better.</p>
 ${scores}
 ${calls.settled?`<p>Verified direction matched in ${calls.correct} of ${calls.settled} scored ${calls.settled===1?'call':'calls'}.</p>`:''}
 <p class="data-note">This browser checks the exact target close when the matching chart is open. Earlier versions and repeat studies stay out of current scores.</p>
 <ol class="forecast-ledger">${rows.slice(0,8).map(r=>`<li><strong>${r.direction==='wait'?'Research only':r.direction==='up'?'Higher':'Flat or lower'}</strong> · ${(100*r.probabilityUp).toFixed(1)}% higher · ${time(r.asOf)}
 ${r.version!==FORECAST_VERSION?`<small> · ${esc(r.version)}</small>`:''}
 ${r.sampleStart?`<small> · Window starts ${time(r.sampleStart)}</small>`:''}<br>${r.outcome?`Actual close · ${r.outcome.direction==='up'?'higher':r.outcome.direction==='flat'?'flat':'lower'} · ${moneyMarkup(r.outcome.close,r.venue==='binance'?'USDT':'USD','parallel')}`:`Awaiting exact close · ${time(r.targetCloseAt)}`}</li>`).join('')}</ol>
 <button type="button" class="button" data-action="forecast-journal-csv">Download recorded forecasts</button></details>`;
}

export function learningPrimer(){
 const topics=[
  ['Market basics','A trading pair has a base asset and a quote currency. BTC/USDT tells you how many USDT buy one BTC on that exchange. Check the pair, venue and timestamp before comparing prices.'],
  ['Order types and fees','A market order prioritizes filling. A limit order waits for a price, and may not fill at all. The spread, fees and liquidity can make two otherwise similar trades feel very different.'],
  ['Price context','Start with candle closes and ranges, then ask whether volume supports the movement. Indicators summarize history. Several indicators derived from the same closes are not independent confirmation.'],
  ['Risk and practice','A stop is a decision level; real fills can slip past it. Model your loss and exit before practicing, then compare the simulated result with your assumptions.'],
  ['Custody and verification','Confirm the token identity and network. Never share a recovery phrase. Check announcement sources and links independently, and distinguish an exchange price from a token-wide estimate.']
 ];
 return `<section class="panel lesson-primer"><div class="panel-top"><h2>Crypto foundations</h2></div>${topics.map(([title,body])=>`<details class="guide-disclosure"><summary>${title}</summary><p>${body}</p></details>`).join('')}</section>`;
}

export function renderGuideAudit(setup,key,quote,livePrice=null){
 const detail=setup?.[key];
 if(key==='none')return '<p class="data-note">Choose an Auto overlay above the chart, or open Drawings to mark your own levels.</p>';
 if(!detail)return '<p class="data-note">This drawing needs more confirmed structure. A sparse market or gaps can leave no valid levels.</p>';
 const rows=detail.levels??detail.anchors??[];
 const label=(row)=>row.name??(Number.isFinite(row.ratio)?Math.round(row.ratio*1000)/10+'%':row.kind??'Anchor');
 const records=rows.map(row=>{
  const liveDist=Number.isFinite(livePrice)&&livePrice>0&&Number.isFinite(row.price)?((row.price/livePrice-1)*100):null;
  const effectiveDist=liveDist!==null?liveDist:row.distancePct;
  const dist=Number.isFinite(effectiveDist)?` <small class="${tone(effectiveDist)}">(${pct(effectiveDist)} ${liveDist!==null?'vs live':'vs close'})</small>`:'';
  const span=(Number.isFinite(row.bottom)&&Number.isFinite(row.top))?`<small>Zone: ${moneyMarkup(row.bottom,quote,'parallel')} – ${moneyMarkup(row.top,quote,'parallel')}</small>`:'';
  return `<div><dt>${esc(label(row))}</dt><dd>${moneyMarkup(row.price,quote,'parallel')}${dist}${span}${Number.isFinite(row.time)?'<small>'+new Date(row.time*1000).toISOString().slice(0,16).replace('T',' ')+' UTC</small>':''}${row.anchors?.length?'<small>'+row.anchors.length+' distinct confirmed pivots</small>':''}</dd></div>`;
 }).join('');
 return `<h3>${esc(detail.label)}</h3><p>${esc(detail.detail)}</p>${records?`<dl class="chart-observations">${records}</dl>`:''}${setup.stale?'<p class="source warn">The most recent confirmed data is delayed.</p>':''}`;
}
