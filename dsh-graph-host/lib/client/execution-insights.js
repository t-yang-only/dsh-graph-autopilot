    function executionInsightsData(agents, links, observedAt, range) {
      const now = Number.isFinite(Date.parse(observedAt)) ? Date.parse(observedAt) : Date.now();
      const today = new Date(now); today.setHours(0,0,0,0);
      const weekStart = new Date(today); weekStart.setDate(weekStart.getDate()-6);
      const cutoff = range === 'day' ? today.getTime() : range === 'week' ? weekStart.getTime() : -Infinity;
      const unique = new Map();
      for (const a of agents ?? []) {
        const id = a.child_id || [a.goal, a.attempt].join(':');
        if (!unique.has(id) || (a.usage_total ?? -1) > (unique.get(id).usage_total ?? -1)) unique.set(id, a);
      }
      const models = new Map(), days = new Set(); let known = 0;
      for (const a of unique.values()) {
        if (typeof a.usage_total !== 'number' || !Number.isFinite(a.usage_total) || a.usage_total < 0) continue;
        known++;
        const key = (a.provider || '?') + ' / ' + (a.model || '?');
        if (!models.has(key)) models.set(key, { key, total: 0, days: new Map() });
        const model = models.get(key);
        if (range === 'all') model.total += a.usage_total;
        for (const sample of a.usage_daily ?? []) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(sample.date) || typeof sample.tokens !== 'number' || !Number.isFinite(sample.tokens) || sample.tokens < 0) continue;
          const stamp = Date.parse(sample.date + 'T00:00:00');
          // Daily buckets include the calendar day containing the cutoff.
          if (stamp + 86400000 <= cutoff || stamp > now) continue;
          days.add(sample.date); model.days.set(sample.date, (model.days.get(sample.date) ?? 0) + sample.tokens);
          if (range !== 'all') model.total += sample.tokens;
        }
      }
      const rows = (agents ?? []).flatMap(a => {
        const start = Date.parse(a.started_at);
        if (!Number.isFinite(start)) return [];
        const finish = Date.parse(a.finished_at);
        const ongoing = ['running','idle'].includes(a.live) && !['completed','cancelled','failed','success','failure'].includes(a.result);
        const end = Number.isFinite(finish) ? Math.max(start, finish) : ongoing ? Math.max(start,now) : null;
        if ((end ?? start) < cutoff || start > now) return [];
        return [{ a, start, end, ongoing }];
      }).sort((a,b)=>a.start-b.start || String(a.a.goal).localeCompare(String(b.a.goal)));
      const sortedModels = [...models.values()].sort((a,b)=>b.total-a.total || a.key.localeCompare(b.key));
      const palette = ['#429bff','#4ac989','#a88bfa','#ffbd66','#ef86ac','#5bd5df','#d3cf6c','#b89b85'];
      for (let i=0;i<sortedModels.length;i++) sortedModels[i].color=palette[i%palette.length];
      return { rows, models: sortedModels, days: [...days].sort(), total: sortedModels.reduce((n,m)=>n+m.total,0), known, sessions: unique.size, links: links ?? [], now, cutoff };
    }

    function ExecutionInsights({ agents, links, observedAt }) {
      const [range,setRange]=React.useState('week'),[limit,setLimit]=React.useState(40);
      const data=React.useMemo(()=>executionInsightsData(agents,links,observedAt,range),[agents,links,observedAt,range]);
      const nf=n=>Number(n).toLocaleString(undefined,{maximumFractionDigits:0});
      const compact=n=>n>=1e9?(n/1e9).toFixed(2)+'B':n>=1e6?(n/1e6).toFixed(2)+'M':n>=1e3?(n/1e3).toFixed(1)+'K':nf(n);
      const panel={minWidth:0,border:'1px solid #64748b40',borderRadius:14,padding:14,background:'linear-gradient(145deg,#142139d9,#101b2be6)'};
      const rows=data.rows.slice(0,limit), min=rows.length?Math.max(data.cutoff,Math.min(...rows.map(r=>r.start))):data.now-3600000;
      const max=rows.length?Math.max(min+60000,...rows.map(r=>r.end??r.start)):data.now;
      const x=t=>170+Math.max(0,Math.min(1,(t-min)/(max-min)))*700, y=i=>54+i*42;
      const byGoal=new Map();rows.forEach((r,i)=>byGoal.set(r.a.goal,{...r,index:i}));
      const locate=a=>document.querySelector('[data-agents-child-id="'+CSS.escape(String(a.child_id))+'"]')?.scrollIntoView({block:'nearest',behavior:'smooth'});
      let ringOffset=0;
      const ring=data.models.filter(m=>m.total>0).map(m=>{const portion=m.total/data.total*100,offset=ringOffset;ringOffset+=portion;return h('circle',{key:m.key,cx:70,cy:70,r:52,fill:'none',stroke:m.color,strokeWidth:17,pathLength:100,strokeDasharray:portion+' '+(100-portion),strokeDashoffset:-offset,transform:'rotate(-90 70 70)'},h('title',null,m.key+': '+nf(m.total)+' tokens'));});
      const trendDays=data.days.slice(-31), peak=Math.max(1,...data.models.flatMap(m=>trendDays.map(day=>m.days.get(day)??0)));
      const trendX=i=>48+i*660/Math.max(1,trendDays.length-1);
      return h('section',{className:'dg-execution-insights',style:{...panel,marginTop:14},'aria-label':dgT('insights.title')},
        h('div',{style:{display:'flex',gap:10,flexWrap:'wrap',alignItems:'center',justifyContent:'space-between'}},h('strong',null,dgT('insights.title')),
          h('select',{'aria-label':dgT('insights.range'),value:range,onChange:e=>{setRange(e.target.value);setLimit(40);},style:{...S.btn,minHeight:32}},
            ...[['day','insights.day'],['week','insights.week'],['all','insights.all']].map(([value,key])=>h('option',{key:value,value},dgT(key))))),
        h('p',{style:{fontSize:12,color:'#afc1d9',lineHeight:1.6}},dgT('insights.coverage',{known:data.known,total:data.sessions})),
        h('div',{style:{...panel,maxHeight:430,overflow:'auto',overscrollBehavior:'contain',scrollbarGutter:'stable'},tabIndex:0,'aria-label':dgT('insights.timeline')},
          rows.length?h('svg',{viewBox:'0 0 910 '+(rows.length*42+74),style:{display:'block',width:'100%',minWidth:760},role:'img','aria-label':dgT('insights.timeline')},
            ...Array.from({length:5},(_,i)=>{const t=min+(max-min)*i/4;return h('g',{key:'axis'+i},h('line',{x1:x(t),x2:x(t),y1:36,y2:rows.length*42+45,stroke:'#94a3b81f'}),h('text',{x:x(t),y:20,textAnchor:'middle',fill:'#b6c7df',fontSize:10},new Date(t).toLocaleString(undefined,{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})));}),
            ...data.links.map((link,i)=>{const a=byGoal.get(link.from),b=byGoal.get(link.to);if(!a||!b)return null;const isEnd=['end','end_to_start'].includes(link.kind),sx=x(isEnd?(a.end??a.start):a.start),tx=x(b.start),sy=y(a.index),ty=y(b.index);return h('path',{key:'link'+i,d:'M'+sx+','+sy+' C'+(sx+24)+','+sy+' '+(tx-24)+','+ty+' '+tx+','+ty,fill:'none',stroke:['mid','realtime'].includes(link.kind)?'#a88bfa':'#8cb8d0',strokeWidth:1.4,strokeDasharray:['mid','realtime'].includes(link.kind)?'4 3':undefined,opacity:.7},h('title',null,link.from+' → '+link.to+' · '+link.kind));}),
            ...rows.map((r,i)=>{const color=r.ongoing?'#4ac989':r.a.result==='cancelled'?'#e8ae6d':'#429bff';return h('g',{key:String(r.a.child_id)+':'+r.a.attempt},
              h('text',{x:4,y:y(i)+4,fill:'#d8e5f4',fontSize:12},String(r.a.goal)+' · '+String(r.a.attempt)),
              h('line',{x1:170,x2:870,y1:y(i),y2:y(i),stroke:'#94a3b812'}),
              h('line',{x1:x(r.start),x2:x(r.end??r.start),y1:y(i),y2:y(i),stroke:color,strokeWidth:8,strokeLinecap:'round'}),
              h('circle',{cx:x(r.start),cy:y(i),r:5,fill:color,tabIndex:0,role:'button','aria-label':dgT('insights.locate')+' '+r.a.goal,onClick:()=>locate(r.a),onKeyDown:e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();locate(r.a);}}},h('title',null,String(r.a.goal)+' · '+new Date(r.start).toLocaleString()+' → '+(r.end?new Date(r.end).toLocaleString():dgT('insights.noEnd')))),
              h('text',{x:884,y:y(i)+4,fill:color,fontSize:11},r.ongoing?'●':['cancelled','failed','failure'].includes(r.a.result)?'×':r.end?'■':'?'));})):
            h('p',{style:{color:'#afc1d9',fontSize:12}},dgT('insights.noTimeline'))),
        h('p',{style:{fontSize:12,color:'#afc1d9'}},dgT('insights.legend')),
        data.rows.length>limit?h('button',{style:S.btn,onClick:()=>setLimit(n=>n+40)},dgT('insights.more',{n:data.rows.length-limit})):null,
        h('div',{style:{display:'flex',flexWrap:'wrap',gap:14,marginTop:14}},
          h('div',{style:{...panel,flex:'1 1 300px'}},h('strong',null,dgT('insights.trend')),
            trendDays.length?h('svg',{viewBox:'0 0 750 230',style:{width:'100%',display:'block'},role:'img','aria-label':dgT('insights.trend')},
              ...[0,.5,1].map(f=>h('g',{key:f},h('line',{x1:48,x2:710,y1:180-f*140,y2:180-f*140,stroke:'#94a3b824',strokeDasharray:'3 5'}),h('text',{x:40,y:184-f*140,textAnchor:'end',fill:'#a8bdd6',fontSize:11},compact(peak*f)))),
              ...data.models.map(m=>h('polyline',{key:m.key,points:trendDays.map((day,i)=>trendX(i)+','+(180-(m.days.get(day)??0)/peak*140)).join(' '),fill:'none',stroke:m.color,strokeWidth:2.5},h('title',null,m.key))),
              ...trendDays.map((day,i)=>i===0||i===trendDays.length-1||i%Math.ceil(trendDays.length/5)===0?h('text',{key:day,x:trendX(i),y:210,textAnchor:'middle',fill:'#a8bdd6',fontSize:11},day.slice(5)):null)):
              h('p',{style:{color:'#afc1d9'}},dgT('insights.noUsage'))),
          h('div',{style:{...panel,flex:'1 1 300px'}},h('strong',null,dgT('insights.distribution')),
            h('div',{style:{display:'flex',alignItems:'center',gap:14,flexWrap:'wrap',marginTop:12}},
              h('svg',{viewBox:'0 0 140 140',style:{width:180,maxWidth:'100%',flex:'0 0 180px'},role:'img','aria-label':dgT('insights.distribution')},h('circle',{cx:70,cy:70,r:52,fill:'none',stroke:'#33445b',strokeWidth:17}),...ring,h('text',{x:70,y:69,textAnchor:'middle',fill:'#e3edfc',fontSize:17,fontWeight:700},data.known?compact(data.total):'—'),h('text',{x:70,y:86,textAnchor:'middle',fill:'#a8bdd6',fontSize:10},'tokens')),
              h('div',{style:{flex:'1 1 160px',minWidth:0}},...data.models.map(m=>h('div',{key:m.key,style:{padding:'8px 0',borderBottom:'1px solid #94a3b81a',fontSize:12}},h('div',{style:{display:'flex',gap:8,alignItems:'center'}},h('span',{style:{width:9,height:9,borderRadius:3,background:m.color,flexShrink:0}}),h('span',{style:{overflowWrap:'anywhere',flex:1}},m.key),h('span',null,data.total?(m.total/data.total*100).toFixed(1)+'%':'—')),h('div',{style:{color:'#a8bdd6',paddingLeft:17,marginTop:4}},nf(m.total)+' tokens'))))))),
        h('p',{style:{fontSize:11,color:'#a8bdd6'}},dgT('insights.usageNote')));
    }
