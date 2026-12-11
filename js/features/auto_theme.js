// ============================================================
// js/features/auto_theme.js
// 「自动」主题：从当前壁纸里取色，并逐块判断文字该用深色还是浅色。
//
//   1. 把壁纸缩成 72×N 的小图，一次性算出每块的亮度、色相；
//   2. 整套主题色：色相跟随壁纸的主色，主色亮度保证白字可读；
//   3. 直接压在壁纸上的文字区域（倒计时、时间轴、金句等）逐块取样，
//      在「近黑 / 纯白」里选对比度更高的那个，并配一圈反色光晕，
//      效果类似 iOS 底部小横条：背景越亮，字越黑。
//
// 没有设置壁纸时退回节气配色，不会把页面变成一片灰。
// ============================================================

window.App = window.App || {};

window.App.AutoTheme = {
    GRID_WIDTH: 72,
    CACHE_LIMIT: 8,

    _seq: 0,
    _cache: new Map(),
    _sample: null,
    _sampleSrc: '',
    _resizeBound: false,
    _resizeTimer: null,
    _elements: [],

    // 直接落在壁纸上的文字区域；glass 表示文字下面还有一层半透明卡片
    TARGETS: [
        { selector: '.countdown-zone .small-title', glass: 0 },
        { selector: '.countdown-zone .big-title', glass: 0 },
        { selector: '.timeline-container', glass: 0 },
        { selector: '.timeline-container .end-marker', glass: 0 },
        { selector: '.solar-term-marker', glass: 0 },
        { selector: '#goldenPhrase', glass: 0 }
    ],

    _autoVars: [
        '--auto-primary',
        '--auto-glass-rgb',
        '--auto-glass-alpha',
        '--auto-glass-soft-alpha',
        '--auto-glass-solid-alpha',
        '--auto-border'
    ],

    isActive() {
        const palette = window.App.Palette;
        if (!palette || !palette.isEnabled || !palette.isEnabled()) return false;

        const scheme = palette.getActiveScheme && palette.getActiveScheme();
        return !!(scheme && scheme.mode === 'auto');
    },

    describe() {
        const wallpaper = window.App.ThemeWallpaper;
        const data = wallpaper && wallpaper.get ? wallpaper.get() : null;
        const src = wallpaper && wallpaper.getActiveImage ? wallpaper.getActiveImage() : '';

        if (!data || !data.enabled || !src) {
            return '还没有设置壁纸，暂时沿用节气配色；选一张壁纸后会自动计算颜色。';
        }

        const name = (wallpaper.getActiveName && wallpaper.getActiveName()) ||
            data.name || '自定义壁纸';
        const sample = this._sample;
        if (!sample) return `正在分析「${name}」…`;

        const dim = Math.max(0, Math.min(0.8, (Number(data.dim) || 0) / 100));
        const effective = sample.meanLum * (1 - dim) + dim;
        const dark = effective >= 0.179;

        return `「${name}」· 平均亮度 ${Math.round(effective * 100)}% · ` +
            `${dark ? '深色文字' : '浅色文字'} · 每一块文字单独计算对比度`;
    },

    // ----------------------------------------------------------
    // 应用 / 撤销
    // ----------------------------------------------------------

    apply() {
        const seq = ++this._seq;

        if (!this.isActive()) {
            this.deactivate();
            return Promise.resolve(false);
        }

        const wallpaper = window.App.ThemeWallpaper;
        const data = wallpaper && wallpaper.get ? wallpaper.get() : null;
        const src = wallpaper && wallpaper.getActiveImage ? wallpaper.getActiveImage() : '';

        if (!data || !data.enabled || !src) {
            this.deactivate();
            window.App.ThemeBackground?.updateSeasonal?.();
            return Promise.resolve(false);
        }

        return this.sample(src)
            .then(sample => {
                if (seq !== this._seq || !this.isActive()) return false;

                this._sample = sample;
                this._sampleSrc = src;
                this.applyTheme(sample, data);
                this.refreshAdaptive();

                if (!this._resizeBound) {
                    this._resizeBound = true;
                    window.addEventListener('resize', () => this.scheduleAdaptiveRefresh());
                }

                this.refreshPaletteStatus();
                return true;
            })
            .catch(err => {
                console.warn('[AutoTheme] 壁纸分析失败，退回节气配色：', err);
                if (seq !== this._seq) return false;
                this.deactivate();
                window.App.ThemeBackground?.updateSeasonal?.();
                return false;
            });
    },

    // 壁纸换图 / 遮罩变化时由 wallpaper.js 调用
    onWallpaperChange() {
        if (!this.isActive()) return;
        this.apply();
    },

    deactivate() {
        this._seq += 1;
        this._sample = null;
        this._sampleSrc = '';

        const root = document.documentElement;
        this._autoVars.forEach(name => root.style.removeProperty(name));

        document.body?.classList.remove(
            'auto-theme',
            'auto-theme--dark-bg',
            'auto-theme--busy'
        );

        this._elements.forEach(el => {
            el.classList.remove('auto-adaptive');
            [
                '--auto-fg',
                '--auto-halo',
                '--auto-stroke',
                '--auto-glow',
                '--auto-glow-strong',
                '--auto-glow-mid'
            ].forEach(name => el.style.removeProperty(name));
        });

        this._elements = [];
    },

    // ----------------------------------------------------------
    // 整套主题色
    // ----------------------------------------------------------

    applyTheme(sample, data) {
        const theme = window.App.ThemeBackground;
        if (!theme) return;

        const H = sample.hue;
        const C = Math.max(0.03, Math.min(0.14, sample.chroma * 1.25));
        const base = { L: 0.6, C, H };

        // 先沿用节气主题的同一套公式（文字 / 卡片 / 边框的明度结构稳定）
        theme.applyTheme(base);

        const root = document.documentElement;
        const primary = this.accessiblePrimary(H, C);
        const shade = (L) => theme.cssOklch(L, Math.max(0.045, C * 0.85), H);
        const rgb = theme.cssOklchRgb(primary.L, primary.C, H);

        root.style.setProperty('--theme-primary', `rgb(${rgb.join(', ')})`);
        root.style.setProperty('--theme-primary-hover', shade(Math.max(0.34, primary.L - 0.04)));
        root.style.setProperty('--theme-primary-active', shade(Math.max(0.30, primary.L - 0.08)));
        root.style.setProperty('--theme-primary-rgb', rgb.join(', '));
        root.style.setProperty('--auto-primary', `rgb(${rgb.join(', ')})`);

        // 壁纸整体偏暗时，玻璃卡片稍微加一点不透明度，避免文字被花纹吃掉
        const dim = Math.max(0, Math.min(0.8, (Number(data.dim) || 0) / 100));
        const mean = sample.meanLum * (1 - dim) + dim;
        const busy = sample.contrast * (1 - dim) > 0.42;
        const darkBg = mean < 0.34;

        document.body?.classList.toggle('auto-theme', true);
        document.body?.classList.toggle('auto-theme--dark-bg', darkBg);
        document.body?.classList.toggle('auto-theme--busy', busy);

        // 玻璃底色带一点壁纸的色调，但接近白色，保证卡片上的深色字清楚
        const tint = sample.tint;
        const glassRgb = [
            Math.round(246 + (tint[0] - 246) * 0.12),
            Math.round(248 + (tint[1] - 248) * 0.12),
            Math.round(250 + (tint[2] - 250) * 0.12)
        ].map(v => Math.max(0, Math.min(255, v)));

        root.style.setProperty('--auto-glass-rgb', glassRgb.join(', '));
        root.style.setProperty('--auto-glass-alpha', darkBg ? '0.90' : (busy ? '0.86' : '0.82'));
        root.style.setProperty('--auto-glass-solid-alpha', darkBg ? '0.94' : (busy ? '0.92' : '0.89'));
        root.style.setProperty('--auto-glass-soft-alpha', darkBg ? '0.80' : (busy ? '0.76' : '0.70'));
        root.style.setProperty('--auto-border', theme.cssOklch(0.86, Math.min(0.05, C), H));
    },

    // 选一个和白字对比度 >= 4.5 的主色亮度；黄色等天然偏亮的色相会压暗一些
    accessiblePrimary(H, C) {
        const theme = window.App.ThemeBackground;
        let chroma = C;

        for (let L = 0.64; L >= 0.40; L -= 0.02) {
            const rgb = theme.cssOklchRgb(L, chroma, H);
            const contrast = this.contrastWithWhite(rgb);
            if (contrast >= 4.5 || L <= 0.42) {
                return { L, C: chroma };
            }
            chroma = Math.max(0.04, chroma * 0.97);
        }

        return { L: 0.42, C: Math.max(0.04, chroma) };
    },

    contrastWithWhite(rgb) {
        const lum = this.relativeLuminance(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255);
        return 1.05 / (lum + 0.05);
    },

    // ----------------------------------------------------------
    // 逐块文字对比度
    // ----------------------------------------------------------

    scheduleAdaptiveRefresh() {
        clearTimeout(this._resizeTimer);
        this._resizeTimer = setTimeout(() => {
            if (this.isActive() && this._sample) this.refreshAdaptive();
        }, 180);
    },

    refreshAdaptive() {
        if (!this._sample) return;

        const dim = Math.max(0, Math.min(0.8, (Number(window.App.ThemeWallpaper?.get()?.dim) || 0) / 100));
        const seen = new Set();

        this.TARGETS.forEach(target => {
            document.querySelectorAll(target.selector).forEach(el => {
                if (seen.has(el)) return;
                seen.add(el);

                const rect = el.getBoundingClientRect();
                if (!rect.width || !rect.height) return;

                const stats = this.regionStats(rect, this._sample, dim, target.glass);
                if (!stats) return;

                this.paintAdaptive(el, stats);
            });
        });

        // 清掉已经不存在的旧元素
        this._elements.forEach(el => {
            if (seen.has(el)) return;
            el.classList.remove('auto-adaptive');
            [
                '--auto-fg',
                '--auto-halo',
                '--auto-stroke',
                '--auto-glow',
                '--auto-glow-strong',
                '--auto-glow-mid'
            ].forEach(name => el.style.removeProperty(name));
        });

        this._elements = Array.from(seen);
    },

    paintAdaptive(el, stats) {
        if (this._elements.indexOf(el) === -1) this._elements.push(el);

        el.classList.add('auto-adaptive');
        el.style.setProperty('--auto-fg', stats.darkText ? '#11161c' : '#ffffff');

        if (stats.darkText) {
            el.style.setProperty('--auto-halo', 'rgba(255,255,255,.92)');
            el.style.setProperty('--auto-stroke', 'rgba(255,255,255,.86)');
            el.style.setProperty('--auto-glow', 'rgba(255,255,255,.50)');
            el.style.setProperty('--auto-glow-strong', 'rgba(255,255,255,.66)');
            el.style.setProperty('--auto-glow-mid', 'rgba(255,255,255,.36)');
        } else {
            el.style.setProperty('--auto-halo', 'rgba(0,0,0,.58)');
            el.style.setProperty('--auto-stroke', 'rgba(0,0,0,.48)');
            el.style.setProperty('--auto-glow', 'rgba(0,0,0,.34)');
            el.style.setProperty('--auto-glow-strong', 'rgba(0,0,0,.46)');
            el.style.setProperty('--auto-glow-mid', 'rgba(0,0,0,.24)');
        }
    },

    // 在元素矩形内取样，返回最坏情况下的对比度与选择结果
    regionStats(rect, sample, dim, glassAlpha) {
        const cols = sample.cols;
        const rows = sample.rows;
        const vw = window.innerWidth || document.documentElement.clientWidth;
        const vh = window.innerHeight || document.documentElement.clientHeight;
        if (!vw || !vh) return null;

        // background-size: cover 的映射
        const scale = Math.max(vw / cols, vh / rows);
        const drawW = cols * scale;
        const drawH = rows * scale;
        const ox = (vw - drawW) / 2;
        const oy = (vh - drawH) / 2;

        const values = [];

        for (let y = 0; y < rows; y++) {
            const sy = oy + (y + 0.5) * scale;
            if (sy < rect.top || sy > rect.bottom) continue;

            for (let x = 0; x < cols; x++) {
                const sx = ox + (x + 0.5) * scale;
                if (sx < rect.left || sx > rect.right) continue;

                const raw = sample.lum[y * cols + x];
                let effective = raw * (1 - dim) + dim;

                // 文字下面若有半透明卡片，按卡片底色再混合一次
                if (glassAlpha > 0) {
                    const glassLum = 0.96;
                    effective = effective * (1 - glassAlpha) + glassLum * glassAlpha;
                }

                values.push(effective);
            }
        }

        if (!values.length) {
            // 元素恰好落在取样网格之外时，退回整张图的平均值
            const effective = sample.meanLum * (1 - dim) + dim;
            values.push(effective);
        }

        values.sort((a, b) => a - b);
        const n = values.length;
        const darkSide = values[Math.floor((n - 1) * 0.1)];
        const lightSide = values[Math.floor((n - 1) * 0.9)];

        const blackContrast = (darkSide + 0.05) / 0.05;
        const whiteContrast = 1.05 / (lightSide + 0.05);

        return {
            darkText: blackContrast >= whiteContrast,
            blackContrast,
            whiteContrast
        };
    },

    refreshPaletteStatus() {
        const el = document.getElementById('paletteAutoStatus');
        if (el) el.textContent = this.describe();
    },

    // ----------------------------------------------------------
    // 取样
    // ----------------------------------------------------------

    sample(src) {
        if (this._cache.has(src)) return Promise.resolve(this._cache.get(src));

        return this.loadImage(src).then(img => {
            const cols = this.GRID_WIDTH;
            const rows = Math.max(12, Math.min(64, Math.round(cols * (img.naturalHeight || 9) / (img.naturalWidth || 16))));

            const canvas = document.createElement('canvas');
            canvas.width = cols;
            canvas.height = rows;

            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (!ctx) throw new Error('浏览器不支持 canvas 取样');

            ctx.drawImage(img, 0, 0, cols, rows);
            const pixels = ctx.getImageData(0, 0, cols, rows).data;

            const lum = new Float32Array(cols * rows);
            let sumLum = 0;
            let sumLum2 = 0;
            let sumR = 0;
            let sumG = 0;
            let sumB = 0;
            let hueA = 0;
            let hueB = 0;
            let hueWeight = 0;

            const count = cols * rows;

            for (let i = 0; i < count; i++) {
                const r = pixels[i * 4] / 255;
                const g = pixels[i * 4 + 1] / 255;
                const b = pixels[i * 4 + 2] / 255;

                const linR = this.linearize(r);
                const linG = this.linearize(g);
                const linB = this.linearize(b);
                const y = 0.2126 * linR + 0.7152 * linG + 0.0722 * linB;

                lum[i] = y;
                sumLum += y;
                sumLum2 += y * y;
                sumR += r;
                sumG += g;
                sumB += b;

                const l_ = Math.cbrt(0.4122214708 * linR + 0.5363325363 * linG + 0.0514459929 * linB);
                const m_ = Math.cbrt(0.2119034982 * linR + 0.6806995451 * linG + 0.1073969566 * linB);
                const s_ = Math.cbrt(0.0883024619 * linR + 0.2817188376 * linG + 0.6299787005 * linB);

                const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
                const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
                const C = Math.sqrt(A * A + B * B);

                if (C > 0.018) {
                    const w = C * C;
                    hueA += A * w;
                    hueB += B * w;
                    hueWeight += w;
                }
            }

            const meanLum = sumLum / count;
            const variance = Math.max(0, sumLum2 / count - meanLum * meanLum);
            const chroma = hueWeight > 0 ? Math.sqrt(hueA * hueA + hueB * hueB) / hueWeight : 0;

            let hue = hueWeight > 0 ? Math.atan2(hueB, hueA) * 180 / Math.PI : 120;
            if (hue < 0) hue += 360;
            if (!Number.isFinite(hue)) hue = 120;

            const sample = {
                cols,
                rows,
                lum,
                meanLum,
                contrast: Math.sqrt(variance),
                hue,
                chroma,
                tint: [
                    Math.round((sumR / count) * 255),
                    Math.round((sumG / count) * 255),
                    Math.round((sumB / count) * 255)
                ]
            };

            this._cache.set(src, sample);
            while (this._cache.size > this.CACHE_LIMIT) {
                this._cache.delete(this._cache.keys().next().value);
            }

            return sample;
        });
    },

    loadImage(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.decoding = 'async';

            // 同源图片（内置节气图 / 上传的 dataURL / 文件夹的 blobURL）可以直接取样
            if (/^https?:/i.test(src) && src.indexOf(location.origin) !== 0) {
                img.crossOrigin = 'anonymous';
            }

            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('壁纸图片无法解码'));
            img.src = src;
        });
    },

    linearize(v) {
        return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    },

    relativeLuminance(r, g, b) {
        return 0.2126 * this.linearize(r) +
            0.7152 * this.linearize(g) +
            0.0722 * this.linearize(b);
    }
};
