    // A narrow connection budget for observed background JSON pollers. Other traffic is untouched.
    function installGraphBackgroundBudget(target) {
      if (!target?.fetch || !target.location?.href) return () => {};
      const slot = Symbol.for('dsh.graph.background-budget');
      if (target[slot]) { target[slot].users++; return () => target[slot]?.release(); }
      const original = target.fetch, pending = new Map(), queue = [];
      const paths = new Set(['/dsh-whale/wait.json', '/dsh-whale/last-turn.json', '/dsh-purge/rewind', '/api/dsh-cua-pre/state', '/api/skin-center/v2/active', '/wallpaper-engine/now-playing', '/wallpaper-engine/audio-spectrum']);
      let active = 0, disposed = false;
      const state = { users: 1, active: 0, queued: 0, coalesced: 0, release: null };
      const update = () => { state.active = active; state.queued = queue.filter(e => !e.done).length; };
      const pump = () => {
        while (!disposed && active < 2 && queue.length) {
          const entry = queue.shift(); if (entry.done) continue;
          entry.started = true; active++; update();
          Promise.resolve().then(() => original.call(target, entry.input, { ...entry.init, signal: entry.controller.signal, priority: entry.init?.priority ?? 'low' }))
            // These allowlisted endpoints return finite JSON. Headers alone do not
            // release the transport: retain the slot and cancellation until the
            // body completes, while preserving an unread response for subscribers.
            .then(async response => { await response.clone().arrayBuffer(); return response; })
            .then(response => entry.finish(null, response), error => entry.finish(error));
        }
        update();
      };
      const wrapped = function(input, init = {}) {
        if (disposed) return original.call(target, input, init);
        let url, method, key;
        try {
          url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, target.location.href);
          method = String(init.method ?? input?.method ?? 'GET').toUpperCase();
          if (method !== 'GET' || url.origin !== new URL(target.location.href).origin || !paths.has(url.pathname)) return original.call(target, input, init);
          const headers = new Headers(init.headers ?? input?.headers);
          key = JSON.stringify([url.href, [...headers], init.credentials ?? input?.credentials ?? 'same-origin', init.mode ?? input?.mode, init.cache ?? input?.cache, init.redirect ?? input?.redirect]);
        } catch { return original.call(target, input, init); }
        const signal = init.signal ?? input?.signal;
        if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        let entry = pending.get(key);
        if (!entry) {
          entry = { input, init, controller: new AbortController(), clients: new Set(), started: false, done: false, finish: null, timer: null };
          const own = entry;
          own.finish = (error, response) => {
            if (own.done) return; own.done = true; clearTimeout(own.timer);
            if (pending.get(key) === own) pending.delete(key);
            if (own.started) active--;
            for (const client of own.clients) {
              client.signal?.removeEventListener('abort', client.abort);
              if (error) client.reject(error);
              else { try { client.resolve(response.clone()); } catch (e) { client.reject(e); } }
            }
            own.clients.clear(); pump();
          };
          own.timer = setTimeout(() => { own.controller.abort(); own.finish(new DOMException('Background poll timed out', 'TimeoutError')); }, 8000);
          pending.set(key, own); queue.push(own);
        } else state.coalesced++;
        const own = entry;
        const result = new Promise((resolve, reject) => {
          const client = { resolve, reject, signal, abort: null };
          client.abort = () => {
            if (!own.clients.delete(client)) return;
            signal?.removeEventListener('abort', client.abort);
            reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
            if (!own.clients.size) { own.controller.abort(); own.finish(new DOMException('Aborted', 'AbortError')); }
          };
          own.clients.add(client); signal?.addEventListener('abort', client.abort, { once: true });
        });
        pump(); return result;
      };
      state.release = () => {
        if (--state.users > 0) return;
        disposed = true;
        if (target.fetch === wrapped) target.fetch = original;
        for (const entry of pending.values()) { entry.controller.abort(); entry.finish(new DOMException('Disposed', 'AbortError')); }
        queue.length = 0; update(); delete target[slot];
      };
      target[slot] = state; target.fetch = wrapped;
      return state.release;
    }
