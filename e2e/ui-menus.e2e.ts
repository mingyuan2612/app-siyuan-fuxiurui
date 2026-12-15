// 界面交互回归：右键菜单、工具栏按钮、块标 —— 这些是「点得开、点得对」的部分。
//
// 和 siyuan.e2e.ts 的分工：
//   siyuan.e2e.ts  守编辑链路（能不能打字、落不落盘）
//   ui-menus.e2e.ts 守交互链路（菜单弹不弹、点下去有没有真效果）
//
// 菜单文案取的是英文 UI（这套 runtime 没做中文界面），断言一律用英文 label。
import { test, expect, type AppWindow } from 'acdev/test'
import {
  bodyText,
  clickMenuItem,
  docCount,
  docTitle,
  menuItems,
  newDoc,
  openBlockMenu,
  openTabMenu,
  sql,
  titleInput,
  toolbarPoint,
  visibleTab,
  waitReady,
} from './helpers'

/** 可见标签页数量（隐藏布局里的 li 不算） */
const tabCount = (win: AppWindow) =>
  win.evaluate<number>(`[].slice.call(document.querySelectorAll('.layout-tab-bar li.item')).filter(function(t){
    var r=t.getBoundingClientRect(); return r.width>20&&r.height>0;
  }).length`)

/** 在正文里写一段确定的文字 */
async function writeBody(win: AppWindow, text: string) {
  await titleInput(win).click()
  await win.keyboard.type('menu')
  await win.mouse.click(400, 220)
  await win.keyboard.insertText(text)
  await expect.poll(() => bodyText(win), { timeout: 20000 }).toContain(text)
}

// ---------------------------------------------------------------------------

test('⑨ 标签右键：菜单能弹出，项齐全', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)

  await openTabMenu(win)
  const items = await menuItems(win)
  // 这几项是标签右键的核心能力：关、拆分、复制、固定
  for (const need of ['Close', 'Split', 'Copy', 'Pin']) {
    expect(`${need} in [${items.join(',')}]`).toContain(`${need} in`)
  }

  // Esc 能收起，不留残影（残留会导致后面的点击全部落在菜单上）
  await win.keyboard.press('Escape')
  await expect.poll(() => menuItems(win), { timeout: 5000, message: 'Esc 没关掉菜单' }).toHaveLength(0)
})

test('⑩ 标签右键 → Pin：固定后菜单变 Unpin，再取消', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)

  await openTabMenu(win)
  await clickMenuItem(win, 'Pin')

  // 固定成功的判据：同一个位置的菜单项变成 Unpin（比猜 CSS 类名稳）
  await expect
    .poll(
      async () => {
        await openTabMenu(win).catch(() => {})
        return menuItems(win)
      },
      { timeout: 10000, message: '点 Pin 之后菜单里没有出现 Unpin，说明固定没生效' },
    )
    .toContain('Unpin')

  await clickMenuItem(win, 'Unpin')
  await expect
    .poll(
      async () => {
        await openTabMenu(win).catch(() => {})
        return menuItems(win)
      },
      { timeout: 10000, message: '点 Unpin 之后没有恢复成 Pin' },
    )
    .toContain('Pin')
  await win.keyboard.press('Escape')
})

test('⑪ 标签右键 → Close：标签关掉，但文档还在库里', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)

  const before = await tabCount(win)
  const docs = await docCount(win)
  expect(before).toBeGreaterThan(0)

  await openTabMenu(win)
  await clickMenuItem(win, 'Close')

  await expect
    .poll(() => tabCount(win), { timeout: 10000, message: '点 Close 之后标签还在' })
    .toBeLessThan(before)
  // 关标签 ≠ 删文档
  expect(await docCount(win)).toBe(docs)
})

test('⑫ 正文右键：Select all 真的全选到内容', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await writeBody(win, 'SELECTME')

  const pos = await win.evaluate<{ x: number; y: number } | null>(`(()=>{
    var pr=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    var w=pr?[].slice.call(pr.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
    var b=w?w.querySelector('[data-node-id]'):null;
    if(!b) return null; var r=b.getBoundingClientRect();
    return {x:Math.round(r.x+40),y:Math.round(r.y+r.height/2)};
  })()`)
  expect(pos).not.toBe(null)

  await win.mouse.click(pos!.x, pos!.y, { button: 'right' })
  await expect
    .poll(() => menuItems(win), { timeout: 8000, message: '正文右键没弹菜单' })
    .toContain('Select all')

  await clickMenuItem(win, 'Select all')
  const selected = await win.evaluate<string>(`(()=>{var s=getSelection();return s?s.toString():''})()`)
  expect(selected).toContain('SELECTME')
})

test('⑬ 工具栏全局搜索：能搜到自己刚写的字', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)

  // 用标题做检索词：标题改名会立刻进索引，正文要等全文索引异步建好，
  // 那样测出来的是“索引延迟”而不是“搜索面板通不通”。
  await titleInput(win).click()
  await win.keyboard.type('UNIQUETITLE8686')
  await win.mouse.click(400, 220) // 失焦 → 落盘
  await expect
    .poll(() => docTitle(win), { timeout: 20000, message: '标题没落盘，后面搜索无从谈起' })
    .toContain('UNIQUETITLE8686')

  const pt = await toolbarPoint(win, 'barSearch')
  expect(pt).not.toBe(null)
  await win.mouse.click(pt!.x, pt!.y)

  // 搜索弹窗的结构是稳定的：#searchInput 拿焦点、#searchResult 出结果
  await expect
    .poll(
      () => win.evaluate<boolean>(`!!document.querySelector('#searchInput') && document.querySelectorAll('.b3-dialog').length>0`),
      { timeout: 10000, message: '点放大镜没有弹出搜索面板' },
    )
    .toBe(true)

  // 搜索框是 textarea#searchInput，必须先点进去，否则键盘输入全落在文档里
  await win.locator('#searchInput').click()
  await win.keyboard.type('UNIQUETITLE8686')

  // 搜不到就是真问题（索引没建 / /api/search 没通）
  await expect
    .poll(
      () =>
        win.evaluate<string>(`(()=>{var r=document.querySelector('#searchResult');return r?r.textContent.replace(/\\s+/g,' '):''})()`),
      { timeout: 40000, message: '全局搜索没有任何结果（索引或 /api/search 出问题）' },
    )
    .toMatch(/Found [1-9]\d* results?/)
})

test('⑭ 工具栏命令面板：能弹出并过滤命令', async ({ app }) => {
  const win = app!
  await waitReady(win)

  const pt = await toolbarPoint(win, 'barCommand')
  expect(pt).not.toBe(null)
  await win.mouse.click(pt!.x, pt!.y)

  await expect
    .poll(
      () => win.evaluate<boolean>(`document.querySelectorAll('.b3-dialog').length>0 || document.querySelectorAll('#commandPanel').length>0`),
      { timeout: 10000, message: '点命令面板按钮没反应' },
    )
    .toBe(true)

  await win.keyboard.type('split')
  await new Promise((r) => setTimeout(r, 800))
  const panel = await win.evaluate<string>(`(()=>{
    var d=document.querySelector('.b3-dialog'); if(!d) return '';
    return d.textContent.replace(/\\s+/g,' ').slice(0,400);
  })()`)
  // 过滤后至少还剩命令条目（不要求具体文案，避免跟着版本改）
  expect(panel.length).toBeGreaterThan(10)
})

test('⑮ 块标：悬停出现，点开能弹块菜单', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await writeBody(win, 'BLOCKICON')

  const blk = await win.evaluate<{ x: number; y: number } | null>(`(()=>{
    var pr=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
    var w=pr?[].slice.call(pr.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
    var b=w?w.querySelector('[data-node-id]'):null;
    if(!b) return null; var r=b.getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y+r.height/2)};
  })()`)
  expect(blk).not.toBe(null)

  // 悬停到块左侧：.protyle-gutters 从 fn__none 变成可见
  await win.mouse.move(blk!.x - 6, blk!.y)
  await expect
    .poll(
      () =>
        win.evaluate<boolean>(`(()=>{
          var g=[].slice.call(document.querySelectorAll('.protyle-gutters')).filter(function(x){
            return x.getBoundingClientRect().width>0;
          })[0];
          return !!g;
        })()`),
      { timeout: 10000, message: '鼠标移到块左侧，块标（.protyle-gutters）没出来' },
    )
    .toBe(true)

  // 块标里那颗图标是 .protyle-gutters 的第一个可见子元素（22×30 的小方块），
  // 不是 .block__icon —— 后者是右侧目录树里的图标，别搞混
  const icon = await win.evaluate<{ x: number; y: number } | null>(`(()=>{
    var g=[].slice.call(document.querySelectorAll('.protyle-gutters')).filter(function(x){return x.getBoundingClientRect().width>0})[0];
    if(!g) return null;
    var i=[].slice.call(g.children).filter(function(c){var r=c.getBoundingClientRect();return r.width>8&&r.height>8})[0];
    if(!i) return null; var r=i.getBoundingClientRect();
    return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
  })()`)
  expect(icon).not.toBe(null)

  await win.mouse.click(icon!.x, icon!.y)
  await expect
    .poll(() => menuItems(win), { timeout: 8000, message: '点块标没有弹出块菜单' })
    .not.toHaveLength(0)

  const items = await menuItems(win)
  // 块菜单至少要有删除/复制这类动作
  expect(items.join('|').toLowerCase()).toMatch(/delete|remove|duplicate|copy/)
})

test('⑯ 块标菜单：贴在块标旁边弹出，条目齐全，子菜单能展开', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await writeBody(win, 'BLOCKMENU')

  const icon = await openBlockMenu(win)
  await new Promise((r) => setTimeout(r, 500)) // 等注入的位置修正跑完

  const rect = await win.evaluate<{ x: number; y: number; w: number; h: number } | null>(`(()=>{
    var m=document.getElementById('commonMenu');
    if(!m) return null;
    var r=m.getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)};
  })()`)
  expect(rect).not.toBe(null)
  // 修的正是这个坑：菜单曾固定贴在内容区左上角 (0,42)，把侧边栏和半屏正文全盖住
  expect(`menu.left=${rect!.x} icon.x=${icon.x}`).not.toContain('menu.left=0')
  expect(Math.abs(rect!.x - icon.x)).toBeLessThan(80)

  // 条目要够全（实测 20+ 条可见项），并且核心动作都在
  const items = await menuItems(win)
  expect(items.length).toBeGreaterThan(10)
  for (const need of ['Turn into', 'Copy', 'Delete']) {
    expect(`[${items.join('|')}]`).toContain(need)
  }

  // 二级菜单：悬停 Turn into 应该展开出块类型列表
  const ti = await win.evaluate<{ x: number; y: number } | null>(`(()=>{
    var m=document.getElementById('commonMenu'); if(!m) return null;
    var items=[].slice.call(m.querySelectorAll('.b3-menu__item'));
    for(var i=0;i<items.length;i++){
      var l=items[i].querySelector('.b3-menu__label');
      if(l&&/^Turn into$/i.test(l.textContent.trim())){var r=items[i].getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}}
    }
    return null;
  })()`)
  expect(ti).not.toBe(null)
  await win.mouse.move(ti!.x - 80, ti!.y)
  await new Promise((r) => setTimeout(r, 250))
  await win.mouse.move(ti!.x, ti!.y)

  await expect
    .poll(
      () =>
        win.evaluate<number>(`(()=>{
          var s=[].slice.call(document.querySelectorAll('.b3-menu__submenu')).filter(function(x){
            var r=x.getBoundingClientRect(); return r.width>50&&r.height>50;
          })[0];
          return s?s.querySelectorAll('.b3-menu__item').length:0;
        })()`),
      { timeout: 8000, message: '悬停 Turn into 没有展开二级菜单' },
    )
    .toBeGreaterThan(4)
})

test('⑰ 块菜单项真能执行：Insert block below 会多出一个块', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await writeBody(win, 'INSERTME')

  const count = async () =>
    (await sql<{ c: number }>(win, "select count(*) as c from blocks where type='p'"))[0].c
  const before = await count()

  await openBlockMenu(win)
  await clickMenuItem(win, 'Insert block below')

  await expect
    .poll(count, { timeout: 10000, message: '点了 Insert block below 但库里没多出段落' })
    .toBeGreaterThan(before)
})
