/* 通用站点运行时：访问统计 + WhatsApp / Cookie 提示 + 通用询盘表单接入
 * 由通用建站后台按模板注入到所有页面，与具体模板结构解耦（字段通过 data-* 映射）。
 */
(function () {
  'use strict';
  var API = '/api';

  // 1) 访问统计
  try {
    if (location.pathname.indexOf('/ops-') !== 0 && !/\/api\//.test(location.pathname)) {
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
      try { touch = JSON.parse(sessionStorage.getItem('jw_touch') || 'null'); } catch (e) {}
      var cur = classify(refHost, utmSource, utmMedium);
      if (cur) { touch = cur; try { sessionStorage.setItem('jw_touch', JSON.stringify(touch)); } catch (e) {} }
      var use = touch || { channel: 'direct', source: '' };
      var payload = JSON.stringify({ path: location.pathname, referrer: ref, channel: use.channel, source: use.source, utm_source: utmSource, utm_medium: utmMedium, utm_campaign: utmCampaign });
      fetch(API + '/track', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: payload, keepalive: true }).catch(function () {});
    }
  } catch (e) {}

  // 2) 挂件与 Cookie 提示
  function renderWidgets(cfg) {
    if (!cfg) return;
    if (cfg.whatsapp_enabled && cfg.whatsapp_number) {
      var num = String(cfg.whatsapp_number).replace(/[^\d]/g, '');
      if (num) {
        var a = document.createElement('a');
        a.href = 'https://wa.me/' + num + '?text=' + encodeURIComponent('Hello, I would like to know more about your services.');
        a.target = '_blank'; a.rel = 'noopener';
        a.setAttribute('aria-label', 'WhatsApp');
        a.style.cssText = 'position:fixed;right:22px;bottom:92px;z-index:9990;width:52px;height:52px;border-radius:50%;background:#25d366;box-shadow:0 6px 20px rgba(0,0,0,.2);display:flex;align-items:center;justify-content:center;text-decoration:none';
        a.innerHTML = '<svg width="28" height="28" viewBox="0 0 32 32" fill="#fff"><path d="M16 3C9.4 3 4 8.4 4 15c0 2.1.6 4.1 1.6 5.9L4 29l8.3-1.6c1.7.9 3.6 1.4 5.7 1.4 6.6 0 12-5.4 12-12S22.6 3 16 3zm0 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-4.9 1 1-4.7-.3-.5c-1-1.6-1.5-3.4-1.5-5 0-5.5 4.5-10 10-10s10 4.5 10 10-4.4 10.8-9.9 10.8zm5.5-7.4c-.3-.2-1.8-.9-2-1-.3-.1-.5-.2-.7.2-.2.3-.8 1-1 1.2-.2.2-.4.2-.7.1-.3-.2-1.3-.5-2.5-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.7l.5-.6c.2-.2.2-.3.3-.5.1-.2 0-.4 0-.6-.1-.2-.7-1.7-1-2.3-.3-.6-.5-.5-.7-.5h-.6c-.2 0-.6.1-.9.4-.3.3-1.2 1.1-1.2 2.8s1.2 3.2 1.4 3.4c.2.2 2.4 3.7 5.9 5.2.8.4 1.5.6 2 .7.8.3 1.6.2 2.2.1.7-.1 1.8-.8 2.1-1.5.3-.7.3-1.4.2-1.5-.1-.2-.3-.3-.6-.4z"/></svg>';
        document.body.appendChild(a);
      }
    }
    if (cfg.cookie_notice_enabled) {
      var key = 'jw_cookie_ok';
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
        b1.textContent = 'Cookie 使用说明';
        var p1 = document.createElement('span');
        p1.style.cssText = 'display:block;color:#4b5563;font-size:13.5px';
        p1.textContent = cfg.cookie_notice_text || '我们使用 Cookie 以改善浏览体验与网站分析，继续浏览即表示同意。';
        sp.appendChild(b1); sp.appendChild(p1);
        var btn = document.createElement('button');
        btn.type = 'button'; btn.textContent = '我知道了';
        btn.style.cssText = 'background:#1f2937;color:#fff;border:0;border-radius:999px;padding:10px 22px;font-size:13.5px;font-weight:600;cursor:pointer;flex:none;white-space:nowrap';
        btn.onclick = function () { try { localStorage.setItem(key, '1'); } catch (e) {} bar.remove(); };
        bar.appendChild(sp); bar.appendChild(btn);
        document.body.appendChild(bar);
      }
    }
  }
  try { fetch(API + '/site-config').then(function (r) { return r.json(); }).then(renderWidgets).catch(function () {}); } catch (e) {}

  // 3) 通用询盘表单
  document.querySelectorAll('form[data-lead-form]').forEach(function (form) {
    var map = {
      name: form.getAttribute('data-field-name') || 'name',
      email: form.getAttribute('data-field-email') || 'email',
      phone: form.getAttribute('data-field-phone') || '',
      message: form.getAttribute('data-field-message') || 'message'
    };
    var note = form.querySelector('.contact__status');
    if (note) note.style.cssText = 'font-size:14px;line-height:1.6;margin-top:10px;color:#6b7280';
    function fieldVal(key) { var n = map[key]; if (!n) return ''; var el = form.elements[n] || form.querySelector('[name="' + n + '"]'); return el ? String(el.value || '').trim() : ''; }
    function mark(key, bad) { var n = map[key]; if (!n) return; var el = form.elements[n] || form.querySelector('[name="' + n + '"]'); if (!el) return; var lb = el.closest ? el.closest('label') : null; if (lb) { lb.style.color = bad ? '#dc2626' : ''; } el.style.borderColor = bad ? '#dc2626' : ''; }
    function say(state, msg) {
      if (!note) { note = document.createElement('div'); note.className = 'contact__status'; note.style.cssText = 'font-size:14px;line-height:1.6;margin-top:10px'; form.appendChild(note); }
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
      if (!name) { missing.push('Name'); mark('name', true); }
      if (!email && !phone) { missing.push('Email'); mark('email', true); }
      else if (email && !okEmail && !okPhone) { bad.push('valid email address'); mark('email', true); }
      if (!msg) { missing.push('Message'); mark('message', true); }
      if (missing.length || bad.length) {
        var parts = [];
        if (missing.length) parts.push('Please fill in: ' + missing.join(', '));
        if (bad.length) parts.push('Please enter a ' + bad.join(', '));
        say('error', parts.join(' · '));
        return;
      }
      var hp = form.elements['hp'] || form.querySelector('[name="hp"]');
      var payload = { name: name, email: okEmail ? email : '', phone: phone, message: msg, company: fieldVal('company'), topic: fieldVal('topic'), hp: hp ? hp.value : '', source_page: location.href, gos_channel: 'site_form' };
      say('sending', 'Sending…');
      var btn = form.querySelector('button[type=submit], button:not([type])');
      if (btn) { btn.disabled = true; }
      try {
        var r = await fetch(API + '/inquiry', { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, body: JSON.stringify(payload) });
        var j = await r.json().catch(function () { return {}; });
        if (r.ok && j && j.ok) {
          say('sent', 'Thank you — we have received your message and will get back to you within two business days.');
          form.reset();
        } else {
          say('error', (j && j.error) || 'Submit failed, please try again or email us directly.');
        }
      } catch (e) {
        say('error', 'Network error, please try again or email us directly.');
      } finally { if (btn) btn.disabled = false; }
    });
  });
})();
