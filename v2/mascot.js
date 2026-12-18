/* mascot.js — kuukuu猫桌宠（只加桌宠，不改看板任何样式）
 * 用法：<script src="mascot.js?v=xxx"></script> 放页面底部即可
 */
(function(){
  if (window.__MASCOT_LOADED__) return; window.__MASCOT_LOADED__ = true;
  var M = 'mascot/';
  var IDLE = ['cat_wave.png','cat_cheer.png','cat_think.png','cat_shy.png'];
  var LINES = {
    'cat_wave.png': ['嗨～我是kuukuu猫喵！','今天也要加油哦～','数据都帮你盯着呢～','喵呜～今天想我了吗？','叮咚！kuukuu猫上线啦～','本期巡检，包在我身上喵！','摸摸尾巴，好运加倍喵～','喵喵喵～（在你脚下打转）','别看我懒，盯数据我可是一流的喵～'],
    'cat_cheer.png': ['数据更新好啦喵！','全部合格，太棒啦！','耶耶耶！','撒花撒花✨ 全员过关～','这一分，我给满分喵！','喵呜～你是最棒的上分选手！','鼓掌鼓掌👏 优秀优秀！','干得漂亮！今晚加罐罐奖励喵～'],
    'cat_think.png': ['嗯…让我想想喵…','有问题随时问我喵～','咦，这分数有点意思喵…','让我算算…嗯，良性波动喵！','（翻数据的声音）唰唰唰…','思考中的猫最帅了喵～'],
    'cat_shy.png': ['嘿嘿，被夸了喵～','不要一直盯着人家看啦','呀！人家会不好意思的喵…','呜喵～尾巴都卷起来了','再摸下去我要化掉了喵…','哼哼，才、才不是特意等你点我呢','你点的每一处，都是我的心跳喵～'],
    'cat_sleep.png': ['呼…呼…（打盹中）','zzZ…','（梦里也在巡店喵…）','嘘～小声点，我在补充电量喵…','zzZ…梦中全是满分报告～'],
    'cat_run.png': ['冲冲冲喵！','让让让～kuukuu巡逻中！','跑起来，风都是甜的喵～','巡店小分队出发喵！','嗖——（一道蓝光闪过）']
  };
  // 被摸头的话（点击互动随机）
  var PET_LINES = ['哇！被摸头了喵～','嘿嘿，最喜欢你啦喵～','喵呜～再来一下嘛','呼噜呼噜…（开心到打呼）','摸头杀！我要融化了喵…','今天也是元气满满的kuukuu！','你在的地方就是我的猫窝喵～','奖励你一朵小红花喵🌸'];

  // 样式
  var st = document.createElement('style');
  st.textContent = [
    '#__mascot{position:fixed;right:24px;bottom:20px;z-index:99998;cursor:pointer;user-select:none;-webkit-user-select:none;}',
    '#__mascot img{width:104px;display:block;filter:drop-shadow(2px 5px 0 rgba(0,0,0,.22));transition:transform .18s;}',
    '#__mascot:hover img{transform:scale(1.07) rotate(-3deg);}',
    '#__mascot:active img{transform:scale(.92);}',
    '#__mascot.float{animation:mFloat 2.6s ease-in-out infinite;}',
    '@keyframes mFloat{0%,100%{translate:0 0;}50%{translate:0 -8px;}}',
    '#__mascot.jump img{animation:mJump .5s ease;}',
    '@keyframes mJump{0%,100%{transform:translateY(0);}40%{transform:translateY(-24px) scale(1.05);}}',
    '#__mascot.walkby{animation:mWalk 6s linear;}',
    '@keyframes mWalk{0%{transform:translateX(0) scaleX(1);}48%{transform:translateX(-58vw) scaleX(1);}52%{transform:translateX(-58vw) scaleX(-1);}100%{transform:translateX(0) scaleX(-1);}}',
    '#__mascot.hidden{display:none;}',
    '#__mascot-bubble{position:fixed;z-index:99999;background:#fff;border:2px solid #111;padding:9px 14px;font:800 13px/1.4 "Microsoft YaHei",sans-serif;color:#111;box-shadow:3px 3px 0 #111;opacity:0;transition:opacity .25s;max-width:200px;pointer-events:none;border-radius:4px;}',
    '#__mascot-bubble.show{opacity:1;animation:mPop .3s;}',
    '@keyframes mPop{0%{transform:scale(.6);}70%{transform:scale(1.1);}100%{transform:scale(1);}}',
    '#__mascot-hearts{position:fixed;width:20px;font-size:20px;pointer-events:none;z-index:99999;animation:mRise 1s ease-out forwards;}',
    '@keyframes mRise{to{translate:0 -60px;opacity:0;transform:rotate(30deg) scale(1.4);}}',
    '#__mascot-toggle{position:fixed;right:26px;bottom:14px;z-index:99997;background:#111;color:#FFE234;border:2px solid #111;padding:3px 8px;font:800 11px "Microsoft YaHei",sans-serif;cursor:pointer;border-radius:4px;opacity:.55;}',
    '#__mascot-toggle:hover{opacity:1;}'
  ].join('\n');
  document.head.appendChild(st);

  // DOM
  var pet = document.createElement('div');
  pet.id='__mascot'; pet.className='float'; pet.title='kuukuu猫（点我）';
  var img = document.createElement('img'); img.src = M+'cat_wave.png'; img.alt='kuukuu猫';
  pet.appendChild(img);
  var bubble = document.createElement('div'); bubble.id='__mascot-bubble';
  var toggle = document.createElement('div'); toggle.id='__mascot-toggle'; toggle.textContent='kuukuu收起';
  document.body.appendChild(pet); document.body.appendChild(bubble); document.body.appendChild(toggle);

  var pi = 0, hidden = false;
  function say(t){
    if (hidden) return;
    var r = pet.getBoundingClientRect();
    bubble.style.left = Math.max(8, r.left - 210) + 'px';
    bubble.style.top  = Math.max(8, r.top - 46) + 'px';
    bubble.textContent = t;
    bubble.classList.remove('show'); void bubble.offsetWidth; bubble.classList.add('show');
    setTimeout(function(){ bubble.classList.remove('show'); }, 2600);
  }
  function hearts(x, y){
    var emo = ['❤️','✨','💛'];
    for (var k=0;k<7;k++){
      var h=document.createElement('div'); h.id='__mascot-hearts'; h.textContent=emo[k%3];
      h.style.left=(x-35+Math.random()*80)+'px'; h.style.top=(y-20)+'px';
      document.body.appendChild(h); (function(el){ setTimeout(function(){ el.remove(); },1000); })(h);
    }
  }

  // 闲时轮换动作 + 台词
  setInterval(function(){
    if (document.hidden || hidden) return;
    pi = (pi+1) % IDLE.length;
    img.src = M + IDLE[pi];
    var arr = LINES[IDLE[pi]];
    if (arr && arr.length) say(arr[Math.floor(Math.random()*arr.length)]);
  }, 5000);
  setTimeout(function(){ say('嗨～我是kuukuu猫喵！'); }, 900);

  // 点击互动：娇羞 + 爱心
  pet.addEventListener('click', function(e){
    if (hidden) { toggle.click(); return; }
    img.src = M + 'cat_shy.png';
    pet.classList.remove('jump'); void pet.offsetWidth; pet.classList.add('jump');
    hearts(e.clientX, e.clientY);
    say(PET_LINES[Math.floor(Math.random()*PET_LINES.length)]);
    setTimeout(function(){ img.src = M + IDLE[pi]; }, 1800);
  });

  // 每 25 秒横穿屏幕跑一圈
  setInterval(function(){
    if (document.hidden || hidden) return;
    img.src = M + 'cat_run.png';
    pet.classList.remove('float','walkby'); void pet.offsetWidth; pet.classList.add('walkby');
    setTimeout(function(){ pet.classList.remove('walkby'); pet.classList.add('float'); img.src = M + IDLE[pi]; }, 6000);
  }, 25000);

  // 收起/展开
  toggle.addEventListener('click', function(){
    hidden = !hidden;
    pet.classList.toggle('hidden', hidden);
    toggle.textContent = hidden ? 'kuukuu召唤' : 'kuukuu收起';
    if (hidden) { bubble.classList.remove('show'); } else { say('我回来啦喵～'); }
  });
})();
