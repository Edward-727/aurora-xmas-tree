/**
 * 把当前画面导出成一张带水印的成品图（r2 的 Save Image）。
 * 必须在 render() 之后的同一个任务里读取 WebGL 画布，否则绘制缓冲会被清空。
 */

export async function saveImage(stage) {
    const gl = stage.renderer.domElement;

    stage.render(); // 重绘当前帧

    const canvas = document.createElement('canvas');
    canvas.width = gl.width;
    canvas.height = gl.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(gl, 0, 0);

    drawWatermark(ctx, canvas.width, canvas.height);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return false;

    const url = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const filename = `aurora-tree-${stamp}.png`;

    const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
        || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    let opened;
    if (isIOS) {
        opened = window.open(url, '_blank');
    } else {
        const a = document.createElement('a');
        a.download = filename;
        a.href = url;
        a.click();
        opened = true;
    }
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return Boolean(opened);
}

function drawWatermark(ctx, width, height) {
    const scale = width / 1600;
    ctx.save();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `500 ${Math.round(13 * scale)}px Cinzel, "Times New Roman", serif`;
    ctx.fillStyle = 'rgba(244, 226, 180, 0.55)';
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 8 * scale;
    try { ctx.letterSpacing = `${Math.round(3 * scale)}px`; } catch (e) { /* ignore */ }
    ctx.fillText('AURORA TREE · 星落成树', width - 26 * scale, height - 22 * scale);
    ctx.restore();
}
