// E2E 共用工具：起文档、读正文、查库、开菜单。
// 供 e2e/*.e2e.ts 复用，避免每个文件重复写一遍坐标计算。
import { expect, type AppWindow } from 'acdev/test'

export type Api<T> = { code: number; msg: string; data: T }
const J = (v: unknown) => JSON.stringify(v)

/** 经反代调内核 POST 接口（同时也在验证 POST 请求体没被丢） */
export async function post<T>(app: AppWindow, path: string, body: unknown = {}): Promise<Api<T>> {
  return app.evaluate<Api<T>>(
    `(async()=>{const r=await fetch(${J(path)},{method:'POST',headers:{'Content-Type':'application/json'},body:${J(
      JSON.stringify(body),
    )}});return await r.json()})()`,
  )
}

/** 直接查内核 SQLite：判断“界面看起来对了”之外，数据是不是真的落盘了。
 *  内核刚 boot 的几百毫秒里会回 `database is nil`，机器忙时窗口更长 —— 那是“还没起好”，
 *  不是数据错，所以这里对它单独重试，别让一条用例因为开机慢而红。 */
export async function sql<T = any>(app: AppWindow, stmt: string): Promise<T[]> {
  const deadline = Date.now() + 20000
  for (;;) {
    const r = await post<T[]>(app, '/api/query/sql', { stmt })
    if (r.code === 0) return r.data
    const notReady = /database is nil|not initialized/i.test(r.msg || '')
    if (!notReady || Date.now() > deadline) throw new Error(`SQL failed: ${r.msg} :: ${stmt}`)
    await new Promise((r) => setTimeout(r, 400))
  }
}

/** 页面骨架是否已经可用（工具栏 + 标签栏都在，且不在加载遮罩里）。
 *  app-loading 遮罩存在时也算没起来，否则断言会在遮罩上点空。 */
function pageReady(app: AppWindow): Promise<boolean> {
  return app
    .evaluate<boolean>(
      `!!(document.getElementById('toolbar') && document.querySelector('.layout-tab-bar') && !document.querySelector('.app-loading'))`,
    )
    .catch(() => false)
}

/** reload()：acdev 给的硬超时是 5 秒，机器忙时经常差一点点。
 *  页面没在 5s 内加载完 ≠ 应用坏了 —— 只要它最终真的起来了就算成功，
 *  三次都起不来才是真问题。 */
export async function safeReload(app: AppWindow) {
  let last: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await app.reload()
    } catch (e) {
      last = e
    }
    try {
      await expect.poll(() => pageReady(app), { timeout: 45000 }).toBe(true)
      return
    } catch (e) {
      last = e
    }
  }
  throw last ?? new Error('reload 之后页面一直没起来')
}

export async function docCount(app: AppWindow): Promise<number> {
  const rows = await sql<{ c: number }>(app, "select count(*) as c from blocks where type='d'")
  return rows[0]?.c ?? 0
}

/** 保证有一个打开的笔记本，否则点“+”不会建文档 */
export async function ensureNotebook(app: AppWindow): Promise<string> {
  const ls = await post<any>(app, '/api/notebook/lsNotebooks')
  const notebooks: any[] = ls.data?.notebooks ?? []
  const opened = notebooks.find((n) => !n.closed)
  if (opened) return opened.id

  const created = await post<any>(app, '/api/notebook/createNotebook', { name: 'E2E' })
  const id = created.data?.notebook?.id
  await post(app, '/api/notebook/openNotebook', { notebook: id })
  await safeReload(app)
  return id
}

/** 等页面骨架渲染完（head 里的注入样式会比 body 早出现，直接断言 body 会踩空）。
 *  机器忙的时候（实测 load 30+）内核 boot + 首屏要 40 秒以上，所以窗口给到 90 秒。 */
export async function waitReady(app: AppWindow) {
  await expect
    .poll(() => pageReady(app), { timeout: 90000, message: '页面骨架（工具栏 / 标签栏）一直没渲染出来，或一直停在加载遮罩' })
    .toBe(true)
}

/** 标签栏上那个“+”的真实屏幕坐标 */
export async function plusPoint(app: AppWindow): Promise<{ x: number; y: number }> {
  for (let i = 0; i < 80; i++) {
    const p = await app.evaluate<{ x: number; y: number } | null>(`(()=>{
      var u=[].slice.call(document.querySelectorAll('svg use')).filter(function(u){
        var h=u.getAttribute('xlink:href')||u.getAttribute('href')||'';
        var r=u.getBoundingClientRect();
        return (h==='#iconAdd'||h==='#iconAddRound')&&r.width>0&&r.height>0&&r.y<60;
      })[0];
      if(!u)return null;
      var r=u.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
    })()`)
    if (p) return p
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('标签栏上找不到“+”按钮')
}

/** 点“+”新建一篇文档，等它真的出现在库里并且编辑器挂上。
 *  并行跑时内核可能还在初始化，第一下点“+”未必生效，所以最多重试 3 次。 */
export async function newDoc(app: AppWindow) {
  await ensureNotebook(app)
  for (let attempt = 1; attempt <= 3; attempt++) {
    const before = await docCount(app)
    const p = await plusPoint(app)
    await app.mouse.click(p.x, p.y)
    try {
      await expect
        .poll(() => docCount(app), { timeout: 15000, message: '点“+”之后没有新建出文档' })
        .toBeGreaterThan(before)
      await expect
        .poll(() => app.evaluate<number>(`document.querySelectorAll('.protyle-title__input').length`), {
          timeout: 20000,
          message: '新文档的标题输入框没出现',
        })
        .toBeGreaterThan(0)
      return
    } catch (e) {
      if (attempt === 3) throw e
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
}

/** 当前编辑器的标题输入框。
 *  注意：标签栏里可能同时挂着「A Fresh Start」欢迎文档和自己的新文档，直接
 *  `locator('.protyle-title__input')` 会匹配到两个而报错，所以取最后一个（最新打开的）。 */
export function titleInput(app: AppWindow) {
  return app.locator('.protyle-title__input').last()
}

/** 正文档（排除标题那个 .protyle-wysiwyg）的段落文本 */export async function bodyText(app: AppWindow): Promise<string> {
  return app.evaluate<string>(`(()=>{
    var p=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    if(!p)return '';
    var w=[].slice.call(p.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0];
    return w?w.textContent.replace(/\u200b/g,''):'';
  })()`)
}

export async function docTitle(app: AppWindow): Promise<string> {
  const rows = await sql<{ content: string }>(
    app,
    "select content from blocks where type='d' order by created desc limit 1",
  )
  return rows[0]?.content ?? ''
}

// ---------------------------------------------------------------------------
// 编辑区输入（多段落 / 斜杠菜单 / 表格 / 图表）

/** 当前可见文档正文里的块列表（按 DOM 顺序，取 data-type 与纯文本） */
export async function bodyBlocks(app: AppWindow): Promise<{ type: string; text: string }[]> {
  return app.evaluate<{ type: string; text: string }[]>(`(()=>{
    var p=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    var w=p?[].slice.call(p.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
    if(!w) return [];
    return [].slice.call(w.children).filter(function(c){return c.getAttribute('data-node-id')}).map(function(c){
      return {type:c.getAttribute('data-type')||'', text:c.textContent.replace(/\u200b/g,'').trim()};
    });
  })()`)
}

/** 点正文第一块，把光标放进编辑器（新建文档后必须先做这一步，否则按键没有落点） */
export async function clickBody(app: AppWindow) {
  const ok = await app.evaluate<boolean>(`(()=>{
    var p=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    var w=p?[].slice.call(p.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
    if(!w) return false;
    var b=w.querySelector('[data-node-id]')||w; var r=b.getBoundingClientRect();
    if(r.width<10||r.height<5) return false;
    window.__acdeClickPt={x:Math.round(r.x+8),y:Math.round(r.y+r.height/2)};return true;
  })()`)
  if (!ok) throw new Error('编辑器里找不到可点击的块')
  const pt = await app.evaluate<{ x: number; y: number }>('window.__acdeClickPt')
  await app.mouse.click(pt.x, pt.y)
  await new Promise((r) => setTimeout(r, 350))
}

/** 轮询直到拿到非 null 的值并把它返回。
 *  注意：`expect.poll(fn).not.toBe(null)` 的返回值是 void，取不到 poll 出来的对象，
 *  所以凡是要用坐标的地方都得走这个封装。 */
export async function pollPoint(
  fn: () => Promise<{ x: number; y: number; id?: string } | null>,
  message: string,
  timeout = 8000,
) {
  let v: { x: number; y: number; id?: string } | null = null
  await expect
    .poll(
      async () => {
        v = await fn()
        return v !== null
      },
      { timeout, message },
    )
    .toBe(true)
  return v as { x: number; y: number; id?: string }
}

/** 斜杠菜单里点某个条目：输入 “/” + 关键词，再点第一个匹配项。返回条目 id。
 *  关键词用能唯一命中的短词（如 heading1 / list / check / table / chart / code）。 */
export async function slashInsert(app: AppWindow, keyword: string): Promise<string> {
  await app.keyboard.type('/')
  await expect
    .poll(
      () =>
        app.evaluate<boolean>(`[].slice.call(document.querySelectorAll('.protyle-hint.hint--menu')).some(function(h){
          var r=h.getBoundingClientRect(); return r.width>50&&getComputedStyle(h).display!=='none';
        })`),
      { timeout: 8000, message: '输入 “/” 没有弹出斜杠菜单' },
    )
    .toBe(true)

  await app.keyboard.insertText(keyword)
  const item = await pollPoint(
    () =>
      app.evaluate<{ x: number; y: number; id: string } | null>(`(()=>{
        var h=[].slice.call(document.querySelectorAll('.protyle-hint.hint--menu')).filter(function(x){
          return x.getBoundingClientRect().width>50&&getComputedStyle(x).display!=='none';})[0];
        if(!h) return null;
        var b=[].slice.call(h.querySelectorAll('button[data-slash-entry-key]')).filter(function(b){return b.getBoundingClientRect().height>0})[0];
        if(!b) return null; var r=b.getBoundingClientRect();
        return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),id:b.getAttribute('data-slash-entry-key')||''};
      })()`),
    `斜杠菜单里没有匹配 “${keyword}” 的条目`,
  )

  await app.mouse.click(item.x, item.y)
  await new Promise((r) => setTimeout(r, 900))
  return item.id ?? ''
}

/** 浮动编辑器（protyle-util，图表/公式/HTML 块的编辑面板）上某个按钮的坐标。
 *  面板可能有隐藏的历史实例，必须按「高度 > 20」挑当前那个。 */
export async function utilButton(
  app: AppWindow,
  dataType: string,
): Promise<{ x: number; y: number } | null> {
  return app.evaluate<{ x: number; y: number } | null>(`(()=>{
    var us=[].slice.call(document.querySelectorAll('.protyle-util')).filter(function(u){
      return u.getBoundingClientRect().height>20});
    if(!us.length) return null;
    var b=us[0].querySelector('[data-type=' + ${J(dataType)} + ']');
    if(!b) return null;
    var r=b.getBoundingClientRect();
    if(r.width<=0||r.height<=0) return null;
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
  })()`)
}

/** 键盘组合键（Playwright 风格，如 Control+b） */
export async function chord(app: AppWindow, keys: string) {
  await app.keyboard.press(keys)
  await new Promise((r) => setTimeout(r, 300))
}

/** 当前正文档里的表格（第一个可见表格） */
export async function tableInfo(app: AppWindow) {
  return app.evaluate<{ rows: number; cols: number; text: string; rect: number[] } | null>(`(()=>{
    var t=[].slice.call(document.querySelectorAll('.table')).filter(function(x){return x.offsetParent})[0];
    if(!t) return null;
    var trs=[].slice.call(t.querySelectorAll('tr'));
    var r=t.getBoundingClientRect();
    return {rows:trs.length, cols:trs.length?trs[0].querySelectorAll('th,td').length:0,
      text:t.textContent.replace(/\u200b/g,'').replace(/\s+/g,' ').trim(),
      rect:[Math.round(r.x),Math.round(r.y),Math.round(r.width),Math.round(r.height)]};
  })()`)
}

// ---------------------------------------------------------------------------
// 菜单 / 标签操作

/** 可见标签页的屏幕矩形（第一个 li 往往属于隐藏的布局，不能直接用 first()） */
export async function visibleTab(
  app: AppWindow,
): Promise<{ x: number; y: number; w: number; h: number } | null> {
  return app.evaluate<{ x: number; y: number; w: number; h: number } | null>(`(()=>{
    var t=[].slice.call(document.querySelectorAll('.layout-tab-bar li.item')).filter(function(t){
      var r=t.getBoundingClientRect(); return r.width>20&&r.height>0;
    })[0];
    if(!t) return null; var r=t.getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};
  })()`)
}

/** 右键点可见标签的文字区（避开右侧关闭按钮） */
export async function openTabMenu(app: AppWindow) {
  const tab = await visibleTab(app)
  if (!tab) throw new Error('标签栏里没有可见的标签')
  await app.mouse.click(tab.x + 18, tab.y + Math.round(tab.h / 2), { button: 'right' })
  await expect
    .poll(() => menuItems(app), { timeout: 8000, message: '右键标签后菜单没弹出来' })
    .not.toHaveLength(0)
}

/** 当前弹出菜单的条目文字（只取可见的那一个 #commonMenu） */
export async function menuItems(app: AppWindow): Promise<string[]> {
  return app.evaluate<string[]>(`(()=>{
    var ms=[].slice.call(document.querySelectorAll('#commonMenu')).filter(function(m){
      return getComputedStyle(m).display!=='none' && m.getBoundingClientRect().height>0;
    });
    var m=ms[0]; if(!m) return [];
    return [].slice.call(m.querySelectorAll('.b3-menu__item')).map(function(i){
      var l=i.querySelector('.b3-menu__label');
      return (l||i).textContent.trim();
    }).filter(function(t){return t&&t.length>0});
  })()`)
}

/** 按文字点菜单项 */
export async function clickMenuItem(app: AppWindow, label: string) {
  const p = await app.evaluate<{ x: number; y: number } | null>(`(()=>{
    var ms=[].slice.call(document.querySelectorAll('#commonMenu')).filter(function(m){
      return getComputedStyle(m).display!=='none';
    });
    var m=ms[0]; if(!m) return null;
    var items=[].slice.call(m.querySelectorAll('.b3-menu__item'));
    for(var i=0;i<items.length;i++){
      var l=items[i].querySelector('.b3-menu__label')||items[i];
      if(l.textContent.trim()===${J(label)}){
        var r=items[i].getBoundingClientRect();
        if(r.width<=0||r.height<=0) continue;
        return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
      }
    }
    return null;
  })()`)
  if (!p) throw new Error(`菜单里找不到「${label}」，当前是：${(await menuItems(app)).join(' / ')}`)
  await app.mouse.click(p.x, p.y)
  await new Promise((r) => setTimeout(r, 400))
}

/** 悬停到段左侧调出块标，再点开块菜单；返回块标坐标。
 *  每次调用都重新定位：Esc 之后布局会变，缓存的坐标会点空。 */
export async function openBlockMenu(
  app: AppWindow,
): Promise<{ x: number; y: number }> {
  const blk = await app.evaluate<{ x: number; y: number } | null>(`(()=>{
    var pr=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    var w=pr?[].slice.call(pr.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
    var b=w?w.querySelector('[data-node-id]'):null;
    if(!b) return null; var r=b.getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y+r.height/2)};
  })()`)
  if (!blk) throw new Error('编辑器里找不到块')

  await app.mouse.move(blk.x - 6, blk.y)
  await expect
    .poll(
      () =>
        app.evaluate<boolean>(`[].slice.call(document.querySelectorAll('.protyle-gutters')).some(function(x){
          return x.getBoundingClientRect().width>0;
        })`),
      { timeout: 8000, message: '鼠标移到块左侧，块标没出现' },
    )
    .toBe(true)

  const icon = await app.evaluate<{ x: number; y: number } | null>(`(()=>{
    var g=[].slice.call(document.querySelectorAll('.protyle-gutters')).filter(function(x){return x.getBoundingClientRect().width>0})[0];
    if(!g) return null;
    var i=[].slice.call(g.children).filter(function(c){var r=c.getBoundingClientRect();return r.width>8&&r.height>8})[0];
    if(!i) return null; var r=i.getBoundingClientRect();
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
  })()`)
  if (!icon) throw new Error('块标元素找不到')

  await app.mouse.click(icon.x, icon.y)
  await expect
    .poll(() => menuItems(app), { timeout: 8000, message: '点块标没弹出块菜单' })
    .not.toHaveLength(0)
  return icon
}

/** 工具栏上某个按钮的坐标（按 id，如 barSearch / barCommand / barMode） */export async function toolbarPoint(
  app: AppWindow,
  id: string,
): Promise<{ x: number; y: number } | null> {
  return app.evaluate<{ x: number; y: number } | null>(`(()=>{
    var el=document.getElementById(${J(id)});
    if(!el) return null; var r=el.getBoundingClientRect();
    if(r.width<=0||r.height<=0) return null;
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
  })()`)
}
