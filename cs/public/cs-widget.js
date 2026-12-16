/* 界外智能客服 · 官网挂件（独立版，零依赖，不依赖 Chatwoot）
 * 用法：在官网页面底部加一行
 *   <script src="/cs-widget.js"></script>
 */
(function () {
  'use strict';
  if (window.__JW_AI_CS) return;
  window.__JW_AI_CS = true;

  // 自动推断 API 根：优先用配置，否则用当前脚本所在目录（自动适配 /ai-cs/ 等子路径）
  var API = '';
  if (window.JW_AI_CS_CONFIG && window.JW_AI_CS_CONFIG.apiUrl) {
    API = window.JW_AI_CS_CONFIG.apiUrl.replace(/\/$/, '');
  } else {
    var scripts = document.querySelectorAll('script[src*="cs-widget.js"]');
    if (scripts.length && scripts[0].src) {
      API = scripts[0].src.replace(/\/cs-widget\.js.*$/, '');
    }
  }

  var convId = localStorage.getItem('jw_ai_conv') || '';
  var lastMsgId = 0;  // 已显示的最大消息id，用于轮询去重
  var bubble, panel, log, input, sendBtn, typing, pollTimer;
  var CFG = { title:'界外出海 · 智能客服', subtitle:'AI 助手在线 · 通常几分钟内回复', brand:'界', color:'#153e5c', position:'right', welcome:'', quick:[] };
  var WELCOME_DEFAULT = '您好！我是界外出海的 AI 客服助手，可以解答关务报关、海外市场、跨境电商、数字化与 AI 等出海相关问题。请问想了解哪一块？';

  // 拉取后台配置并应用
  function loadConfig(cb){
    fetch(API + '/api/config', { cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(d){
        if(d && d.widget){ for(var k in CFG){ if(d.widget[k]) CFG[k]=d.widget[k]; } }
        cb();
      })
      .catch(function(){ cb(); });
  }
  function darken(hex, amt){
    try{ var n=parseInt(hex.slice(1),16); var r=Math.max(0,(n>>16)-amt), g=Math.max(0,((n>>8)&255)-amt), b=Math.max(0,(n&255)-amt); return '#'+((1<<24)+(r<<16)+(g<<8)+b).toString(16).slice(1); }catch(e){ return hex; }
  }
  function applyConfig(){
    var root=document.documentElement;
    root.style.setProperty('--jw-color', CFG.color);
    root.style.setProperty('--jw-color2', darken(CFG.color,22));
    root.style.setProperty('--jw-soft', lighten(CFG.color,0.88));
    root.style.setProperty('--jw-soft2', lighten(CFG.color,0.94));
    if(CFG.position==='left'){root.style.setProperty('--jw-right','auto');root.style.setProperty('--jw-left','22px')}
    else{root.style.setProperty('--jw-right','22px');root.style.setProperty('--jw-left','auto')}
  }
  function lighten(hex, ratio){
    try{ var n=parseInt(hex.slice(1),16), r=n>>16, g=(n>>8)&255, b=n&255;
      var mix=function(c){return Math.round(c+(255-c)*ratio)};
      return '#'+((1<<24)+(mix(r)<<16)+(mix(g)<<8)+mix(b)).toString(16).slice(1);
    }catch(e){ return '#eef2f6'; }
  }
  function escHtml(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}

  function css() {
    var s = document.createElement('style');
    s.textContent = [
      '.jw-ai-bubble{position:fixed;right:var(--jw-right,22px);left:var(--jw-left,auto);bottom:22px;width:56px;height:56px;border-radius:50%;background:var(--jw-color,#12344a);color:#fff;border:0;cursor:pointer;box-shadow:0 4px 18px rgba(18,52,74,.32);z-index:99998;display:flex;align-items:center;justify-content:center;transition:transform .18s,background .18s}',
      '.jw-ai-bubble svg{width:28px;height:28px;display:block}',
      '.jw-ai-bubble:hover{background:var(--jw-color2,#1b4a63);transform:scale(1.06)}',
      '.jw-ai-panel{position:fixed;right:var(--jw-right,22px);left:var(--jw-left,auto);bottom:86px;width:380px;height:560px;background:#fff;border-radius:16px;box-shadow:0 10px 40px rgba(18,52,74,.22);z-index:99999;display:none;flex-direction:column;overflow:hidden;font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;border:1px solid rgba(18,52,74,.06)}',
      '.jw-ai-panel.open{display:flex;animation:jwIn .22s ease-out}',
      '@keyframes jwIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}',
      '.jw-ai-head{background:linear-gradient(135deg,var(--jw-color,#12344a),var(--jw-color2,#1b4a63));color:#fff;padding:15px 16px;display:flex;align-items:center;gap:11px}',
      '.jw-ai-avatar{width:36px;height:36px;border-radius:50%;background:var(--jw-soft,#e8eef4);color:var(--jw-color,#12344a);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex:none}',
      '.jw-ai-head-txt{flex:1;font-size:14px;font-weight:600;line-height:1.35}',
      '.jw-ai-head small{display:block;opacity:.8;font-size:11px;font-weight:400;margin-top:2px}',
      '.jw-ai-close{background:rgba(255,255,255,.12);border:0;color:#fff;font-size:18px;cursor:pointer;width:28px;height:28px;border-radius:50%;line-height:1;display:flex;align-items:center;justify-content:center;flex:none}',
      '.jw-ai-close:hover{background:rgba(255,255,255,.22)}',
      '.jw-ai-log{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding:16px;background:#f7f9fb}',
      '.jw-ai-row{margin-bottom:14px;display:flex;align-items:flex-end;gap:7px}',
      '.jw-ai-row.user{justify-content:flex-end}',
      '.jw-ai-av{width:26px;height:26px;border-radius:50%;background:var(--jw-soft,#e8eef4);color:var(--jw-color,#12344a);display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;flex:none}',
      '.jw-ai-row.user .jw-ai-av{background:var(--jw-color,#12344a);color:#fff}',
      '.jw-ai-msg{max-width:82%;padding:10px 13px;border-radius:14px;font-size:13px;line-height:1.6;white-space:pre-wrap;word-break:break-word;box-shadow:0 1px 2px rgba(18,52,74,.05)}',
      '.jw-ai-row.user .jw-ai-msg{background:var(--jw-color,#12344a);color:#fff;border-bottom-right-radius:4px}',
      '.jw-ai-row.bot .jw-ai-msg,.jw-ai-row.agent .jw-ai-msg{background:#fff;color:#16232e;border:1px solid #e8edf1;border-bottom-left-radius:4px}',
      '.jw-ai-row.agent .jw-ai-msg{border-color:var(--jw-soft,#e8eef4);background:var(--jw-soft2,#f7fafc)}',
      '.jw-ai-time{font-size:10px;color:#9aa8b2;margin-top:4px;text-align:right}',
      '.jw-ai-foot{padding:10px 12px;background:#fff;border-top:1px solid #eef2f4;display:flex;gap:8px;align-items:center}',
      '.jw-ai-foot input{flex:1;min-width:0;border:1px solid #dce3e8;border-radius:9px;padding:10px 12px;font-size:13px;outline:none}',
      '.jw-ai-foot input:focus{border-color:var(--jw-color,#12344a)}',
      '.jw-ai-foot button{background:var(--jw-color,#12344a);color:#fff;border:0;border-radius:9px;padding:0 16px;font-size:13px;cursor:pointer;transition:filter .15s,transform .12s}.jw-ai-foot button:hover{filter:brightness(1.12)}.jw-ai-foot button:active{transform:scale(.96)}',
      '.jw-ai-quick{display:flex;gap:6px;padding:0 10px 8px;flex-wrap:wrap}',
      '.jw-ai-quick button{background:#fff;border:1px solid #dce3e8;color:var(--jw-color,#12344a);border-radius:999px;padding:5px 10px;font-size:11px;cursor:pointer;transition:transform .12s,border-color .15s}.jw-ai-quick button:hover{border-color:var(--jw-color);transform:translateY(-1px)}.jw-ai-quick button:active{transform:scale(.96)}',
      '.jw-ai-typing{color:#7a8b97;font-size:12px;padding:4px 14px;display:none}',
      '.jw-ai-att{margin-top:6px}',
      '.jw-ai-att img{max-width:100%;max-height:180px;border-radius:8px;display:block;cursor:zoom-in;transition:opacity .15s}.jw-ai-att img:hover{opacity:.88}',
      '.jw-ai-att a{color:inherit;text-decoration:underline;font-size:12px}',
      '.jw-ai-foot .att-btn{position:relative;background:#fff;color:var(--jw-color,#12344a);border:1px solid #dce3e8;border-radius:9px;padding:0 9px;height:38px;font-size:12px;white-space:nowrap;flex:none;display:flex;align-items:center;gap:4px;cursor:pointer;transition:border-color .15s,background .15s,transform .12s}.jw-ai-foot .att-btn:hover{border-color:var(--jw-color);background:#f0f4f7}.jw-ai-foot .att-btn:active{transform:scale(.95)}',
      '.jw-ai-foot .att-btn::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 8px);left:0;white-space:nowrap;background:#0e2a3b;color:#fff;font-size:11px;padding:6px 9px;border-radius:6px;opacity:0;pointer-events:none;transform:translateY(4px);transition:opacity .16s,transform .16s;box-shadow:0 4px 12px rgba(0,0,0,.2);z-index:5}',
      '.jw-ai-foot .att-btn:hover::after{opacity:1;transform:none}',
      '.jw-ai-foot .att-btn input{display:none}',
      '.jw-ai-foot .emoji-btn{position:relative;background:#fff;color:var(--jw-color,#12344a);border:1px solid #dce3e8;border-radius:9px;padding:0 10px;height:38px;font-size:17px;display:flex;align-items:center;justify-content:center;cursor:pointer;transition:border-color .15s,background .15s,transform .12s;flex:none}',
      '.jw-ai-foot .emoji-btn:hover{border-color:var(--jw-color);background:#f0f4f7}',
      '.jw-ai-foot .emoji-btn:active{transform:scale(.95)}',
      '.jw-ai-emoji{position:absolute;bottom:66px;left:12px;width:320px;box-sizing:border-box;background:#fff;border:1px solid #e4eaee;border-radius:12px;box-shadow:0 8px 28px rgba(18,52,74,.18);padding:8px;display:none;grid-template-columns:repeat(8,1fr);gap:2px;z-index:10;overflow:hidden}',
      '.jw-ai-emoji.open{display:grid}',
      '.jw-ai-emoji button{background:none;border:0;font-size:18px;width:100%;height:32px;padding:0;cursor:pointer;border-radius:6px;line-height:1;display:flex;align-items:center;justify-content:center;overflow:hidden;transition:background .12s,transform .12s}',
      '.jw-ai-emoji button:hover{background:var(--jw-soft,#e8eef4);transform:scale(1.15)}',
      '.jw-ai-log::-webkit-scrollbar{width:6px}',
      '.jw-ai-log::-webkit-scrollbar-thumb{background:#c6d2da;border-radius:6px}',
      '.jw-ai-log::-webkit-scrollbar-track{background:transparent}'
    ].join('\n');
    document.head.appendChild(s);
  }

  function renderAtt(a){
    if(!a||!a.url)return '';
    var u=API+a.url;
    if(/^image\//.test(a.mime||'')||/\.(png|jpe?g|gif|webp)$/i.test(a.filename||'')){
      return '<div class="jw-ai-att"><img src="'+u+'" alt="'+a.filename+'" onclick="window.open(this.src)"></div>';
    }
    return '<div class="jw-ai-att"><a href="'+u+'" target="_blank">📎 '+a.filename+'</a></div>';
  }
  var shownIds = {};  // 已显示消息id，彻底去重（poll与send响应竞态）
  function addMsg(role, text, att, mid) {
    if (mid && shownIds[mid]) return false;
    if (mid) shownIds[mid] = 1;
    var row = document.createElement('div');
    row.className = 'jw-ai-row ' + role;
    if (mid) row.dataset.mid = mid;
    var av = document.createElement('div');
    av.className = 'jw-ai-av';
    av.textContent = role === 'user' ? '客' : (role === 'agent' ? '人' : 'AI');
    var m = document.createElement('div');
    m.className = 'jw-ai-msg';
    if (text && text !== '[图片]' && text !== '[附件]' && text !== '[图片/附件]') m.textContent = text;
    if (att) { var wrap=document.createElement('div'); wrap.innerHTML=renderAtt(att); m.appendChild(wrap); }
    var tm = document.createElement('div');
    tm.className = 'jw-ai-time';
    var d = new Date();
    tm.textContent = ('0'+d.getHours()).slice(-2)+':'+('0'+d.getMinutes()).slice(-2);
    m.appendChild(tm);
    if (role !== 'user') row.appendChild(av);
    row.appendChild(m);
    if (role === 'user') row.appendChild(av);
    var nearBottom = (log.scrollHeight - log.scrollTop - log.clientHeight) < 120;
    log.appendChild(row);
    if (nearBottom) log.scrollTop = log.scrollHeight;
    return true;
  }

  // 轮询：拉取人工客服回复等新消息（只在会话建立后）
  function poll() {
    if (!convId) return;
    fetch(API + '/api/messages?conversationId=' + encodeURIComponent(convId) + '&after=' + lastMsgId, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        (d.items || []).forEach(function (m) {
          // 跳过自己刚发的 user 消息（send 里已即时显示），避免重复
          if (m.role === 'user') { if (m.id > lastMsgId) lastMsgId = m.id; return; }
          addMsg(m.role === 'agent' ? 'agent' : 'bot', m.content, m.attachment, m.id);
          if (m.id > lastMsgId) lastMsgId = m.id;
        });
      })
      .catch(function () {});
  }

  function send(text, attachment) {
    text = String(text || '').trim();
    if (!text && !(attachment && attachment.url)) return;
    addMsg('user', text, attachment);
    input.value = '';
    typing.style.display = 'block';
    fetch(API + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: convId, message: text, attachment: attachment || null, page: location.href, lang: 'zh' })
    }).then(function (r) { return r.json(); }).then(function (d) {
      typing.style.display = 'none';
      if (d.conversationId) { convId = d.conversationId; localStorage.setItem('jw_ai_conv', convId); }
      if (d.reply) addMsg(d.status === 'human_active' ? 'agent' : 'bot', d.reply, null, d.lastMsgId);
      if (d.lastMsgId) lastMsgId = d.lastMsgId;
    }).catch(function () {
      typing.style.display = 'none';
      addMsg('bot', '网络异常，请稍后再试，或留下邮箱 hello@jiewai.cn');
    });
  }

  // 客户发附件：文件→base64→上传→带附件发消息
  function sendAttachment(fileInput) {
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { alert('文件不能超过 5MB'); fileInput.value = ''; return; }
    var reader = new FileReader();
    reader.onload = function () {
      fetch(API + '/api/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: reader.result, filename: file.name, mime: file.type })
      }).then(function (r) { return r.json(); }).then(function (u) {
        if (u.error) { alert(u.error); return; }
        send('', u);
      }).catch(function () { alert('上传失败，请重试'); });
    };
    reader.readAsDataURL(file);
    fileInput.value = '';
  }

  // 页面加载时初始化 lastMsgId：拉一次历史但不显示，只记录最大id
  // 这样刷新后不会把历史消息重复显示，只接收之后的新消息
  if (convId) {
    fetch(API + '/api/messages?conversationId=' + encodeURIComponent(convId) + '&after=0', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        var items = d.items || [];
        if (items.length) lastMsgId = items[items.length - 1].id;
      })
      .catch(function () {});
  }

  function build() {
    css();
    bubble = document.createElement('button');
    bubble.className = 'jw-ai-bubble';
    bubble.title = '在线客服';
    bubble.innerHTML = '<svg viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">'
      + '<path d="M14 3.5C7.65 3.5 2.5 8.05 2.5 13.75c0 2.4 1.05 4.56 2.72 6.12-.12 1.9-.95 3.5-2.22 4.63 2.5.15 4.85-.72 6.55-2.2 1.38.62 2.9.95 4.45.95 6.35 0 11.5-4.55 11.5-10.25S20.35 3.5 14 3.5z" fill="currentColor" opacity=".95"/>'
      + '<circle cx="9" cy="13.75" r="1.7" fill="var(--jw-color,#12344a)"/>'
      + '<circle cx="14" cy="13.75" r="1.7" fill="var(--jw-color,#12344a)"/>'
      + '<circle cx="19" cy="13.75" r="1.7" fill="var(--jw-color,#12344a)"/>'
      + '</svg>';
    document.body.appendChild(bubble);

    panel = document.createElement('div');
    panel.className = 'jw-ai-panel';
    panel.innerHTML =
      '<div class="jw-ai-head"><div class="jw-ai-avatar">'+escHtml(CFG.brand)+'</div><div class="jw-ai-head-txt">'+escHtml(CFG.title)+'<small><span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#7ee0b0;margin-right:5px"></span>'+escHtml(CFG.subtitle)+'</small></div><button class="jw-ai-close">×</button></div>' +
      '<div class="jw-ai-log"></div>' +
      '<div class="jw-ai-typing">正在输入…</div>' +
      '<div class="jw-ai-quick"></div>' +
      '<div class="jw-ai-emoji"></div>' +
      '<div class="jw-ai-foot"><label class="att-btn" data-tip="发送图片或文件（最大 5MB）">📎 附件<input type="file" accept="image/*,.pdf,.doc,.docx,.txt" onchange="window.__JW_AI_CS_SENDATT(this)"></label><button type="button" class="emoji-btn" title="插入表情">😊</button><input placeholder="输入您的问题…"/><button>发送</button></div>';
    document.body.appendChild(panel);

    log = panel.querySelector('.jw-ai-log');
    input = panel.querySelector('input:not([type=file])');
    sendBtn = panel.querySelector('.jw-ai-foot button:not(.emoji-btn)');
    typing = panel.querySelector('.jw-ai-typing');
    window.__JW_AI_CS_SENDATT = sendAttachment;

    // 表情选择器
    var emojiBox = panel.querySelector('.jw-ai-emoji');
    var EMOJIS = ['😀','😃','😄','😁','😆','😅','😂','🙂','🙃','😉','😊','😇','🥰','😍','🤩','😘','😋','😜','🤪','😝','🤗','🤔','🤨','😐','😑','😶','🙄','😏','😴','😌','🥳','😎','🤝','👍','👎','👏','🙏','💪','👌','✌️','🤞','👀','❤️','💙','🔥','✨','🎉','💡','✅','❓','❗','💯','🌏','📦','🚢','📊','📝','💼','📧','☎️','⏰','🌟'];
    emojiBox.innerHTML = EMOJIS.map(function(e){ return '<button type="button" title="'+e+'">'+e+'</button>'; }).join('');
    var emojiBtn = panel.querySelector('.emoji-btn');
    emojiBtn.onclick = function (e) { e.stopPropagation(); emojiBox.classList.toggle('open'); };
    emojiBox.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      var pos = input.selectionStart != null ? input.selectionStart : input.value.length;
      input.value = input.value.slice(0, pos) + b.textContent + input.value.slice(pos);
      input.focus();
      try { input.setSelectionRange(pos + b.textContent.length, pos + b.textContent.length); } catch (err) {}
      emojiBox.classList.remove('open');
    });
    document.addEventListener('click', function (e) {
      if (emojiBox.classList.contains('open') && !emojiBox.contains(e.target) && e.target !== emojiBtn) emojiBox.classList.remove('open');
    });

    bubble.onclick = function () {
      var open = panel.classList.toggle('open');
      if (open) {
        // 20261215: 手机端打开面板不自动focus输入框(避免软键盘遮挡消息)
        if (matchMedia('(min-width: 701px)').matches) input.focus();
        // 打开面板时：先同步一次历史（若本地无记录），再启动轮询
        if (!lastMsgId && convId) poll();
        if (!pollTimer) pollTimer = setInterval(poll, 2500);
      } else {
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      }
    };
    panel.querySelector('.jw-ai-close').onclick = function () { panel.classList.remove('open'); };
    sendBtn.onclick = function () { send(input.value); };
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); send(input.value); } });
    var quickBox = panel.querySelector('.jw-ai-quick');
    var quicks = (CFG.quick && CFG.quick.length) ? CFG.quick : ['你们做什么业务？','报关需要什么资料？','报价怎么算？','转人工'];
    quickBox.innerHTML = quicks.map(function(q){ return '<button data-q="'+escHtml(q)+'">'+escHtml(q.length>12?q.slice(0,12)+'…':q)+'</button>'; }).join('');
    quickBox.querySelectorAll('button').forEach(function (b) {
      b.onclick = function () { send(b.getAttribute('data-q')); };
    });

    addMsg('bot', CFG.welcome || WELCOME_DEFAULT);
  }

  function start(){ loadConfig(function(){ applyConfig(); build(); }); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
