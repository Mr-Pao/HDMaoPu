// 画图全局canvas，依赖版本库：2.24.7
import {compressImage, sleep} from "./utils";

// 初始化canvas接口
function initCanvas(canvasId) {
  return new Promise((resolve, reject) => {
    console.log("initCanvas start");
    // 页面处于后台/节点尚未挂载时 exec 回调可能一直不触发，
    // 调用方 await 会永久挂住，这里必须有兜底结果。
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('initCanvas 超时：找不到画布节点 ' + canvasId));
    }, 10000);
    wx.createSelectorQuery()
    .select(canvasId) // 在 WXML 中填入的 id
    .fields({ node: true, size: true })
    .exec((res) => {
        console.log("initCanvas res", res);
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const node = res && res[0];
        if (!node || !node.node) {
          reject(new Error('initCanvas 失败：canvas 节点未就绪'));
          return;
        }
        // Canvas 对象
        const canvas = node.node
        // Canvas 画布的实际绘制宽高
        const renderWidth = node.width
        const renderHeight = node.height
        // Canvas 绘制上下文
        const ctx = canvas.getContext('2d')

        // 初始化画布大小
        const dpr = wx.getWindowInfo().pixelRatio
        canvas.width = renderWidth * dpr
        canvas.height = renderHeight * dpr
        ctx.scale(dpr, dpr);

        resolve({
          canvas: canvas,
          ctx: ctx
        });
    })
  })
}

// 包装一个画图接口
function drawImage(gCtx, gCanvas, imgSrc, dx, dy, weight, height) {
  console.log("drawImage", gCtx, imgSrc);
  return new Promise((resolve, reject) => {
    const image = gCanvas.createImage()
    let settled = false
    const finish = (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    // 图片加载失败或卡住时必须有结果，否则调用方 await 会永久 pending
    const timer = setTimeout(() => {
      finish(new Error(`drawImage 加载超时: ${imgSrc}`))
    }, 10000)
    image.onload = () => {
      try {
        // 清空画布
        gCtx.clearRect(0, 0, gCanvas.width, gCanvas.height)
        gCtx.drawImage(
          image,
          dx,
          dy,
          weight,
          height,
        )
        finish()
      } catch (e) {
        finish(e)
      }
    }
    image.onerror = (err) => {
      finish(new Error(`drawImage 加载失败: ${imgSrc}` + (err ? ` ${JSON.stringify(err)}` : '')))
    }
    image.src = imgSrc
  })
}

// 获得temp文件路径
async function getTempPath(gCtx, gCanvas, options) {
  let maxTry = 5;  // 重试5次
  let res = undefined;
  while (maxTry > 0 && res === undefined) {
    await sleep(200);  // 保证画图完成
    options.canvas = gCanvas;
    var tempFilePath = (await wx.canvasToTempFilePath(options)).tempFilePath;
    res = await compressImage(tempFilePath, 80);
    maxTry --;
  }
  return res;
}


module.exports = {
  initCanvas: initCanvas,
  drawImage: drawImage,
  getTempPath: getTempPath,
};
