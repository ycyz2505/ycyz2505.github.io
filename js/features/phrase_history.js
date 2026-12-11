// ============================================================
// js/features/phrase_history.js
// 金句轮播历史：记录近 24 小时内所有展示到金句区的句子。
//
// 数据存在 Store 的 phraseHistory 数据集（data/phraseHistory.json），
// 与 settings.json 分开，避免每次轮播都重写设置文件。
//
// 设置页采用分批渲染：一次只往 DOM 里放 60 条，滚到底再加载下一批，
// 24 小时最多 6000 条也不会把页面卡死。
// ============================================================

window.App = window.App || {};

window.App.PhraseHistory = {
    WINDOW_MS: 24 * 60 * 60 * 1000,
    // 默认 15 秒轮播时，24 小时约 5760 条；上限给足，避免文件无限增长
    MAX_ITEMS: 6000,

    SOURCE_LABELS: {
        api: '联网',
        local: '本地',
        manual: '手动',
        auto: '自动'
    },

    getData() {
        const data = window.App.Store
            ? window.App.Store.get('phraseHistory')
            : null;

        if (data && Array.isArray(data.items)) {
            return { version: 1, items: data.items };
        }
        return { version: 1, items: [] };
    },

    prune(items, now) {
        const cutoff = (now || Date.now()) - this.WINDOW_MS;
        return items.filter(item =>
            item &&
            typeof item.text === 'string' &&
            Number(item.ts) > cutoff
        );
    },

    record(text, source) {
        const value = String(text === undefined || text === null ? '' : text).trim();
        if (!value || value.indexOf('没有找到金句') !== -1) return;

        const now = Date.now();
        let items = this.prune(this.getData().items.slice(), now);

        // 同一句话在 3 秒内重复展示（例如连点）只记一次
        const last = items[items.length - 1];
        if (last && last.text === value && now - Number(last.ts) < 3000) return;

        items.push({
            text: value,
            ts: now,
            source: source || 'auto'
        });

        if (items.length > this.MAX_ITEMS) {
            items = items.slice(items.length - this.MAX_ITEMS);
        }

        if (window.App.Store) {
            window.App.Store.set('phraseHistory', { version: 1, items });
        }
    },

    // 最新的排在前面
    list() {
        return this.prune(this.getData().items.slice()).reverse();
    },

    sourceLabel(source) {
        return this.SOURCE_LABELS[source] || '自动';
    },

    // ---------- 本地金句库 ----------

    localData() {
        const data = (window.App.Store && window.App.Store.get('phrases'))
            || window.localPhrases
            || {};

        return {
            high: Array.isArray(data.high) ? data.high.slice() : [],
            medium: Array.isArray(data.medium) ? data.medium.slice() : [],
            low: Array.isArray(data.low) ? data.low.slice() : []
        };
    },

    findLocalCategory(text) {
        const value = String(text || '').trim();
        if (!value) return null;

        const data = this.localData();
        const categories = ['high', 'medium', 'low'];

        for (const key of categories) {
            if (data[key].some(item => String(item).trim() === value)) return key;
        }
        return null;
    },

    addLocal(text, category) {
        const value = String(text || '').trim();
        if (!value) return { ok: false, reason: 'empty' };

        const existing = this.findLocalCategory(value);
        if (existing) return { ok: false, reason: 'duplicate', category: existing };

        const key = category === 'high' || category === 'low' ? category : 'medium';
        const data = this.localData();
        data[key].push(value);

        if (window.App.Store) {
            window.App.Store.set('phrases', data);
        } else if (window.localPhrases) {
            // 没连上本地服务时至少让当前页面生效（刷新后会丢）
            window.localPhrases.high = data.high;
            window.localPhrases.medium = data.medium;
            window.localPhrases.low = data.low;
        }

        return { ok: true, category: key };
    }
};

window.App.ModalPhraseHistory = {
    PAGE_SIZE: 60,

    _items: [],
    _rendered: 0,
    _loadingMore: false,
    _observer: null,
    _scrollHandler: null,
    _dialog: null,
    _pending: null,
    _pendingButton: null,
    _token: 0,
    _busy: false,

    init() {
        // 设置页标签切换时由 ModalSettings 调用 onShow
    },

    onShow() {
        this.populate();
    },

    onHide() {
        this.disconnect();
        this.closeAddDialog();
    },

    // ----------------------------------------------------------
    // 分批渲染
    // ----------------------------------------------------------

    populate() {
        const container = document.getElementById('phraseHistoryList');
        if (!container) return;

        this.disconnect();

        const items = window.App.PhraseHistory.list();
        this._items = items;
        this._rendered = 0;
        this._loadingMore = false;

        container.innerHTML = '';
        container.scrollTop = 0;

        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'phrase-history-empty';
            empty.textContent = '近 24 小时还没有轮播记录';
            container.appendChild(empty);
            return;
        }

        const head = document.createElement('div');
        head.className = 'phrase-history-head';
        head.innerHTML = '近 24 小时共 <b>' + items.length + '</b> 条 · ' +
            '<span class="phrase-history-head-hint">点击任意一条可立即显示；联网金句可以验证管理员密码后加入本地库。</span>';
        container.appendChild(head);

        const footer = document.createElement('div');
        footer.className = 'phrase-history-more';

        const status = document.createElement('span');
        status.className = 'phrase-history-more-status';

        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'phrase-history-more-btn';
        moreBtn.textContent = '加载更多';
        moreBtn.addEventListener('click', () => this.loadMore());

        const sentinel = document.createElement('div');
        sentinel.className = 'phrase-history-sentinel';

        footer.appendChild(status);
        footer.appendChild(moreBtn);
        container.appendChild(sentinel);
        container.appendChild(footer);

        this._footer = footer;
        this._status = status;
        this._moreBtn = moreBtn;
        this._sentinel = sentinel;

        this.loadMore();

        // 滚到接近底部自动加载；不支持 IntersectionObserver 时退回滚动监听
        if (typeof IntersectionObserver === 'function') {
            this._observer = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) this.loadMore();
            }, {
                root: container,
                rootMargin: '400px 0px'
            });
            this._observer.observe(sentinel);
        } else {
            this._scrollHandler = () => {
                if (container.scrollTop + container.clientHeight >= container.scrollHeight - 400) {
                    this.loadMore();
                }
            };
            container.addEventListener('scroll', this._scrollHandler, { passive: true });
        }
    },

    loadMore() {
        if (this._loadingMore) return;
        if (this._rendered >= this._items.length) {
            this.updateFooter();
            return;
        }

        this._loadingMore = true;

        const container = document.getElementById('phraseHistoryList');
        if (!container || !this._footer) {
            this._loadingMore = false;
            return;
        }

        const start = this._rendered;
        const end = Math.min(this._items.length, start + this.PAGE_SIZE);
        const rows = document.createDocumentFragment();

        for (let i = start; i < end; i++) {
            rows.appendChild(this.createRow(this._items[i]));
        }

        container.insertBefore(rows, this._sentinel);
        this._rendered = end;

        this.updateFooter();

        // 先让浏览器把这一批画出来，再允许下一批
        requestAnimationFrame(() => {
            this._loadingMore = false;

            // 数据不够撑满一屏时继续补
            if (this._rendered < this._items.length &&
                container.scrollHeight <= container.clientHeight + 40) {
                this.loadMore();
            }
        });
    },

    updateFooter() {
        if (!this._status || !this._moreBtn) return;

        const done = this._rendered >= this._items.length;
        this._status.textContent = `已显示 ${this._rendered} / ${this._items.length} 条`;
        this._moreBtn.textContent = done ? '已全部显示' : '加载更多';
        this._moreBtn.disabled = done;
        this._footer.classList.toggle('done', done);
    },

    disconnect() {
        if (this._observer) {
            this._observer.disconnect();
            this._observer = null;
        }

        const container = document.getElementById('phraseHistoryList');
        if (this._scrollHandler && container) {
            container.removeEventListener('scroll', this._scrollHandler);
        }
        this._scrollHandler = null;
    },

    createRow(item) {
        const row = document.createElement('div');
        row.className = 'phrase-history-item';
        row.dataset.text = item.text;

        const meta = document.createElement('div');
        meta.className = 'phrase-history-meta';

        const time = document.createElement('span');
        time.className = 'phrase-history-time';
        time.textContent = this.formatTime(item.ts);

        const badge = document.createElement('span');
        badge.className = 'phrase-history-source';
        badge.textContent = window.App.PhraseHistory.sourceLabel(item.source);

        meta.appendChild(time);
        meta.appendChild(badge);

        if (item.source === 'api') {
            const add = document.createElement('button');
            add.type = 'button';
            add.className = 'phrase-history-add';
            add.textContent = '＋ 本地金句库';

            if (window.App.PhraseHistory.findLocalCategory(item.text)) {
                add.textContent = '已在本地库';
                add.disabled = true;
                add.classList.add('added');
            }

            add.addEventListener('click', event => {
                event.stopPropagation();
                this.openAddDialog(item, add);
            });

            meta.appendChild(add);
        }

        const text = document.createElement('div');
        text.className = 'phrase-history-text';
        text.textContent = item.text;

        row.appendChild(meta);
        row.appendChild(text);

        row.addEventListener('click', () => {
            window.App.GoldenPhrase?.updateDisplay(item.text, 'manual');
            document.getElementById('settingsModal')?.classList.remove('active');
            window.App.ModalSettings?.onClose?.();

            if (document.getElementById('goldenSwitch')?.checked &&
                window.App.GoldenPhrase) {
                window.App.GoldenPhrase.stopTimer();
                window.App.GoldenPhrase.startTimer();
            }
        });

        return row;
    },

    formatTime(ts) {
        const date = new Date(Number(ts) || Date.now());
        const pad = n => String(n).padStart(2, '0');
        return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
               `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
    },

    // ----------------------------------------------------------
    // 联网金句 → 本地金句库
    // ----------------------------------------------------------

    ensureDialog() {
        if (this._dialog && document.body.contains(this._dialog)) return this._dialog;

        const overlay = document.createElement('div');
        overlay.className = 'phrase-add-overlay';
        overlay.hidden = true;

        overlay.innerHTML = '' +
            '<div class="phrase-add-panel" role="dialog" aria-modal="true" aria-label="加入本地金句库">' +
                '<div class="phrase-add-title">加入本地金句库</div>' +
                '<div class="phrase-add-quote" id="phraseAddQuote"></div>' +
                '<label class="phrase-add-field">' +
                    '<span>放到哪一档</span>' +
                    '<select class="phrase-add-input" id="phraseAddCategory">' +
                        '<option value="high">高频（45%）</option>' +
                        '<option value="medium" selected>中频（35%）</option>' +
                        '<option value="low">低频（20%）</option>' +
                    '</select>' +
                '</label>' +
                '<label class="phrase-add-field">' +
                    '<span>管理员密码</span>' +
                    '<input type="password" class="phrase-add-input" id="phraseAddPassword" ' +
                        'placeholder="输入管理员密码后加入" autocomplete="current-password">' +
                '</label>' +
                '<div class="phrase-add-note" id="phraseAddNote"></div>' +
                '<div class="phrase-add-actions">' +
                    '<button type="button" class="palette-btn" id="phraseAddCancel">取消</button>' +
                    '<button type="button" class="palette-btn primary" id="phraseAddConfirm">验证并加入</button>' +
                '</div>' +
            '</div>';

        document.body.appendChild(overlay);
        this._dialog = overlay;

        overlay.addEventListener('click', event => {
            if (event.target === overlay) this.closeAddDialog();
        });

        overlay.querySelector('#phraseAddCancel')?.addEventListener('click', () => this.closeAddDialog());

        overlay.querySelector('#phraseAddConfirm')?.addEventListener('click', () => this.submitAdd());

        overlay.querySelector('#phraseAddPassword')?.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                this.submitAdd();
            }
        });

        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && this._dialog && !this._dialog.hidden) {
                this.closeAddDialog();
            }
        });

        return overlay;
    },

    openAddDialog(item, button) {
        if (!item || !item.text) return;

        // 先挡掉重复，省一次 PBKDF2
        if (window.App.PhraseHistory.findLocalCategory(item.text)) {
            this.flashRowButton(button, '已在本地库');
            return;
        }

        const dialog = this.ensureDialog();
        this._pending = item;
        this._pendingButton = button;
        this._token += 1;
        this._busy = false;

        dialog.querySelector('#phraseAddQuote').textContent = item.text;
        dialog.querySelector('#phraseAddCategory').value = 'medium';
        dialog.querySelector('#phraseAddPassword').value = '';
        dialog.querySelector('#phraseAddNote').textContent = '';
        dialog.querySelector('#phraseAddConfirm').disabled = false;
        dialog.querySelector('#phraseAddConfirm').textContent = '验证并加入';
        dialog.hidden = false;

        setTimeout(() => dialog.querySelector('#phraseAddPassword')?.focus(), 60);
    },

    closeAddDialog() {
        if (this._dialog) this._dialog.hidden = true;
        this._pending = null;
        this._pendingButton = null;
        this._token += 1;
        this._busy = false;
    },

    setDialogNote(text, type) {
        const note = this._dialog?.querySelector('#phraseAddNote');
        if (!note) return;
        note.textContent = text || '';
        note.className = 'phrase-add-note' + (type ? ' ' + type : '');
    },

    async submitAdd() {
        if (this._busy || !this._pending) return;

        const token = this._token;
        const item = this._pending;
        const category = this._dialog.querySelector('#phraseAddCategory').value;
        const password = this._dialog.querySelector('#phraseAddPassword').value;
        const confirm = this._dialog.querySelector('#phraseAddConfirm');
        const plaza = window.App.Plaza;

        if (!password.trim()) {
            this.setDialogNote('请输入管理员密码', 'error');
            return;
        }

        if (!plaza || !plaza.verifyAdminPassword) {
            this.setDialogNote('管理员模块还没加载完成，请稍后再试', 'error');
            return;
        }

        if (!plaza.hasAdmin()) {
            this.setDialogNote('还没有设置管理员密码，请先到「管理员」页设置', 'error');
            return;
        }

        if (window.App.PlazaCrypto && !window.App.PlazaCrypto.isAvailable()) {
            this.setDialogNote('当前浏览器不支持密码校验（需要 https 或 localhost）', 'error');
            return;
        }

        this._busy = true;
        confirm.disabled = true;
        confirm.textContent = '验证中…';
        this.setDialogNote('');

        let result;
        try {
            result = await plaza.verifyAdminPassword(password);
        } catch (err) {
            console.error('[PhraseHistory] 管理员密码校验失败:', err);
            result = { ok: false, reason: 'error' };
        }

        // 验证期间用户关掉了对话框 / 换了另一条，就不再写入
        if (token !== this._token || this._pending !== item) return;

        if (!result || !result.ok) {
            this._busy = false;
            confirm.disabled = false;
            confirm.textContent = '验证并加入';

            if (result && result.reason === 'locked') {
                this.setDialogNote('输错次数太多，请等 30 秒再试', 'error');
            } else if (result && result.reason === 'noadmin') {
                this.setDialogNote('还没有设置管理员密码，请先到「管理员」页设置', 'error');
            } else if (result && result.reason === 'error') {
                this.setDialogNote('当前浏览器不支持密码校验', 'error');
            } else {
                this.setDialogNote('管理员密码不正确', 'error');
            }
            return;
        }

        const added = window.App.PhraseHistory.addLocal(item.text, category);

        this._busy = false;

        if (!added.ok) {
            confirm.disabled = false;
            confirm.textContent = '验证并加入';

            if (added.reason === 'duplicate') {
                this.setDialogNote('这条金句已经在本地库里了', 'error');
                this.flashRowButton(this._pendingButton, '已在本地库');
            } else {
                this.setDialogNote('加入失败，请重试', 'error');
            }
            return;
        }

        const label = added.category === 'high' ? '高频' : (added.category === 'low' ? '低频' : '中频');
        this.setDialogNote(`已加入本地金句库 · ${label}`, 'success');
        confirm.textContent = '已加入';
        this.flashRowButton(this._pendingButton, '已入库');

        window.App.Plaza?.toast?.('已加入本地金句库');

        setTimeout(() => this.closeAddDialog(), 700);
    },

    flashRowButton(button, text) {
        if (!button) return;
        button.textContent = text;
        button.disabled = true;
        button.classList.add('added');
    }
};
