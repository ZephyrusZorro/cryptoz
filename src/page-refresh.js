export async function refreshPage({page,universe='aggregate',terminal,comparison,learning,practice,backtest,insights,loadData,refreshNews,refreshStudio,refreshBenchmark}){
 if(page==='terminal')return terminal?.refresh();
 if(page==='compare')return comparison?.refresh();
 if(page==='learn')return learning?.refresh();
 if(page==='backtest')return backtest?.refresh?.();
 if(['practice','replay'].includes(page))return practice?.refresh();
 if(page==='risk')return;
 if(page==='market-insights')return insights?.load();
 if(page==='analysts')return;
 if(page==='news')return refreshNews?refreshNews():loadData(['news']);
 if(page==='markets')return loadData([universe==='exchange'?'exchange':'markets']);
 if(page==='workspace')return loadData(['markets']);
 if(page==='studio'){await loadData(['markets','chains']);return refreshStudio?.();}
 return Promise.all([loadData(['markets','global','sentiment','news']),refreshBenchmark?.()]);
}
