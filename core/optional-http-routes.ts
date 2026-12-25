/** Tie optional HTTP routes to service lifetime, including delayed startup/replacement. */
export function registerOptionalHttpRoutes(ctx: any, routes: () => any[]) {
  let stopped=false, timer: ReturnType<typeof setTimeout>|undefined, release: (()=>void)|undefined;
  const install=(server:any)=>{
    if(stopped||!server)return ()=>{};
    const disposers: (()=>void)[]=[];let closed=false;
    const close=()=>{if(closed)return;closed=true;for(const d of disposers.reverse())try{d()}catch{}};
    try{for(const route of routes()){const d=server.register(route);if(typeof d==='function')disposers.push(d)}}catch(error){close();throw error}
    return close;
  };
  if(typeof ctx.inject==='function'){
    const d=ctx.inject(['webServer'],(host:any)=>host.effect(()=>install(host.get?.('webServer')??host.webServer)));
    if(typeof d==='function')release=d;
    else if(d&&typeof d.dispose==='function')release=()=>d.dispose();
  }else{
    const poll=()=>{if(stopped)return;const server=ctx.get?.('webServer');if(server){release=install(server);return}timer=setTimeout(poll,500);timer.unref?.()};
    poll();
  }
  return ()=>{stopped=true;if(timer)clearTimeout(timer);release?.()};
}
