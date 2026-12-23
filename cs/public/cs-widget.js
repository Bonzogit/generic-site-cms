/* 智能客服 · 官网挂件（独立版，零依赖）
 * 用法：在官网页面 </body> 前加一行（按站点反代路径，如 /ai-cs/cs-widget.js）
 *   <script src="/ai-cs/cs-widget.js" defer></script>
 * 挂件标题/欢迎语/快捷问题/主色/位置由客服后台配置，通过 /api/config 读取覆盖。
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


  var LANGS = ['zh','en','fr','ru','es'];
  var I18N = {
    zh: {
      title:'智能客服', subtitle:'智能客服在线 · 通常几分钟内回复',
      welcome:'您好！我是智能客服，可以解答本站产品与服务相关的问题。请问有什么可以帮您？',
      quicks:['你们提供什么服务？','怎么联系你们？','转人工'],
      placeholder:'输入您的问题…', send:'发送', attach:'📎 附件', attachTip:'发送图片或文件（最大 5MB）',
      typing:'正在输入…', bubbleTitle:'在线客服', emojiTitle:'插入表情', closeTitle:'关闭',
      userAv:'客', agentAv:'人',
      networkError:'网络异常，请稍后再试',
      fileTooBig:'文件不能超过 5MB', uploadFailed:'上传失败，请重试'
    },
    en: {
      title:'Smart Assistant', subtitle:'Online · usually replies in minutes',
      welcome:"Hi! I'm the site assistant. I can answer questions about our products and services. What would you like to know?",
      quicks:['What services do you offer?','How can I contact you?','Talk to a person'],
      placeholder:'Type your question…', send:'Send', attach:'📎 File', attachTip:'Send an image or file (max 5MB)',
      typing:'Typing…', bubbleTitle:'Online support', emojiTitle:'Insert emoji', closeTitle:'Close',
      userAv:'You', agentAv:'A',
      networkError:'Network error. Please try again later.',
      fileTooBig:'File must be 5MB or smaller', uploadFailed:'Upload failed. Please try again.'
    },
    fr: {
      title:'Assistant intelligent', subtitle:'En ligne · réponse en quelques minutes',
      welcome:"Bonjour ! Je suis l'assistant du site. Je peux répondre à vos questions sur nos produits et services. Que souhaitez-vous savoir ?",
      quicks:['Quels services proposez-vous ?','Comment vous contacter ?','Parler à un conseiller'],
      placeholder:'Posez votre question…', send:'Envoyer', attach:'📎 Fichier', attachTip:'Envoyer une image ou un fichier (max 5 Mo)',
      typing:'Saisie en cours…', bubbleTitle:'Assistance en ligne', emojiTitle:'Insérer un emoji', closeTitle:'Fermer',
      userAv:'Vous', agentAv:'A',
      networkError:'Erreur réseau. Veuillez réessayer plus tard.',
      fileTooBig:'Le fichier ne doit pas dépasser 5 Mo', uploadFailed:"Échec de l'envoi. Veuillez réessayer."
    },
    ru: {
      title:'Умный помощник', subtitle:'Помощник онлайн · обычно отвечает за несколько минут',
      welcome:'Здравствуйте! Я помощник сайта. Отвечу на вопросы о наших продуктах и услугах. Что вас интересует?',
      quicks:['Какие услуги вы предоставляете?','Как с вами связаться?','Связаться с сотрудником'],
      placeholder:'Введите вопрос…', send:'Отправить', attach:'📎 Файл', attachTip:'Отправить изображение или файл (до 5 МБ)',
      typing:'Печатает…', bubbleTitle:'Онлайн-поддержка', emojiTitle:'Вставить эмодзи', closeTitle:'Закрыть',
      userAv:'Вы', agentAv:'A',
      networkError:'Ошибка сети. Попробуйте позже.',
      fileTooBig:'Размер файла не должен превышать 5 МБ', uploadFailed:'Ошибка загрузки. Попробуйте ещё раз.'
    },
    es: {
      title:'Asistente inteligente', subtitle:'Asistente en línea · suele responder en minutos',
      welcome:'¡Hola! Soy el asistente del sitio. Puedo ayudarte con preguntas sobre nuestros productos y servicios. ¿Qué te gustaría saber?',
      quicks:['¿Qué servicios ofrecen?','¿Cómo puedo contactarlos?','Hablar con una persona'],
      placeholder:'Escribe tu pregunta…', send:'Enviar', attach:'📎 Archivo', attachTip:'Enviar una imagen o archivo (máx. 5 MB)',
      typing:'Escribiendo…', bubbleTitle:'Atención en línea', emojiTitle:'Insertar emoji', closeTitle:'Cerrar',
      userAv:'Tú', agentAv:'A',
      networkError:'Error de red. Inténtalo de nuevo más tarde.',
      fileTooBig:'El archivo no puede superar los 5 MB', uploadFailed:'Error al subir. Inténtalo de nuevo.'
    }
  };
  function detectSiteLang(){
    try {
      var forced = window.JW_AI_CS_CONFIG && window.JW_AI_CS_CONFIG.lang;
      if (forced && I18N[String(forced).toLowerCase()]) return String(forced).toLowerCase();
    } catch(e) {}
    var m = (location.pathname || '/').match(/^\/(zh|fr|ru|es)(?:\/|$)/i);
    if (m) return m[1].toLowerCase();
    var hl = String((document.documentElement && document.documentElement.lang) || '').toLowerCase();
    if (/^zh/.test(hl)) return 'zh';
    if (/^fr/.test(hl)) return 'fr';
    if (/^ru/.test(hl)) return 'ru';
    if (/^es/.test(hl)) return 'es';
    return 'en';
  }
  var LANG = detectSiteLang();
  var T = I18N[LANG] || I18N.en;
  var CONV_KEY = 'jw_ai_conv_' + LANG;
  var CONV_TOKEN_KEY = 'jw_ai_conv_token_' + LANG;
  var convId = localStorage.getItem(CONV_KEY) || '';
  var convToken = localStorage.getItem(CONV_TOKEN_KEY) || '';
  var lastMsgId = 0;  // 已显示的最大消息id，用于轮询去重
  var bubble, panel, log, input, sendBtn, typing, pollTimer;
  var CFG = { title:T.title, subtitle:T.subtitle, brand:'S', color:'#153e5c', position:'right', welcome:'', quick:[] };
  var WELCOME_DEFAULT = T.welcome;

  // 拉取后台配置并应用
  function loadConfig(cb){
    fetch(API + '/api/config?lang=' + encodeURIComponent(LANG), { cache: 'no-store' })
      .then(function(r){ return r.json(); })
      .then(function(d){
        if(d && d.widget){ for(var k in CFG){ if(d.widget[k] !== undefined && d.widget[k] !== null && d.widget[k] !== '') CFG[k]=d.widget[k]; } }
        if(LANG !== 'zh'){ CFG.title=T.title; CFG.subtitle=T.subtitle; CFG.welcome=T.welcome; CFG.quick=T.quicks; }
        if(!CFG.welcome) CFG.welcome=T.welcome;
        if(!CFG.quick || !CFG.quick.length) CFG.quick=T.quicks;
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
      return '<div class="jw-ai-att"><img src="'+escHtml(u)+'" alt="'+escHtml(a.filename||'')+'" onclick="window.open(this.src)"></div>';
    }
    return '<div class="jw-ai-att"><a href="'+escHtml(u)+'" target="_blank" rel="noopener">📎 '+escHtml(a.filename||'')+'</a></div>';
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
    av.textContent = role === 'user' ? T.userAv : (role === 'agent' ? T.agentAv : 'AI');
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
    fetch(API + '/api/messages?conversationId=' + encodeURIComponent(convId) + '&visitorToken=' + encodeURIComponent(convToken) + '&after=' + lastMsgId, { cache: 'no-store' })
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
      body: JSON.stringify({ conversationId: convId, visitorToken: convToken, message: text, attachment: attachment || null, page: location.href, lang: LANG })
    }).then(function (r) { return r.json(); }).then(function (d) {
      typing.style.display = 'none';
      if (d.conversationId) { convId = d.conversationId; localStorage.setItem(CONV_KEY, convId); }
      if (d.visitorToken) { convToken = d.visitorToken; localStorage.setItem(CONV_TOKEN_KEY, convToken); }
      if (d.reply) addMsg(d.status === 'human_active' ? 'agent' : 'bot', d.reply, null, d.lastMsgId);
      if (d.lastMsgId) lastMsgId = d.lastMsgId;
    }).catch(function () {
      typing.style.display = 'none';
      addMsg('bot', T.networkError);
    });
  }

  // 客户发附件：文件→base64→上传→带附件发消息
  function sendAttachment(fileInput) {
    var file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { alert(T.fileTooBig); fileInput.value = ''; return; }
    var reader = new FileReader();
    reader.onload = function () {
      fetch(API + '/api/upload', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: reader.result, filename: file.name, mime: file.type })
      }).then(function (r) { return r.json(); }).then(function (u) {
        if (u.error) { alert(u.error); return; }
        send('', u);
      }).catch(function () { alert(T.uploadFailed); });
    };
    reader.readAsDataURL(file);
    fileInput.value = '';
  }

  // 页面加载时初始化 lastMsgId：拉一次历史但不显示，只记录最大id
  // 这样刷新后不会把历史消息重复显示，只接收之后的新消息
  if (convId) {
    fetch(API + '/api/messages?conversationId=' + encodeURIComponent(convId) + '&visitorToken=' + encodeURIComponent(convToken) + '&after=0', { cache: 'no-store' })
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
    bubble.title = T.bubbleTitle;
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
      '<div class="jw-ai-head"><div class="jw-ai-avatar">'+escHtml(CFG.brand)+'</div><div class="jw-ai-head-txt">'+escHtml(CFG.title)+'<small><span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#7ee0b0;margin-right:5px"></span>'+escHtml(CFG.subtitle)+'</small></div><button class="jw-ai-close" title="'+escHtml(T.closeTitle)+'">×</button></div>' +
      '<div class="jw-ai-log"></div>' +
      '<div class="jw-ai-typing">'+escHtml(T.typing)+'</div>' +
      '<div class="jw-ai-quick"></div>' +
      '<div class="jw-ai-emoji"></div>' +
      '<div class="jw-ai-foot"><label class="att-btn" data-tip="'+escHtml(T.attachTip)+'">'+escHtml(T.attach)+'<input type="file" accept="image/*,.pdf,.doc,.docx,.txt" onchange="window.__JW_AI_CS_SENDATT(this)"></label><button type="button" class="emoji-btn" title="'+escHtml(T.emojiTitle)+'">😊</button><input placeholder="'+escHtml(T.placeholder)+'"/><button>'+escHtml(T.send)+'</button></div>';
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
    var quicks = (CFG.quick && CFG.quick.length) ? CFG.quick : T.quicks;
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
