// 编辑能力回归：文字输入（多段落/加粗/标题/列表）、表格增删改、ECharts 图表、撤销重做。
// 全部在 acde runtime 里的真实窗口上跑：按键走系统级键盘事件，点按走真实鼠标坐标。
//
// 和另外两个文件的分工：
//   siyuan.e2e.ts   守「能打开 + 能打字 + 能落盘」的最小闭环
//   ui-menus.e2e.ts 守菜单/块标这些「点得开」
//   edit-rich.e2e.ts 守「编辑出来的是不是对的东西」——块类型、格式、表格行列、图表渲染
import { test, expect, type AppWindow } from 'acdev/test'
import {
  bodyBlocks,
  bodyText,
  chord,
  clickBody,
  newDoc,
  safeReload,
  pollPoint,
  slashInsert,
  sql,
  tableInfo,
  utilButton,
  waitReady,
} from './helpers'

/** 正文所有段落拼起来（判定关键字在不在） */
const plain = async (win: AppWindow) => (await bodyBlocks(win)).map((b) => b.text).join('\n')

/** 某段文字是否已落库（索引有延迟，必须 poll） */
const inDb = (win: AppWindow, word: string) => async () => {
  const rows = await sql<{ content: string }>(
    win,
    `select content from blocks where content like '%${word}%' limit 5`,
  )
  return rows.map((r) => r.content).join('|')
}

test('⑱ 正文多段落输入：中英文 + 回车分段，逐段落库', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await win.keyboard.insertText('第一段abc')
  await win.keyboard.press('Enter')
  await win.keyboard.insertText('第二段xyz')
  await win.keyboard.press('Enter')
  await win.keyboard.insertText('THIRD123')

  await expect
    .poll(() => plain(win), { timeout: 15000, message: '回车之后打的字丢了（焦点问题）' })
    .toContain('THIRD123')
  const blocks = await bodyBlocks(win)
  // 三段各自独立成块，不是挤在一段里
  expect(blocks.filter((b) => b.type === 'NodeParagraph').length).toBeGreaterThanOrEqual(3)
  expect(blocks.map((b) => b.text).join('|')).toContain('第一段abc')
  expect(blocks.map((b) => b.text).join('|')).toContain('第二段xyz')

  // 界面对了还要落盘：三段都能在库里查到
  for (const word of ['第一段abc', '第二段xyz', 'THIRD123']) {
    await expect.poll(inDb(win, word), { timeout: 15000, message: `「${word}」没落库` }).not.toBe('')
  }
})

test('⑲ 加粗：Ctrl+B 之后输入的文字带 <strong>', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await win.keyboard.insertText('PLAINTEXT')
  await chord(win, 'Meta+b')
  await win.keyboard.insertText('BOLDWORD')
  await chord(win, 'Meta+b')

  // 注意：标题本身也是一个 .protyle-wysiwyg，且是 body 前第一个带 data-node-id 的元素，
  // 直接 querySelector 会读到空标题。必须排除 .protyle-title。
  const html = () =>
    win.evaluate<string>(`(()=>{
      var p=[].slice.call(document.querySelectorAll('.protyle')).filter(function(x){return x.offsetParent})[0];
      var w=p?[].slice.call(p.querySelectorAll('.protyle-wysiwyg')).filter(function(x){return !x.closest('.protyle-title')})[0]:null;
      var b=w?w.querySelector('[data-node-id]'):null;
      return b?b.innerHTML:'';
    })()`)
  // 思源内部不是 <strong>，而是 <span data-type="strong">
  await expect
    .poll(html, { timeout: 15000, message: 'Ctrl+B 之后输入的文字没有变成粗体' })
    .toMatch(/<span[^>]*data-type="strong"[^>]*>[^<]*BOLDWORD/)

  // 粗体状态要能落库（markdown 里是 **BOLDWORD**）
  await expect
    .poll(
      async () => {
        const rows = await sql<{ markdown: string }>(
          win,
          "select markdown from blocks where content like '%BOLDWORD%' limit 1",
        )
        return rows[0]?.markdown ?? ''
      },
      { timeout: 15000, message: '粗体没写进 markdown' },
    )
    .toContain('**BOLDWORD**')
})

test('⑳ 斜杠菜单插入标题块，落库 type=h h1', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  const id = await slashInsert(win, 'heading1')
  expect(id).toContain('heading1')
  await win.keyboard.insertText('HEADONE')

  await expect.poll(() => plain(win), { timeout: 15000 }).toContain('HEADONE')
  await expect
    .poll(
      async () => {
        const rows = await sql<{ type: string; subtype: string }>(
          win,
          "select type,subtype from blocks where content like '%HEADONE%' limit 1",
        )
        return `${rows[0]?.type ?? '?'}/${rows[0]?.subtype ?? '?'}`
      },
      { timeout: 15000, message: '标题块没有以 h/h1 落库' },
    )
    .toBe('h/h1')
})

test('㉑ 斜杠菜单插入列表与任务列表', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await slashInsert(win, 'list')
  await win.keyboard.insertText('LISTONE')
  await win.keyboard.press('Enter')
  await win.keyboard.insertText('LISTTWO')

  await expect.poll(() => plain(win), { timeout: 15000 }).toContain('LISTTWO')
  await expect
    .poll(
      async () => {
        const rows = await sql<{ content: string }>(
          win,
          "select content from blocks where type='l' limit 5",
        )
        return rows.map((r) => r.content).join('|')
      },
      { timeout: 15000, message: '列表块（type=l）没落库' },
    )
    .toContain('LISTONE')

  // 连按两次回车退出列表，再插任务列表（菜单里它的关键词是 task，条目 id 才是 check）
  await win.keyboard.press('Enter')
  await win.keyboard.press('Enter')
  await slashInsert(win, 'task')
  await win.keyboard.insertText('TASKDONE')

  await expect.poll(() => plain(win), { timeout: 15000 }).toContain('TASKDONE')
  // 任务列表项是 type=i 且带 data-task 标记
  await expect
    .poll(
      () =>
        win.evaluate<string>(`(()=>{
          var n=[].slice.call(document.querySelectorAll('[data-type="NodeListItem"]')).filter(function(x){return x.offsetParent});
          return n.map(function(x){return x.getAttribute('data-task')+'|'+x.textContent.replace(/\u200b/g,'').trim()}).join(';');
        })()`),
      { timeout: 15000, message: '任务列表项没有 data-task 标记' },
    )
    .toContain('|TASKDONE')
})

test('㉒ 表格：单元格输入、加行、刷新后内容还在', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await slashInsert(win, 'table')
  const t0 = await tableInfo(win)
  expect(`table=${t0 ? 'yes' : 'no'}`).toContain('table=yes')
  expect(t0!.cols).toBeGreaterThanOrEqual(3)

  // 单元格编辑器（.table__cell-editor）是「聚焦后才创建」的懒加载节点，
  // 一开始查它必然是空列表；真正有尺寸的是 th/td 本体，要点它。
  const cellPt = (which: 'first' | 'last') =>
    win.evaluate<{ x: number; y: number } | null>(`(()=>{
      var cs=[].slice.call(document.querySelectorAll('.table th, .table td')).filter(function(x){
        var r=x.getBoundingClientRect(); return r.width>20&&r.height>10;
      });
      if(!cs.length) return null;
      var c=cs[${which === 'first' ? 0 : 'cs.length - 1'}]; var r=c.getBoundingClientRect();
      return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
    })()`)

  const first = await cellPt('first')
  expect(first).not.toBe(null)
  await win.mouse.click(first!.x, first!.y)
  await new Promise((r) => setTimeout(r, 500))
  await win.keyboard.insertText('CELLA')
  await expect
    .poll(async () => (await tableInfo(win))?.text ?? '', { timeout: 15000, message: '单元格里的字没写进去' })
    .toContain('CELLA')

  // 最后一个单元格按 Tab：思源的表格在末格按 Tab 会往下续一行（纯键盘路径，比找悬停按钮稳）
  const rowsBefore = (await tableInfo(win))!.rows
  const last = await cellPt('last')
  expect(last).not.toBe(null)
  await win.mouse.click(last!.x, last!.y)
  await new Promise((r) => setTimeout(r, 400))
  await win.keyboard.press('Tab')

  await expect
    .poll(async () => (await tableInfo(win))?.rows ?? 0, { timeout: 10000, message: '末格按 Tab 没有加出一行' })
    .toBeGreaterThan(rowsBefore)

  // 刷新后表格和单元格内容都还在（证明真落盘，不是只改了内存）
  await safeReload(win)
  await waitReady(win)
  await expect
    .poll(async () => (await tableInfo(win))?.text ?? '', { timeout: 20000, message: '刷新后表格没了' })
    .toContain('CELLA')
})

test('㉓ 图表（ECharts）：改 option 后卡片渲染出 canvas，刷新后还在', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await slashInsert(win, 'chart')

  // 图表块插入后会弹出代码编辑浮层（protyle-util，里面是 textarea）
  const ta = await pollPoint(
    () =>
      win.evaluate<{ x: number; y: number } | null>(`(()=>{
        var t=document.querySelector('.protyle-util textarea');
        if(!t) return null; var r=t.getBoundingClientRect();
        if(r.width<50) return null;
        return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};
      })()`),
    '插入图表块后没有出现代码编辑框',
    10000,
  )

  await win.mouse.click(ta.x, ta.y)
  await new Promise((r) => setTimeout(r, 300))
  await win.keyboard.insertText(
    '{"xAxis":{"type":"category","data":["A","B","C"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[3,7,2]}]}',
  )

  // 点刷新，图表才会重新渲染
  const refresh = await utilButton(win, 'refresh')
  expect(refresh).not.toBe(null)
  await win.mouse.click(refresh!.x, refresh!.y)
  await new Promise((r) => setTimeout(r, 1500))

  // 落盘靠的是面板上的关闭按钮：Esc 在思源里是「取消」，会丢掉这次修改。
  const close = await utilButton(win, 'close')
  expect(close).not.toBe(null)
  await win.mouse.click(close!.x, close!.y)
  await new Promise((r) => setTimeout(r, 1500))

  // 关掉浮层后看卡片：ECharts 是画在 canvas 上的
  const canvasSize = () =>
    win.evaluate<number>(`(()=>{
      var c=[].slice.call(document.querySelectorAll('canvas')).filter(function(x){
        var r=x.getBoundingClientRect(); return r.width>100&&r.height>100;})[0];
      if(!c) return 0;
      var r=c.getBoundingClientRect(); return Math.round(r.width);
    })()`)
  await expect
    .poll(canvasSize, { timeout: 20000, message: '图表没有渲染出 canvas（option 没生效）' })
    .toBeGreaterThan(300)

  // 代码本身也要真进了库（markdown 里带 echarts 代码块和 option）
  await expect
    .poll(
      async () => {
        const rows = await sql<{ markdown: string }>(
          win,
          "select markdown from blocks where type='c' order by created desc limit 1",
        )
        return rows[0]?.markdown ?? ''
      },
      { timeout: 15000, message: '图表代码没写进 markdown' },
    )
    .toContain('"series"')

  // 刷新页面，图表要能从块内容里重新画出来
  await safeReload(win)
  await waitReady(win)
  await expect
    .poll(canvasSize, { timeout: 25000, message: '刷新后图表没了（代码没落盘）' })
    .toBeGreaterThan(300)
})

test('㉔ 撤销 / 重做：Ctrl+Z 撤掉，Ctrl+Shift+Z 找回', async ({ app }) => {
  const win = app!
  await waitReady(win)
  await newDoc(win)
  await clickBody(win)

  await win.keyboard.insertText('UNDOWORD')
  await expect.poll(() => plain(win), { timeout: 15000 }).toContain('UNDOWORD')

  await chord(win, 'Meta+z')
  await expect
    .poll(() => plain(win), { timeout: 10000, message: 'Ctrl+Z 没有撤销刚输入的文字' })
    .not.toContain('UNDOWORD')

  await chord(win, 'Meta+Shift+z')
  await expect
    .poll(() => plain(win), { timeout: 10000, message: 'Ctrl+Shift+Z 没有重做回来' })
    .toContain('UNDOWORD')
})
