/** 本地字体：Great Vibes（手写祝福）+ Cinzel（拍立得烫金标题 / UI 英文） */
let done = false;

export async function ensureFonts() {
    if (done) return;
    done = true;
    const defs = [
        ['Great Vibes', 'assets/fonts/great-vibes.woff2', { weight: '400' }],
        ['Cinzel', 'assets/fonts/cinzel.woff2', { weight: '400 700' }],
    ];
    await Promise.all(defs.map(async ([family, url, desc]) => {
        try {
            const face = new FontFace(family, `url(${url})`, desc);
            await face.load();
            document.fonts.add(face);
        } catch (err) {
            console.warn('[fonts] 字体加载失败，使用系统字体兜底', family, err);
        }
    }));
    try { await document.fonts.ready; } catch (e) { /* ignore */ }
}
