// SiYuan for Dopame OS 的端到端回归测试。
//
// 每个 test 都会拿到一个全新的、隔离的 acdev dev 会话（临时 HOME + 全新工作区），
// 因此不会碰你的真实笔记，也不需要事后清理。
//
// 跑法：
//   acdev test                  # 无窗口，全部跑一遍
//   acdev test --headed         # 开窗口看它自己点
//   acdev test -t 光标          # 只跑名字里带“光标”的
//
// 这套用例覆盖的正是迁移层（反代 + acde runtime）容易踩的坑：
//   1. 页面/内核/健康检查                   —— 后端有没有起来
//   2. 反代 GET、POST 体、静态资源路径      —— cleanHeaders / req.pipe / normalizePath
//   3. WebSocket 握手                       —— /ws 长连接（断了会弹“连接丢失”）
//   4. 顶栏不挡标签栏                       —— 点不动“+”的那个 bug
//   5. 点“+”能建文档                       —— 用户真实入口
//   6. 标题可编辑并落盘（含中文输入法）     —— 内容真的进库
//   7. 点正文光标落在文字里 + 能输入        —— caretRangeFromPoint 修复
//   8. 重新加载后内容还在                   —— 持久化，不是只改了内存
import { test, expect, type AppWindow } from 'acdev/test'
import {
  bodyText,
  clickBody,
  docCount,
  docTitle,
  ensureNotebook,
  newDoc,
  safeReload,
  plusPoint,
  post,
  sql,
  waitReady,
} from './helpers'
// ---------------------------------------------------------------------------

test('① 启动：窗口打开、修复已注入、健康检查通过', async ({ app }) => {
  const win = app!
  await expect(win).toHaveTitle(/SiYuan/)

  // 反代自己的健康检查：说明薄后端活着，且内核端口已就绪
  // （内核首次启动会先建工作区再重启一次，端口会短暂回到 0，所以要 poll 而不是一次性断言）
  await expect
    .poll(
      () => win.evaluate<string>(`(async()=>(await fetch('/__acde_health')).text())()`),
      // 机器忙时（load 30+）内核 boot 要 40 秒以上，窗口和 waitReady 保持一致
      { timeout: 90000, message: '内核一直没有就绪（/__acde_health 始终是 starting）' },
    )
    .toContain('ok (kernel :')

  // 两处 HTML 注入是“点得动 / 看得到光标”的前提，掉了就会退回旧 bug。
  // 注意：内核就绪后思源会自己 reload 一次，那一下页面是空白的（getElementById 全 null），
  // 所以不能一次性断言，要等首屏骨架起来（waitReady）之后再投票确认。
  await waitReady(win)
  await expect
    .poll(
      () =>
        win.evaluate<string>(`(()=>{
          var a=!!document.getElementById('acde-ui-fix');
          var b=!!document.getElementById('acde-caret-fix');
          return 'ui='+a+' caret='+b;
        })()`),
      { timeout: 30000, message: 'HTML 注入（acde-ui-fix / acde-caret-fix）没生效' },
    )
    .toBe('ui=true caret=true')
})

test('② 反代：GET / POST 请求体 / 静态资源路径 都对', async ({ app }) => {
  const win = app!

  // GET
  const version = await win.evaluate<Api<string>>(
    `(async()=>(await fetch('/api/system/version')).json())()`,
  )
  expect(version.code).toBe(0)
  expect(version.data).toBe('3.9.0')

  // POST：只有请求体被完整转发，SQL 才会返回结果（丢了 body 会 400/500）
  const rows = await sql<{ c: number }>(win, 'select count(*) as c from blocks')
  expect(Array.isArray(rows)).toBe(true)

  // 静态资源：SiYuan 页面里写的是 ../../protyle/...，落到根路径后必须被补回 /stage/
  const assets = await win.evaluate<Record<string, number>>(`(async()=>{
    var out={};
    var paths=['/protyle/js/protyle-html.js','/protyle/js/highlight.js/highlight.min.js','/stage/build/app/base.6e1a395d6c800c25b9d8.css'];
    for(var i=0;i<paths.length;i++){ out[paths[i]]=(await fetch(paths[i])).status; }
    return out;
  })()`)
  for (const [path, status] of Object.entries(assets)) {
    expect(`${path} -> ${status}`).toContain('-> 200')
  }
})

test('③ WebSocket：/ws 长连接能握上手（否则会弹“连接已丢失”）', async ({ app }) => {
  const win = app!

  // 前端自己的那条连接：siyuan.ws.ws 是内核客户端
  // （并行跑时内核起得慢，这一条要给足时间，否则会误报成“连接丢了”）
  await expect
    .poll(
      () => win.evaluate<number>(`(()=>{try{return window.siyuan.ws.ws.readyState}catch(e){return -1}})()`),
      { timeout: 45000, message: 'window.siyuan.ws.ws 一直是 -1（前端 ws 对象没有建起来）' },
    )
    .toBe(1)

  // 再看一眼原始握手：反代的 upgrade 分支是否真的转发到内核
  const raw = await win.evaluate<string>(`(async()=>{
    var url=(location.protocol==='https:'?'wss':'ws')+'://'+location.host+'/ws';
    return await new Promise(function(res){
      var u=new WebSocket(url), done=false;
      function fin(v){if(!done){done=true;res(v);try{u.close()}catch(e){}}}
      u.onopen=function(){fin('open')};
      u.onerror=function(){fin('error')};
      setTimeout(function(){fin('timeout')},8000);
    });
  })()`)
  expect(raw).toBe('open')

  // 没有 kernelFault1 之类的连接错误弹窗
  const fault = await win.evaluate<boolean>(`!!document.querySelector('#kernelFault1')`)
  expect(fault).toBe(false)
})

test('④ 顶栏不再挡住标签栏（“+”和标签能点到）', async ({ app }) => {
  const win = app!
  await waitReady(win)

  // 顶栏整体穿透，只保留自己的按钮可点
  const pe = await win.evaluate<string>(
    `getComputedStyle(document.getElementById('toolbar')).pointerEvents`,
  )
  expect(pe).toBe('none')

  // 命中测试之一：“+”那颗图标的最上层元素应该是它自己的工具栏条目，
  // 而不是 #drag（修复前 elementFromPoint 返回的正是 #drag，于是点了没反应）
  // 修复前：这里命中的是顶栏的 #drag（inBar=false），于是“+”点了没反应
  await expect
    .poll(
      () =>
        win.evaluate<string>(`(()=>{
          var u=[].slice.call(document.querySelectorAll('svg use')).filter(function(u){
            var h=u.getAttribute('xlink:href')||u.getAttribute('href')||'';
            var r=u.getBoundingClientRect();
            return (h==='#iconAdd')&&r.width>0&&r.y<60;
          })[0];
          if(!u) return 'hit=no-plus';
          var r=u.getBoundingClientRect();
          var el=document.elementFromPoint(Math.round(r.x+r.width/2),Math.round(r.y+r.height/2));
          if(!el) return 'hit=null';
          return 'hit='+(el.id==='drag'?'#drag':(el.tagName+'.'+(typeof el.className==='string'?el.className:''))).slice(0,40)
            +' pe='+getComputedStyle(el).pointerEvents
            +' inBar='+!!(el.closest&&el.closest('.layout-tab-bar'));
        })()`),
      { timeout: 15000, message: '“+”图标位置命中的不是标签栏（被顶栏 / 遮罩挡着）' },
    )
    .toContain('inBar=true')

  // 命中测试之二：开一篇文档让标签栏里有真标签，标签正中那一点必须命中标签本身
  await newDoc(win)
  const tabHit = await win.evaluate<{ tag: string; inBar: boolean; inTab: boolean }>(`(()=>{
    var tab=[].slice.call(document.querySelectorAll('.layout-tab-bar li.item')).filter(function(t){
      var r=t.getBoundingClientRect(); return r.width>20&&r.height>0;
    })[0];
    if(!tab) return {tag:'no-tab',inBar:false,inTab:false};
    var r=tab.getBoundingClientRect();
    var el=document.elementFromPoint(Math.round(r.x+r.width/2),Math.round(r.y+r.height/2));
    return {
      tag: el?(el.id||(el.tagName+'.'+(typeof el.className==='string'?el.className:''))):'null',
      inBar: !!(el&&el.closest&&el.closest('.layout-tab-bar')),
      inTab: !!(el&&el.closest&&el.closest('li.item'))
    };
  })()`)
  expect(tabHit.tag).not.toBe('no-tab')
  // 修复前这里是 inBar=false：命中的是顶栏 / #drag
  expect(`hit=${tabHit.tag} inBar=${tabHit.inBar} inTab=${tabHit.inTab}`).toContain(
    'inBar=true inTab=true',
  )
})

test('⑤ 点“+”能新建文档（用户入口全链路）', async ({ app }) => {
  const win = app!
  await ensureNotebook(win)
  const before = await docCount(win)

  // 并行跑时内核初始化慢，一次点击可能 10s 都不落库（真实用户也会再点一次），
  // 所以最多点三次，任何一次成功即通过。
  let created = false
  for (let attempt = 1; attempt <= 3 && !created; attempt++) {
    const p = await plusPoint(win)
    await win.mouse.click(p.x, p.y)
    try {
      await expect
        .poll(() => docCount(win), { timeout: 12000, message: '点“+”之后库里没有新文档' })
        .toBeGreaterThan(before)
      created = true
    } catch (e) {
      if (attempt === 3) throw e
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  expect(`created=${created}`).toContain('created=true')

  // 新文档在界面上也真的打开了
  await expect.poll(
    () => win.evaluate<number>(`document.querySelectorAll('.protyle-title__input').length`),
    { timeout: 20000 },
  ).toBeGreaterThan(0)
})

test('⑥ 标题可编辑：真实键盘 + 中文输入法，内容落盘', async ({ app }) => {
  const win = app!
  await newDoc(win)

  await win.locator('.protyle-title__input').click()
  // 先英文按键，再中文（insertText 走输入法提交路径）
  await win.keyboard.type('e2e-title')
  await win.keyboard.insertText('-中文标题')

  await expect
    .poll(() => docTitle(win), { timeout: 20000, message: '标题没有写进 blocks 表' })
    .toContain('e2e-title-中文标题')

  // 事务接口是思源落盘的唯一通道，应该有 200
  const tx = await win.network({ limit: 200 })
  const saved = tx.entries.filter(
    (e: any) => String(e.url).includes('/api/transactions') && e.status === 200,
  )
  expect(saved.length).toBeGreaterThan(0)
})

test('⑦ 点正文：光标落在文字里，而且真的能输入', async ({ app }) => {
  const win = app!
  await newDoc(win)

  // 先放一段确定的文字
  await win.locator('.protyle-title__input').click()
  await win.keyboard.type('caret')
  await win.mouse.click(400, 200)
  await win.keyboard.insertText('AAAAAAAAAA')
  await expect.poll(() => bodyText(win), { timeout: 20000 }).toContain('AAAAAAAAAA')

  // 点到文字中间（第 5 个字符附近），再检查选区：
  // 元素级（nodeType=1）就说明 caretRangeFromPoint 修复没生效 —— 那正是“打不出字”的根因
  const pos = await win.evaluate<{ x: number; y: number } | null>(`(()=>{
    var p=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    if(!p) return null;
    var w=[].slice.call(p.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0];
    if(!w) return null;
    var walker=document.createTreeWalker(w,NodeFilter.SHOW_TEXT,null), n=null;
    while((n=walker.nextNode())){
      var t=(n.nodeValue||'').replace(/\\u200b/g,'');
      if(t.length<6) continue;
      var rg=document.createRange();
      rg.selectNodeContents(n);
      var b=rg.getBoundingClientRect();
      if(b.width>0&&b.height>0){
        var r=document.createRange();
        r.setStart(n,Math.min(3,t.length)); r.setEnd(n,Math.min(3,t.length));
        var rc=r.getBoundingClientRect();
        return {x:Math.round(rc.left),y:Math.round(rc.top+rc.height/2)};
      }
    }
    return null;
  })()`)
  expect(pos).not.toBe(null)

  await win.mouse.click(pos!.x, pos!.y)

  const sel = await win.evaluate<{ nodeType: number; offset: number; cls: string }>(`(()=>{
    var s=getSelection(), r=s&&s.rangeCount?s.getRangeAt(0):null;
    if(!r) return {nodeType:-1,offset:-1,cls:''};
    var n=r.startContainer;
    return {
      nodeType:n.nodeType,
      offset:r.startOffset,
      cls:(n.nodeType===3)?('text<'+(n.parentElement&&n.parentElement.className||'')+'>'):(n.className||n.tagName)
    };
  })()`)
  // 关键断言：落在文本节点（nodeType=3）里，而不是元素节点（1）
  expect(`${sel.nodeType} @ ${sel.cls}`).toMatch(/^3 @ text/)

  // 落在文字里就等于能输入：插到点击处而不是被丢掉
  await win.keyboard.insertText('BBBB')
  await expect.poll(() => bodyText(win), { timeout: 20000 }).toContain('BBBB')

  // 自绘光标应该可见（runtime 自己不画文本光标）
  const caret = await win.evaluate<{ display: string; left: number }>(`(()=>{
    var b=document.getElementById('acde-caret');
    return b?{display:getComputedStyle(b).display,left:parseInt(b.style.left)||0}:{display:'missing',left:-1};
  })()`)
  expect(caret.display).toBe('block')
  expect(caret.left).toBeGreaterThan(0)
})

test('⑧ 持久化：重新加载后标题和正文都还在', async ({ app }) => {
  const win = app!
  await newDoc(win)

  await win.locator('.protyle-title__input').click()
  await win.keyboard.type('persist')
  await win.mouse.click(400, 200)
  await win.keyboard.insertText('KEEPME')
  await expect.poll(() => bodyText(win), { timeout: 20000 }).toContain('KEEPME')

  await safeReload(win)

  await expect
    .poll(() => docTitle(win), { timeout: 20000, message: '重载后标题没了' })
    .toContain('persist')
  await expect
    .poll(
      async () => (await sql<{ content: string }>(win, "select content from blocks where type='p' order by updated desc limit 5")).map((r) => r.content).join('|'),
      { timeout: 20000, message: '重载后正文没在库里' },
    )
    .toContain('KEEPME')
})

test('㉕ 字体：空格没被 emoji 字体撑宽（否则整页字距散架、菜单撑到半屏）', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)
  await win.keyboard.insertText('alpha beta gamma')
  await new Promise((r) => setTimeout(r, 600))

  // 量「空格字符」的真实宽度。正常 14~16px 字号下是 4~5px；
  // 一旦字体栈里 "Emojis Additional" 又排到最前面，它会变成 18~20px（1.28em），
  // 表现就是每个词之间空一大截、块菜单被撑到 680px 宽。
  const spaceW = (selector: string) =>
    win.evaluate<number>(`(()=>{
      var el=[].slice.call(document.querySelectorAll('${selector}')).filter(function(x){return x.offsetParent})[0];
      if(!el) return -1;
      var w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,null),n;
      while(w.nextNode()){
        var v=w.currentNode.nodeValue||''; var i=v.indexOf(' ');
        if(i>=0){var r=document.createRange();r.setStart(w.currentNode,i);r.setEnd(w.currentNode,i+1);
          var b=r.getBoundingClientRect(); if(b.width>0) return Math.round(b.width*10)/10;}
      }
      return -1;
    })()`)

  const inEditor = await spaceW('.protyle-wysiwyg:not(.protyle-title .protyle-wysiwyg)')
  expect(`editor space=${inEditor}px`).not.toContain('space=-1px')
  expect(`editor space=${inEditor}px（应 2~8px，超过就是字体栈又被 Emojis Additional 抢走了）`).toMatch(
    /space=([2-7](\.\d)?)px/,
  )

  // 界面其它地方（状态栏）用的也是同一套字体变量，一起守住
  const inStatus = await spaceW('.status')
  if (inStatus > 0) {
    expect(`status space=${inStatus}px`).toMatch(/space=([2-7](\.\d)?)px/)
  }
})
