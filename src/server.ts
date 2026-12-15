// SiYuan 薄后端：拉起 Go 内核并把请求反代给它。
// 内核自带 HTTP 服务并托管网页（/stage/build/app/），这里只做转发。
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer, request as httpRequest } from 'node:http'
import type { Socket } from 'node:net'
import { join } from 'node:path'

const APP_DATA = process.env.ACDE_APP_DATA || process.cwd()
const APP_SOCKETS = process.env.ACDE_APP_SOCKETS || '/tmp'
const PORT = Number(process.env.PORT || 3000)
// 用户配置根目录（HomeDir）隔离：默认 SiYuan 会把 ~/.config/siyuan（插件、图标、
// install-shared 软链等）与本机安装的正版思源共用。用 --home-dir 指到应用数据目录内，
// 让 Dopame 版的配置根与正版彻底分开（内核 SetHomeDir 会在此建 .config/siyuan/）。
const HOME_DIR = join(APP_DATA, '.siyuan-home')

// 二进制与资源随包打进 backend/ 下，用 import.meta.dir 定位（不要用 cwd）
const here = import.meta.dir ? import.meta.dir : new URL('.', import.meta.url).pathname
const WD = join(here, '..')   // 工作目录：内有 stage/ appearance/ conf/

// 按运行平台选择内核：Dopame OS 是 linux x86_64，本地 Mac M1 是 darwin arm64。
// 两个内核都随包携带，避免架构错配（darwin 二进制在 Linux 上跑不起来，反之亦然）。
function pickKernel(): string {
  const platform = process.platform
  const arch = process.arch
  const binDir = join(WD, 'bin')
  if (platform === 'linux' && arch === 'x64') {
    return join(binDir, 'siyuan-kernel-linux-x86_64')
  }
  if (platform === 'darwin' && arch === 'arm64') {
    return join(binDir, 'siyuan-kernel-darwin-arm64')
  }
  // 兜底：优先 linux x64（验收环境），其次任何带 darwin 名的内核
  console.warn(`[siyuan] 未精确匹配的平台 ${platform}/${arch}，回退到 linux-x86_64`)
  return join(binDir, 'siyuan-kernel-linux-x86_64')
}
const KERNEL = pickKernel()

let kernel: ChildProcess | null = null
let kernelPort = 0
let starting: Promise<void> | null = null

function startKernel(): Promise<void> {
  if (starting) return starting
  starting = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('kernel start timeout')), 30000)
    console.log(`[siyuan] starting kernel: ${KERNEL} (wd=${WD}, workspace=${APP_DATA}, home=${HOME_DIR})`)
    // --port 0 让内核自选空闲端口；--wd 指向资源目录；--workspace 指向数据目录
    // --home-dir 把用户配置根隔离到应用数据目录，避免与本机正版思源共用 ~/.config/siyuan
    kernel = spawn(KERNEL, [
      'serve',
      '--port', '0',
      '--wd', WD,
      '--workspace', APP_DATA,
      '--home-dir', HOME_DIR,
      '--mode', 'prod',
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      // 反代请求经过 acde runtime，内核的"本地访问检查"会判 469 Authentication failed。
      // 官方支持的环境变量，未设锁屏密码时直接放行（见 kernel CheckAuth）。
      env: { ...process.env, SIYUAN_ACCESS_AUTH_CODE_BYPASS: 'true' },
    })

    kernel.stdout?.on('data', (d) => {
      const s = d.toString()
      process.stdout.write(`[kernel] ${s}`)
      // 内核就绪时会打印监听端口，形如 "http://127.0.0.1:6806"
      const m = s.match(/127\.0\.0\.1:(\d+)/)
      if (m && !kernelPort) {
        kernelPort = Number(m[1])
        clearTimeout(timeout)
        console.log(`[siyuan] kernel ready on port ${kernelPort}`)
        resolve()
      }
    })
    kernel.stderr?.on('data', (d) => process.stderr.write(`[kernel:err] ${d}`))
    kernel.on('error', (err) => {
      clearTimeout(timeout)
      console.error(`[siyuan] kernel spawn error: ${err.message}`)
      reject(err)
    })
    kernel.on('exit', (code) => {
      console.log(`[siyuan] kernel exited: ${code}`)
      kernelPort = 0
      starting = null
    })
  })
  return starting
}

// 反代用 node:http.request，不用全局 fetch：
// 1) undici fetch 不接受 IncomingMessage 直接当 body（UND_ERR_INVALID_ARG → POST 全挂）
// 2) http.request 原生转发 Node 流，GET/POST 一视同仁，且不依赖 runtime 的 fetch 实现
// 内核按 Host/Origin/转发头判断"是否本地请求"，非本地且无锁屏密码时返回 469。
// acde runtime 可能注入 Origin / X-Forwarded-* / Sec-Fetch-Site，转发前统一规范化为本地。
function cleanHeaders(reqHeaders: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {}
  const drop = new Set([
    'origin', 'referer', 'sec-fetch-site', 'sec-fetch-mode', 'sec-fetch-dest',
    'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'forwarded',
  ])
  for (const [k, v] of Object.entries(reqHeaders)) {
    if (drop.has(k.toLowerCase())) continue
    if (typeof v === 'string') out[k] = v
    else if (Array.isArray(v)) out[k] = v.join(', ')
  }
  out.host = `127.0.0.1:${kernelPort}` // 强制本地 Host，避免 acde.local / IP 被判远程
  return out
}

// 修正 acde runtime 下静态资源的相对路径：
// SiYuan 的 index.html/window.html 用 ../../protyle/... 这种相对路径，
// 在原生桌面布局（页面位于 /stage/build/app/）下能解析到 /stage/protyle/...，
// 但 acde runtime 把页面挂在 /app/siyuan/，相对路径跳错成 /protyle/...（404）。
// 这里把落到根路径的 stage 资源补回 /stage/ 前缀。appearance 是内核独立路由，不在此列。
function normalizePath(url: string): string {
  try {
    const q = url.indexOf('?')
    const pathname = q >= 0 ? url.slice(0, q) : url
    const query = q >= 0 ? url.slice(q) : ''
    const stageNamespaces = ['/protyle/', '/build/', '/images/', '/ocr/']
    const stageFiles = ['/icon.svg', '/icon.png', '/icon-large.png', '/manifest.webmanifest', '/manifest.json', '/service-worker.js', '/favicon.ico']
    const needsStage = stageNamespaces.some((p) => pathname.startsWith(p)) ||
      stageFiles.some((f) => pathname === f)
    if (needsStage) {
      const fixed = `/stage${pathname}${query}`
      console.log(`[siyuan] path fixed: ${url} -> ${fixed}`)
      return fixed
    }
  } catch { /* 解析失败就原样转发 */ }
  return url
}

// acde runtime 的 UA 让内核前端走"浏览器模式"（body.toolbar--browser），而默认配置
// appearance.hideToolbar=true 时标签栏是浮在顶栏一层的 DOM；顶栏 #toolbar（含 #drag
// 拖拽层）在命中测试里压在标签栏之上，于是"+"、标签、标签上的关闭按钮点击全部无效。
// 这里往 HTML 里注入一条 CSS：让顶栏整体不拦事件，只保留顶栏里真正可点的条目，
// 点击就能穿透到下面的标签栏。纯 CSS，不改思源源码，hideToolbar 开关与否都成立。
//
// 第二段是字体栈修正（实测，见下）：
// 思源的主题把 --b3-font-family-emoji-reset 定义成 "Emojis Additional","Emojis Reset"，
// 并把它放在 --b3-font-family-default 的**最前面**。acde runtime 里恰好装了一个同名的
// "Emojis Additional" 字体，而它把 U+0020 也做成了字形，advance = 1.28em：
//   14px 字号下空格宽 18px（正常应 4px），于是所有拉丁文字被"每个词之间空一大截"，
//   菜单/提示条/状态栏全线变形（块菜单被撑到 680px 宽、盖住半屏）。
// 只把这一层换成思源自带的 emojis 字体（它空格 4px、表情 14px），字距立即正常，
// 表情图标仍然由 emojis 兜底渲染。--b3-font-family-emoji（图标用）保持原样不动。
const UI_FIX =
  '<style id="acde-ui-fix">#toolbar{pointer-events:none!important}' +
  '#toolbar>*:not(#drag){pointer-events:auto!important}' +
  ':root{--b3-font-family-emoji-reset:emojis!important}</style>'

// 两处 acde runtime 下的编辑器缺陷（实测，均与思源逻辑无关）：
//
// 1) 点击正文后光标落在 .protyle-wysiwyg 根节点而不是文字节点里。
//    浏览器自己知道点击处有文字（document.caretRangeFromPoint 返回 #text:N），
//    但默认的点击定位被吞掉了，选区停在根节点 offset 0。后果是输入事件打到根节点，
//    思源不认（它按块处理 input），表现就是"点不到光标、完全打不出字"。
//    修法：mouseup 之后如果选区还是元素级，就用 caretRangeFromPoint 重新落一次光标。
//
// 2) runtime 从不绘制文本光标（原生 contenteditable 也不画，截图逐帧 diff 无像素变化；
//    caret-animation:manual、caret-color、不透明外观都试过无效）。后果是"看不到光标"。
//    修法：自己画一根 2px 竖条跟随折叠选区；只在 acde UA 下启用，避免正常浏览器出现双光标。
const CARET_FIX = `<script id="acde-caret-fix">!function(){
if(window.__acdeCaret)return;window.__acdeCaret=1;
var bar=null,raf=0,ACDE=(navigator.userAgent||"").indexOf("acde")>=0;
function el(){
  if(bar)return bar;
  var s=document.createElement("style");
  s.textContent="#acde-caret{position:fixed;width:2px;border-radius:1px;pointer-events:none;z-index:2147483600;display:none;background:#222;animation:acde-caret-blink 1.06s steps(1,end) infinite}@keyframes acde-caret-blink{0%,60%{opacity:1}61%,100%{opacity:0}}";
  (document.head||document.documentElement).appendChild(s);
  bar=document.createElement("div");bar.id="acde-caret";
  (document.body||document.documentElement).appendChild(bar);
  return bar;
}
function hide(){if(bar)bar.style.display="none";}
function menuOpen(){
  var n=document.querySelectorAll(".b3-menu,.b3-dialog");
  for(var i=0;i<n.length;i++){if(n[i].offsetWidth>0||n[i].offsetHeight>0)return true;}
  return false;
}
function place(){
  var sel=window.getSelection();
  if(!sel||!sel.rangeCount||!sel.isCollapsed){hide();return;}
  var r=sel.getRangeAt(0),n=r.startContainer;
  var host=n.nodeType===3?n.parentElement:n;
  if(!host||!host.closest||!host.closest(".protyle-wysiwyg")){hide();return;}
  if(menuOpen()){hide();return;}
  var blk=host.closest("[data-node-id]")||host;
  var br=blk.getBoundingClientRect();
  if(!br||br.width<1||br.height<1){hide();return;}
  var rc=r.getBoundingClientRect(),h=rc.height,x=rc.left,y=rc.top;
  if(!h||h>br.height+4){
    var lh=parseFloat(getComputedStyle(host).lineHeight);
    h=isNaN(lh)?20:Math.min(lh,br.height);
  }
  if(!x||x<br.left-2)x=br.left+8;
  if(!y||y<br.top-2||y>br.bottom)y=br.top+Math.max(2,(br.height-h)/2);
  var b=el(),cc=getComputedStyle(host).caretColor;
  if(cc&&cc.indexOf("rgb")===0)b.style.background=cc;
  b.style.left=Math.round(x)+"px";b.style.top=Math.round(y)+"px";
  b.style.height=Math.round(h)+"px";b.style.display="block";
}
function soon(){if(raf)return;raf=setTimeout(function(){raf=0;place();},16);}
function fixClick(e){
  setTimeout(function(){
    try{
      var sel=window.getSelection();
      if(!sel||!sel.rangeCount)return;
      var r=sel.getRangeAt(0);
      if(!r.collapsed)return;
      if(r.startContainer.nodeType===3)return;
      var host=r.startContainer;
      if(!host||!host.closest||!host.closest(".protyle-wysiwyg"))return;
      if(!document.caretRangeFromPoint)return;
      var cr=document.caretRangeFromPoint(e.clientX,e.clientY);
      if(!cr||cr.startContainer.nodeType!==3)return;
      var ph=cr.startContainer.parentElement;
      if(!ph||!ph.closest||!ph.closest(".protyle-wysiwyg"))return;
      sel.removeAllRanges();sel.addRange(cr);
    }catch(err){}
  },0);
}
document.addEventListener("mouseup",function(e){
  var t=e.target;
  if(!t||!t.closest||!t.closest(".protyle-wysiwyg"))return;
  fixClick(e);
  if(ACDE)setTimeout(place,16);
},true);
document.addEventListener("selectionchange",soon,true);
document.addEventListener("input",soon,true);
document.addEventListener("keyup",soon,true);
document.addEventListener("scroll",soon,true);
window.addEventListener("resize",soon);
window.addEventListener("blur",hide);
document.addEventListener("visibilitychange",function(){if(document.hidden)hide();});
}()</script>`

// 3) 块标菜单（点段落左边那颗 ¶）会贴在内容区左上角弹出，而不是块标旁边。
//    实测：块标在 (359,213)，菜单内联样式却是 left:0px; top:42px —— 也就是
//    左边缘被算成 0（顶部 42 正好是内容区起点），结果菜单压住侧边栏和半屏正文。
//    标签右键菜单的位置是对的（left 跟着点击点走），所以不是通用的定位逻辑坏了，
//    只有块菜单这条链路拿不到锚点坐标。
//    修法：记下最后一次按下的坐标；菜单以 left<=1 出现、而按下点明显不在左边缘时，
//    把它挪到按下点旁边（并按视口夹住）。只在 acde UA 下生效，正常浏览器不动。
const MENU_FIX = `<script id="acde-menu-fix">!function(){
if(window.__acdeMenuFix)return;window.__acdeMenuFix=1;
if((navigator.userAgent||"").indexOf("acde")<0)return;
var px=-1,py=-1;
function mark(e){if(!e)return;px=e.clientX;py=e.clientY;}
document.addEventListener("pointerdown",mark,true);
document.addEventListener("mousedown",mark,true);
function clamp(v,lo,hi){return Math.min(Math.max(v,lo),Math.max(lo,hi));}
function fix(){
  var m=document.getElementById("commonMenu");
  if(!m)return;
  if(getComputedStyle(m).display==="none")return;
  var r=m.getBoundingClientRect();
  if(!(r.width>4&&r.height>4))return;
  // 位置本身就是对的（如标签右键菜单）就别动：左边留了边距，或者按下点就在左边缘
  if(r.left>1||px<60)return;
  m.style.left=clamp(px-8,8,window.innerWidth-r.width-8)+"px";
  m.style.top=clamp(py-8,8,window.innerHeight-r.height-8)+"px";
}
function soon(){setTimeout(fix,0);setTimeout(fix,60);setTimeout(fix,200);}
document.addEventListener("mouseup",soon,true);
document.addEventListener("click",soon,true);
}()</script>`

// 4) 回车后编辑器丢焦点（这是"无法换行/打完字就丢"的真根因）。
//    实测：输入 AAA → Enter → 选区 anchor 变成 DIV/1@0，而 document.activeElement
//    从 .protyle-wysiwyg 变成 .fn__flex-column（即 body 级容器），之后所有按键全部丢弃。
//    手动 w.focus() + 把 caret 塞回新段落，就能继续打字 —— 所以是纯焦点问题。
//    修法：Enter 之后连续几次检查，若"选区还在编辑器里、焦点却已经跑掉"，就把焦点
//    收回来并把 caret 落到该段落（优先取块内真实文本节点，避免落到元素级被思源丢弃）。
//    菜单/弹窗打开时不动，避免抢焦点。
const FOCUS_FIX = `<script id="acde-focus-fix">!function(){
if(window.__acdeFocusFix)return;window.__acdeFocusFix=1;
if((navigator.userAgent||"").indexOf("acde")<0)return;
function wys(){
  var l=[].slice.call(document.querySelectorAll(".protyle-wysiwyg"));
  for(var i=0;i<l.length;i++){if(l[i].offsetParent&&!l[i].closest(".protyle-title"))return l[i];}
  return null;
}
function focused(w){var a=document.activeElement;return !!(a&&(a===w||(w.contains&&w.contains(a))));}
function popupOpen(){
  var s=[".b3-menu",".b3-dialog",".protyle-hint",".protyle-util",".block__popover"];
  for(var i=0;i<s.length;i++){
    var n=document.querySelectorAll(s[i]);
    for(var j=0;j<n.length;j++){if(n[j].offsetWidth>0&&n[j].offsetHeight>0)return true;}
  }
  return false;
}
function textNodeIn(el){
  var w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT,null);
  while(w.nextNode()){var v=w.currentNode.nodeValue;if(v&&v.replace(/\\u200b/g,"").length)return w.currentNode;}
  return null;
}
function caretAt(blk){
  var b=blk.getBoundingClientRect(),r=null;
  if(document.caretRangeFromPoint&&b.width>1&&b.height>1){
    var ys=[b.top+b.height/2,b.top+Math.max(4,b.height-6)];
    for(var i=0;i<ys.length;i++){
      var c=document.caretRangeFromPoint(b.left+6,ys[i]);
      if(c&&c.startContainer.nodeType===3)return c;
    }
  }
  var t=textNodeIn(blk);
  if(t){r=document.createRange();r.setStart(t,Math.min(1,t.nodeValue.length));r.collapse(true);return r;}
  var host=blk.querySelector('[contenteditable="true"]')||blk;
  var tn=document.createTextNode("\\u200b");host.appendChild(tn);
  r=document.createRange();r.setStart(tn,1);r.collapse(true);
  return r;
}
function restore(){
  var w=wys();if(!w)return;
  if(focused(w))return;
  if(popupOpen())return;
  var sel=window.getSelection();
  if(!sel||!sel.rangeCount)return;
  var a=sel.anchorNode;
  if(!a||!w.contains(a))return;
  var host=a.nodeType===1?a:a.parentElement;
  var blk=(host&&host.closest&&host.closest("[data-node-id]"))||w.lastElementChild;
  if(!blk)return;
  try{
    var r=caretAt(blk);
    w.focus();
    sel.removeAllRanges();sel.addRange(r);
    window.__acdeFocusFixed=(window.__acdeFocusFixed||0)+1;
  }catch(e){}
}
function kick(){setTimeout(restore,0);setTimeout(restore,90);setTimeout(restore,260);}
// 斜杠菜单里点条目也一样会丢焦点：点完菜单消失、新块建好了，但 activeElement 落到 body，
// 于是「点完菜单敲的第一个字」直接丢掉（实测 LISTONE 消失、LISTTWO 在）。
// 菜单关掉之前 restore() 会因 popupOpen 自行跳过，所以这里把时间点铺得更长。
function kickLong(){[0,60,200,500,900,1400].forEach(function(d){setTimeout(restore,d);});}
document.addEventListener("click",function(e){
  var t=e.target;
  if(!t||!t.closest)return;
  if(!t.closest(".protyle-hint"))return;
  kickLong();
},true);
document.addEventListener("keydown",function(e){if(e.key==="Enter")kick();},true);
document.addEventListener("keyup",function(e){if(e.key==="Enter"||e.key==="Unidentified")kick();},true);
document.addEventListener("input",kick,true);
document.addEventListener("focusout",function(e){
  var t=e.relatedTarget;if(t&&t!==document.body&&t!==document.documentElement)return;
  setTimeout(restore,20);
},true);
}()</script>`

const HTML_PATCH = UI_FIX + CARET_FIX + MENU_FIX + FOCUS_FIX

function injectUiFix(html: string): string {
  if (html.includes('id="acde-ui-fix"')) return html
  if (html.includes('</head>')) return html.replace('</head>', `${HTML_PATCH}</head>`)
  return HTML_PATCH + html
}

function proxy(req: any, res: any): Promise<void> {
  const wantsHtml = String(req.headers['accept'] || '').includes('text/html')
  return startKernel().then(() => new Promise<void>((resolve) => {
    const headers = cleanHeaders(req.headers)
    // 文档请求不要压缩，方便在反代里改写 HTML（否则 gzip 内容无法文本注入）
    if (wantsHtml) headers['accept-encoding'] = 'identity'
    const upstreamReq = httpRequest(
      {
        host: '127.0.0.1',
        port: kernelPort,
        path: normalizePath(req.url),
        method: req.method,
        headers,
      },
      (upstreamRes) => {
        const ct = String(upstreamRes.headers['content-type'] || '')
        const encoded = upstreamRes.headers['content-encoding']
        if (ct.includes('text/html') && !encoded) {
          const chunks: Buffer[] = []
          upstreamRes.on('data', (c: Buffer) => chunks.push(c))
          upstreamRes.on('end', () => {
            const body = Buffer.from(injectUiFix(Buffer.concat(chunks).toString('utf8')), 'utf8')
            const h: Record<string, any> = { ...upstreamRes.headers }
            delete h['content-length']
            delete h['etag']
            h['content-length'] = String(body.length)
            res.writeHead(upstreamRes.statusCode || 200, h)
            res.end(body)
            resolve()
          })
          return
        }
        res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
        upstreamRes.pipe(res)
        upstreamRes.on('end', resolve)
      },
    )
    upstreamReq.on('error', (e: any) => {
      console.error(`[siyuan] proxy error: ${e.message}`)
      if (!res.headersSent) res.writeHead(502)
      res.end(`kernel proxy error: ${e.message}`)
      resolve()
    })
    req.pipe(upstreamReq) // 请求体原样流式转发，POST API 不再丢 body
  }))
}

const server = createServer((req, res) => {
  // 健康检查
  if (req.url === '/__acde_health') {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(kernelPort ? `ok (kernel :${kernelPort})` : 'starting')
    return
  }
  proxy(req, res)
})

// WebSocket 反代：SiYuan 前端靠 /ws 长连接做心跳与实时推送（notebook 变更、进度、日志等）。
// createServer 默认不处理 Upgrade 请求，会直接断开 socket —— 前端表现就是每 3 秒重连 +
// "connection to the kernel has been lost"（kernelFault1）弹窗。这里显式接管 upgrade 事件，
// 把升级请求转发给内核，拿到 101 后把两端 socket 双向桥接。
function proxyWebSocket(req: any, clientSocket: Socket, head: Buffer): void {
  startKernel().then(() => {
    const upReq = httpRequest({
      host: '127.0.0.1',
      port: kernelPort,
      path: req.url,
      method: req.method,
      headers: cleanHeaders(req.headers), // 复用头部清洗，避免 469；Upgrade 相关头原样透传
    })
    upReq.on('upgrade', (upRes, kernelSocket, kernelHead) => {
      // 把内核的 101 Switching Protocols 响应原样回给客户端
      let raw = `HTTP/1.1 ${upRes.statusCode || 101} ${upRes.statusMessage || 'Switching Protocols'}\r\n`
      for (const [k, v] of Object.entries(upRes.headers)) {
        if (typeof v === 'string') raw += `${k}: ${v}\r\n`
        else if (Array.isArray(v)) for (const item of v) raw += `${k}: ${item}\r\n`
      }
      raw += '\r\n'
      clientSocket.write(raw)
      if (kernelHead?.length) clientSocket.write(kernelHead)
      if (head?.length) kernelSocket.write(head)
      // 双向桥接 + 任一端关闭/出错就关另一端，避免悬挂连接
      kernelSocket.pipe(clientSocket)
      clientSocket.pipe(kernelSocket)
      kernelSocket.on('close', () => clientSocket.destroy())
      clientSocket.on('close', () => kernelSocket.destroy())
      kernelSocket.on('error', () => clientSocket.destroy())
      clientSocket.on('error', () => kernelSocket.destroy())
    })
    upReq.on('error', (e: any) => {
      console.error(`[siyuan] ws proxy error: ${e.message}`)
      clientSocket.destroy()
    })
    upReq.end()
  }).catch((e: any) => {
    console.error(`[siyuan] ws proxy start error: ${e.message}`)
    clientSocket.destroy()
  })
}

server.on('upgrade', (req, socket, head) => proxyWebSocket(req, socket, head))

server.listen(PORT)
console.log(`[siyuan] reverse proxy listening on ${PORT}; sockets at ${APP_SOCKETS}`)

process.on('SIGTERM', () => {
  kernel?.kill('SIGTERM')
  server.close()
})
