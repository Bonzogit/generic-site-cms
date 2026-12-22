/* Generic site runtime: visit tracking + WhatsApp / cookie notice + inquiry form wiring.
 * Injected by the backend builder into every page; decoupled from template markup
 * (form fields are mapped through data-field-* attributes on form[data-lead-form]).
 * No site name, domain or template-specific string lives here.
 */
(function () {
  'use strict';
  var API = '/api';
  function apiBase() { return (window.__SITE_API || '').replace(/\/+$/, '') + API; }
  var LANG = (document.documentElement.getAttribute('lang') || 'en').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en';
  var T = {
    zh: {
      wa: '您好，我想了解更多产品与服务信息。',
      cookieTitle: 'Cookie 使用说明',
      cookieText: '我们使用 Cookie 以改善浏览体验与网站分析，继续浏览即表示同意。',
      cookieOk: '我知道了',
      fillIn: '请填写：',
      enterValid: '请输入有效的',
      name: '姓名', email: '邮箱', message: '需求内容', emailAddr: '邮箱地址',
      sending: '发送中…',
      sent: '感谢您的留言，我们已收到，将在 2 个工作日内回复您。',
      empty: '暂无内容',
      more: '了解更多',
      fail: '提交失败，请重试或直接通过邮箱联系我们。',
      netFail: '网络异常，请重试或直接通过邮箱联系我们。'
    },
    en: {
      wa: 'Hello, I would like to know more about your products and services.',
      cookieTitle: 'Cookie notice',
      cookieText: 'We use cookies to improve your browsing experience and analyse site traffic. By continuing you agree to their use.',
      cookieOk: 'Got it',
      fillIn: 'Please fill in: ',
      enterValid: 'Please enter a valid ',
      name: 'Name', email: 'Email', message: 'Message', emailAddr: 'email address',
      sending: 'Sending…',
      sent: 'Thank you — we have received your message and will get back to you within two business days.',
      empty: 'Nothing here yet.',
      more: 'View details',
      fail: 'Submit failed, please try again or email us directly.',
      netFail: 'Network error, please try again or email us directly.'
    }
  }[LANG];

  // 1) visit tracking (channel / source attribution)
  try {
    if (!/\/api\//.test(location.pathname)) {
      var ref = document.referrer || '';
      var refHost = '';
      try { refHost = ref ? new URL(ref).hostname.toLowerCase().replace(/^www\./, '') : ''; } catch (e) {}
      var ownHost = location.hostname.toLowerCase().replace(/^www\./, '');
      var q = new URLSearchParams(location.search || '');
      var utmSource = (q.get('utm_source') || '').trim().toLowerCase();
      var utmMedium = (q.get('utm_medium') || '').trim().toLowerCase();
      var utmCampaign = (q.get('utm_campaign') || '').trim();
      function classify(h, us, um) {
        if (us) {
          if (/cpc|ppc|paid|ads|adwords|sem|display/.test(um)) return { channel: 'ads', source: us + (utmCampaign ? '/' + utmCampaign : '') };
          if (/email|newsletter|edm/.test(um)) return { channel: 'email', source: us };
          if (/google|bing|baidu|sogou|so\.com|yandex|duckduckgo/.test(us)) return { channel: 'search', source: us };
          if (/chatgpt|openai|perplexity|claude|anthropic|doubao|deepseek|gemini|kimi|yiyan|tongyi/.test(us)) return { channel: 'ai', source: us };
          if (/facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube|pinterest|whatsapp|wechat|weixin|weibo|xiaohongshu/.test(us)) return { channel: 'social', source: us };
          return { channel: 'campaign', source: us + (utmCampaign ? '/' + utmCampaign : '') };
        }
        if (!h || h === ownHost) return null;
        if (/google|bing|baidu|sogou|so\.com|yandex|duckduckgo|sm\.cn/.test(h)) return { channel: 'search', source: h };
        if (/chatgpt|openai|perplexity|claude|anthropic|doubao|deepseek|gemini|kimi|yiyan|tongyi/.test(h)) return { channel: 'ai', source: h };
        if (/facebook|instagram|linkedin|twitter|x\.com|tiktok|youtube|pinterest|whatsapp|weixin|weibo|xiaohongshu/.test(h)) return { channel: 'social', source: h };
        return { channel: 'referral', source: h };
      }
      var touch = null;
      try { touch = JSON.parse(sessionStorage.getItem('site_touch') || 'null'); } catch (e) {}
      var cur = classify(refHost, utmSource, utmMedium);
      if (cur) { touch = cur; try { sessionStorage.setItem('site_touch', JSON.stringify(touch)); } catch (e) {} }
      var use = touch || { channel: 'direct', source: '' };
      // 预览目录（/preview/、/preview-xxx/）等前缀不计入统计路径
      var trackPath = location.pathname;
      if (/^\/preview(\/|$)/i.test(trackPath)) {
        trackPath = trackPath.replace(/^\/preview\/+/i, '/');
        if (trackPath === '/preview' || trackPath === '') trackPath = '/';
      }
      try { if (window.__SITE_BASE && trackPath.indexOf(window.__SITE_BASE) === 0) trackPath = trackPath.slice(window.__SITE_BASE.length) || '/'; } catch (e) {}
      var payload = JSON.stringify({ path: trackPath, referrer: ref, channel: use.channel, source: use.source, utm_source: utmSource, utm_medium: utmMedium, utm_campaign: utmCampaign });
      fetch(apiBase() + '/track', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: payload, keepalive: true }).catch(function () {});
    }
  } catch (e) {}

  // 2) floating widgets + cookie notice (driven by /api/site-config)
  function renderWidgets(cfg) {
    if (!cfg) return;
    if (cfg.whatsapp_enabled && cfg.whatsapp_number) {
      var num = String(cfg.whatsapp_number).replace(/[^\d]/g, '');
      if (num) {
        var a = document.createElement('a');
        a.href = 'https://wa.me/' + num + '?text=' + encodeURIComponent(T.wa);
        a.target = '_blank'; a.rel = 'noopener';
        a.setAttribute('aria-label', 'WhatsApp');
        a.style.cssText = 'position:fixed;right:22px;bottom:92px;z-index:9990;width:52px;height:52px;border-radius:50%;background:#25d366;box-shadow:0 6px 20px rgba(0,0,0,.2);display:flex;align-items:center;justify-content:center;text-decoration:none';
        a.innerHTML = '<svg width="28" height="28" viewBox="0 0 32 32" fill="#fff"><path d="M16 3C9.4 3 4 8.4 4 15c0 2.1.6 4.1 1.6 5.9L4 29l8.3-1.6c1.7.9 3.6 1.4 5.7 1.4 6.6 0 12-5.4 12-12S22.6 3 16 3zm0 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-4.9 1 1-4.7-.3-.5c-1-1.6-1.5-3.4-1.5-5 0-5.5 4.5-10 10-10s10 4.5 10 10-4.4 10.8-9.9 10.8zm5.5-7.4c-.3-.2-1.8-.9-2-1-.3-.1-.5-.2-.7.2-.2.3-.8 1-1 1.2-.2.2-.4.2-.7.1-.3-.2-1.3-.5-2.5-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.7l.5-.6c.2-.2.2-.3.3-.5.1-.2 0-.4 0-.6-.1-.2-.7-1.7-1-2.3-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.3-1.2 1.1-1.2 2.8s1.2 3.2 1.4 3.4c.2.2 2.4 3.7 5.9 5.2.8.4 1.5.6 2 .7.8.3 1.6.2 2.2.1.7-.1 1.8-.8 2.1-1.5.3-.7.3-1.4.2-1.5-.1-.2-.3-.3-.6-.4z"/></svg>';
        document.body.appendChild(a);
      }
    }
    if (cfg.cookie_notice_enabled) {
      var key = 'site_cookie_ok';
      var ok = false;
      try { ok = localStorage.getItem(key) === '1'; } catch (e) {}
      if (!ok) {
        var narrow = (window.innerWidth || 1200) < 720;
        var bar = document.createElement('div');
        bar.style.cssText = 'position:fixed;z-index:99995;background:#ffffff;color:#1f2430;border:1px solid #e5e7eb;border-radius:14px;padding:16px 18px;display:flex;align-items:center;gap:16px;flex-wrap:wrap;font-size:14px;line-height:1.7;box-shadow:0 12px 40px rgba(15,23,42,.18);max-width:min(620px,calc(100vw - 24px));font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;'
          + (narrow ? 'left:12px;right:12px;bottom:88px;' : 'left:24px;bottom:24px;');
        var sp = document.createElement('div');
        sp.style.cssText = 'flex:1;min-width:220px';
        var b1 = document.createElement('b');
        b1.style.cssText = 'display:block;color:#111827;font-size:14.5px;margin-bottom:2px;font-weight:700';
        b1.textContent = T.cookieTitle;
        var p1 = document.createElement('span');
        p1.style.cssText = 'display:block;color:#4b5563;font-size:13.5px';
        p1.textContent = cfg.cookie_notice_text || T.cookieText;
        sp.appendChild(b1); sp.appendChild(p1);
        var btn = document.createElement('button');
        btn.type = 'button'; btn.textContent = T.cookieOk;
        btn.style.cssText = 'background:#1f2937;color:#fff;border:0;border-radius:999px;padding:10px 22px;font-size:13.5px;font-weight:600;cursor:pointer;flex:none;white-space:nowrap';
        btn.onclick = function () { try { localStorage.setItem(key, '1'); } catch (e) {} bar.remove(); };
        bar.appendChild(sp); bar.appendChild(btn);
        document.body.appendChild(bar);
      }
    }
  }
  function getSiteConfig() {
    var u = apiBase() + '/site-config';
    return fetch(u).then(function (r) { if (!r.ok) throw new Error('http'); return r.json(); })
      .catch(function () { return (window.__SITE_API ? fetch(window.__SITE_API.replace(/\/+$/, '') + '/site-config.json') : Promise.reject(new Error('no api'))).then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return fetch('/site-config.json').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; }); }); });
  }
  try { getSiteConfig().then(renderWidgets).catch(function () {}); } catch (e) {}

  // 3) generic inquiry forms: form[data-lead-form]
  document.querySelectorAll('form[data-lead-form]').forEach(function (form) {
    var map = {
      name: form.getAttribute('data-field-name') || 'name',
      email: form.getAttribute('data-field-email') || 'email',
      phone: form.getAttribute('data-field-phone') || '',
      message: form.getAttribute('data-field-message') || 'message'
    };
    var note = form.querySelector('.contact__status');
    if (note) note.style.cssText = 'font-size:14px;line-height:1.6;margin-top:10px;color:#6b7280';
    function fieldEl(key) {
      var n = map[key]; if (!n) return null;
      return form.elements[n] || form.querySelector('[name="' + n + '"]');
    }
    function fieldVal(key) { var el = fieldEl(key); return el ? String(el.value || '').trim() : ''; }
    function mark(key, bad) {
      var el = fieldEl(key); if (!el) return;
      var lb = el.closest ? el.closest('label') : null;
      if (lb) lb.style.color = bad ? '#dc2626' : '';
      el.style.borderColor = bad ? '#dc2626' : '';
    }
    function say(state, msg) {
      if (!note) {
        note = document.createElement('div'); note.className = 'contact__status';
        note.style.cssText = 'font-size:14px;line-height:1.6;margin-top:10px';
        form.appendChild(note);
      }
      note.textContent = msg;
      note.style.color = state === 'error' ? '#dc2626' : (state === 'sent' ? '#15803d' : '#6b7280');
      note.setAttribute('data-state', state);
    }
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      ['name', 'email', 'phone', 'message'].forEach(function (k) { mark(k, false); });
      var name = fieldVal('name'), email = fieldVal('email'), phone = fieldVal('phone'), msg = fieldVal('message');
      var okEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      var okPhone = phone ? /^[+\w][\w\s()+.-]{4,59}$/.test(phone) : false;
      var missing = [], bad = [];
      if (!name) { missing.push(T.name); mark('name', true); }
      if (!email && !phone) { missing.push(T.email); mark('email', true); }
      else if (email && !okEmail && !okPhone) { bad.push(T.emailAddr); mark('email', true); }
      if (!msg) { missing.push(T.message); mark('message', true); }
      if (missing.length || bad.length) {
        var parts = [];
        if (missing.length) parts.push(T.fillIn + missing.join(LANG === 'zh' ? '、' : ', '));
        if (bad.length) parts.push(T.enterValid + bad.join(LANG === 'zh' ? '、' : ', '));
        say('error', parts.join(LANG === 'zh' ? '；' : ' · '));
        return;
      }
      var hp = form.elements['hp'] || form.querySelector('[name="hp"]');
      var payload = {
        name: name, email: okEmail ? email : '', phone: phone, message: msg,
        company: fieldVal('company'), topic: fieldVal('topic'),
        website: fieldVal('website'),
        product_id: parseInt(fieldVal('product_id'), 10) || 0,
        product_name: fieldVal('product_name'), quantity: fieldVal('quantity'),
        target_country: fieldVal('target_country'), budget: fieldVal('budget'),
        moq_ok: fieldVal('moq_ok'), inquiry_type: fieldVal('inquiry_type'),
        hp: hp ? hp.value : '', source_page: location.pathname, _t: Date.now(),
        gos_channel: 'site_form'
      };
      say('sending', T.sending);
      var btn = form.querySelector('button[type=submit], button:not([type])');
      if (btn) btn.disabled = true;
      try {
        var r = await fetch(apiBase() + '/inquiry', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(payload) });
        var j = await r.json().catch(function () { return {}; });
        if (r.ok && j && j.ok) {
          say('sent', T.sent);
          form.reset();
        } else {
          say('error', (j && j.error) || T.fail);
        }
      } catch (e) {
        say('error', T.netFail);
      } finally { if (btn) btn.disabled = false; }
    });
  });

  // 4) dynamic collection renderer: [data-site-render] containers pull the latest content from the backend
  var RENDER = {
    products: '/api/public/products', customers: '/api/public/customers', faqs: '/api/public/faqs', articles: '/api/public/articles',
    categories: '/api/public/product-categories'
  };
  // when rendered from a built static site whose origin has no Node backend, fall back to the baked /html/*.json snapshots
  function toCtx(url) {
    if (/^https?:\/\//.test(url)) return url;
    if (url.indexOf('/api/') === 0) return '..' + url;
    if (url.indexOf('/') === 0) return '../..' + url;
    return url;
  }
  function renderUrl(path) { return (window.__SITE_API ? (window.__SITE_API.replace(/\/+$/, '') + path) : toCtx(path)); }
  function el(tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; }
  function txt(v) { return String(v == null ? '' : v); }
  function esc(s) { return txt(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function list(v) { return txt(v).split(/[\n,]+/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function prodUrl(p, base) { return (base || '') + 'product-' + encodeURIComponent(p.slug || '') + '.html'; }
  function postUrl(a, base) { return (base || '') + 'post-' + encodeURIComponent(a.slug || '') + '.html'; }
  function renderProducts(rows, host, opt) {
    rows = rows.filter(function (r) { return txt(r.status || 'published') !== 'draft'; });
    if (opt.recommend) rows = rows.filter(function (r) { return Number(r.recommend) === 1; });
    if (opt.category) rows = rows.filter(function (r) { return txt(r.category) === opt.category; });
    if (!rows.length) { host.style.display = 'none'; return; }
    rows.forEach(function (p) {
      var a = el('a', 'site-product-card'); a.href = prodUrl(p, opt.base);
      if (p.image) { var im = el('img'); im.src = p.image; im.alt = txt(p.name); im.loading = 'lazy'; a.appendChild(im); }
      var h = el('h3'); h.textContent = txt(p.name); a.appendChild(h);
      if (p.model || p.sku) { var mo = el('div', 'site-product-model'); mo.textContent = [p.model, p.sku].filter(Boolean).join(' · '); a.appendChild(mo); }
      if (p.summary) { var sm = el('p'); sm.textContent = txt(p.summary).slice(0, 160); a.appendChild(sm); }
      if (p.moq) { var mq = el('div', 'site-product-moq'); mq.textContent = 'MOQ: ' + txt(p.moq); a.appendChild(mq); }
      a.appendChild(document.createTextNode(''));
      host.appendChild(a);
    });
  }
  function renderFaqs(rows, host, opt) {
    rows = rows.filter(function (r) { return r.enabled === undefined || Number(r.enabled) !== 0; });
    if (!rows.length) { host.style.display = 'none'; return; }
    rows.forEach(function (f) {
      var d = el('details', 'site-faq-item'); var s = el('summary'); s.textContent = txt(f.question); d.appendChild(s);
      var a = el('div', 'site-faq-a'); a.textContent = txt(f.answer); d.appendChild(a); host.appendChild(d);
    });
  }
  function renderArticles(rows, host, opt) {
    rows = rows.filter(function (r) { return txt(r.status) === 'published'; });
    if (!rows.length) { host.style.display = 'none'; return; }
    rows.forEach(function (p) {
      var a = el('a', 'site-post-card'); a.href = postUrl(p, opt.base);
      if (p.cover_image) { var im = el('img'); im.src = p.cover_image; im.alt = txt(p.title); im.loading = 'lazy'; a.appendChild(im); }
      var h = el('h3'); h.textContent = txt(p.title); a.appendChild(h);
      if (p.excerpt) { var s = el('p'); s.textContent = txt(p.excerpt).slice(0, 160); a.appendChild(s); }
      host.appendChild(a);
    });
  }
  function renderCustomers(rows, host, opt) {
    rows = rows.filter(function (r) { return txt(r.status || 'published') !== 'draft'; });
    if (!rows.length) { host.style.display = 'none'; return; }
    rows.forEach(function (c) {
      var d = el('div', 'site-customer-card');
      if (c.logo) { var im = el('img'); im.src = c.logo; im.alt = txt(c.name); d.appendChild(im); }
      var h = el('h3'); h.textContent = txt(c.name); d.appendChild(h);
      if (c.industry || c.region) { var t = el('div', 'site-customer-meta'); t.textContent = [c.industry, c.region].filter(Boolean).join(' · '); d.appendChild(t); }
      if (c.case_summary) { var p = el('p'); p.textContent = txt(c.case_summary).slice(0, 160); d.appendChild(p); }
      host.appendChild(d);
    });
  }
  function renderSocials(cfg, host, opt) {
    var list_ = (cfg && cfg.socials) || [];
    if (opt.group) list_ = list_.filter(function (x) { return x.group === opt.group; });
    if (!list_.length) { host.style.display = 'none'; return; }
    list_.forEach(function (x) {
      var a = el('a', 'site-social-link'); a.target = '_blank'; a.rel = 'noopener';
      var isUrl = /^https?:\/\//i.test(x.value || '');
      a.href = isUrl ? x.value : ('#' + encodeURIComponent(x.platform || 'social'));
      if (!isUrl) { a.removeAttribute('target'); }
      a.textContent = x.label || x.platform;
      a.title = x.label + (isUrl ? '' : '：' + x.value);
      host.appendChild(a);
    });
  }
  function renderCategories(rows, host, opt) {
    if (!rows.length) { host.style.display = 'none'; return; }
    rows.forEach(function (c) {
      var a = el('a', 'site-category-card');
      a.href = (opt.base || '') + 'product-category-' + encodeURIComponent(c.slug || '') + '.html';
      a.textContent = txt(c.name);
      host.appendChild(a);
    });
  }
  function runRenders() {
    var els = document.querySelectorAll('[data-site-render]');
    if (!els.length) return;
    getSiteConfig().then(function (cfg) {
      cfg = cfg || {};
      els.forEach(function (host) {
        var type = host.getAttribute('data-site-render');
        var opt = { base: host.getAttribute('data-site-base') || '', category: host.getAttribute('data-site-cat') || '', recommend: host.getAttribute('data-site-recommend') === '1', group: host.getAttribute('data-site-group') || '', limit: parseInt(host.getAttribute('data-site-limit'), 10) || 0 };
        if (type === 'socials') { renderSocials(cfg, host, opt); return; }
        if (type === 'product-detail') {
          var slugv = opt.category || new URLSearchParams(location.search).get('slug') || '';
          fetch(apiBase() + '/render/product-detail?slug=' + encodeURIComponent(slugv)).then(function (r) { if (!r.ok) throw new Error('x'); return r.json(); }).then(function (d) { if (d && d.html) host.innerHTML = d.html; })
            .catch(function () { return fetch(toCtx('/html/product-' + encodeURIComponent(slugv) + '.html')).then(function (r) { return r.text(); }).then(function (t) { if (t) host.innerHTML = t; }).catch(function () {}); });
          return;
        }
        var src = RENDER[type];
        if (!src) return;
        var _q = [];
        if (opt.category) _q.push('category=' + encodeURIComponent(opt.category));
        if (opt.limit > 0) _q.push('limit=' + opt.limit);
        if (opt.recommend) _q.push('recommend=1');
        fetch(renderUrl(src + (_q.length ? ('?' + _q.join('&')) : '')))
          .then(function (r) {
            if (r && r.ok) return r.json();
            if (r && typeof r.text === 'function') return r.text().then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } });
            return null;
          })
          .then(function (d) {
            if (d && d.items) return d;
            return fetch(toCtx('/html/' + type + '.json')).then(function (r2) { return r2.ok ? r2.json() : { items: [] }; });
          })
          .then(function (d) {
            var rows = (d && d.items) || [];
            if (opt.category && type !== 'products') rows = rows.filter(function (r) { return txt(r.category) === opt.category; });
            if (opt.limit > 0) rows = rows.slice(0, opt.limit);
            if (!rows.length) { host.style.display = 'none'; return; }
            if (type === 'products') renderProducts(rows, host, opt);
            else if (type === 'faqs') renderFaqs(rows, host, opt);
            else if (type === 'articles') renderArticles(rows, host, opt);
            else if (type === 'customers') renderCustomers(rows, host, opt);
            else if (type === 'categories') renderCategories(rows, host, opt);
          })
          .catch(function () {});
      });
    }).catch(function () {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', runRenders); else runRenders();

  // 5) product detail page: [data-site-product] = slug -> render detail from /api/render/product-detail
  document.querySelectorAll('[data-site-product]').forEach(function (host) {
    var slug = host.getAttribute('data-site-product') || '';
    if (!slug) return;
    fetch(apiBase() + '/render/product-detail?slug=' + encodeURIComponent(slug)).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.html) host.innerHTML = d.html;
    }).catch(function () {});
  });
})();
