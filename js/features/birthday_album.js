// ============================================================
// 生日相册：公开相册 / 我的照片 / 管理员管理
// 公开照片不需要密码；私密照片只允许寿星本人（广场密码）或管理员查看。
// ============================================================

window.App = window.App || {};

(function () {
    'use strict';

    var App = window.App;

    function esc(value) {
        return String(value === undefined || value === null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function dateText(ts) {
        var d = new Date(ts);
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }

    App.BirthdayAlbum = {
        el: {},
        tab: 'public',
        _owner: null,
        _admin: false,
        _busy: false,
        _cache: {},

        open() {
            this.el.modal = document.getElementById('birthdayAlbumModal');
            this.el.content = document.getElementById('birthdayAlbumContent');
            if (!this.el.modal || !this.el.content) return;

            this.tab = 'public';
            this._owner = null;
            this._admin = false;
            this._cache = {};
            this.render();
            this.el.modal.classList.add('active');
        },

        close() {
            this.el.modal?.classList.remove('active');
            this._owner = null;
            this._admin = false;
            this._cache = {};
        },

        render() {
            if (!this.el.content) return;
            this.el.content.innerHTML = '' +
                '<div class="bd-album">' +
                    '<div class="bd-album-head">' +
                        '<div><div class="bd-album-kicker">生日相册</div>' +
                            '<h2>把这一天留下来</h2></div>' +
                        '<button type="button" class="bd-album-close" data-bd-album-act="close">×</button>' +
                    '</div>' +
                    '<div class="bd-album-tabs">' +
                        '<button type="button" data-bd-album-tab="public" class="' + (this.tab === 'public' ? 'active' : '') + '">公开相册</button>' +
                        '<button type="button" data-bd-album-tab="mine" class="' + (this.tab === 'mine' ? 'active' : '') + '">我的照片</button>' +
                        '<button type="button" data-bd-album-tab="admin" class="' + (this.tab === 'admin' ? 'active' : '') + '">管理</button>' +
                    '</div>' +
                    '<div class="bd-album-body" data-bd-album-body></div>' +
                '</div>';

            this.el.content.querySelector('.bd-album').addEventListener('click', (e) => this.handleClick(e));
            this.renderBody();
        },

        handleClick(e) {
            var close = e.target.closest('[data-bd-album-act="close"]');
            if (close) { this.close(); return; }

            var tab = e.target.closest('[data-bd-album-tab]');
            if (tab) {
                this.tab = tab.dataset.bdAlbumTab;
                this.render();
                return;
            }

            var act = e.target.closest('[data-bd-album-act]');
            if (!act) {
                var photo = e.target.closest('[data-bd-photo-id]');
                if (photo) this.view(photo.dataset.bdPhotoId);
                return;
            }

            if (act.dataset.bdAlbumAct === 'verify-owner') { this.verifyOwner(); return; }
            if (act.dataset.bdAlbumAct === 'verify-admin') { this.verifyAdmin(); return; }
            if (act.dataset.bdAlbumAct === 'use-me') { this.useCurrentStudent(); return; }
            if (act.dataset.bdAlbumAct === 'export') { this.exportPhoto(act.dataset.id); return; }
            if (act.dataset.bdAlbumAct === 'delete') { this.deletePhoto(act.dataset.id); return; }
            if (act.dataset.bdAlbumAct === 'toggle') { this.togglePublic(act.dataset.id, act.dataset.public === '1'); return; }
        },

        renderBody() {
            var body = this.el.content.querySelector('[data-bd-album-body]');
            if (!body) return;
            if (this.tab === 'public') this.renderPublic(body);
            else if (this.tab === 'mine') this.renderMine(body);
            else this.renderAdmin(body);
        },

        photos() {
            return App.Birthday.photosFor(null, false);
        },

        publicPhotos() {
            return App.Birthday.photosFor(null, true);
        },

        studentName(studentId) {
            var st = App.Plaza ? App.Plaza.getById(studentId) : null;
            return st ? App.Plaza.displayName(st) : studentId;
        },

        groupByEvent(items) {
            var groups = {};
            items.forEach(function (item) {
                if (!groups[item.eventId]) groups[item.eventId] = { eventId: item.eventId, items: [] };
                groups[item.eventId].items.push(item);
            });
            return Object.keys(groups).map(function (key) {
                var group = groups[key];
                group.items.sort(function (a, b) { return b.ts - a.ts; });
                return group;
            }).sort(function (a, b) {
                return b.items[0].ts - a.items[0].ts;
            });
        },

        renderPublic(body) {
            var items = this.publicPhotos();
            if (!items.length) {
                body.innerHTML = '<div class="bd-album-empty">还没有公开的生日合照。<br>寿星拍完照后勾选“公开到相册”，就会出现在这里。</div>';
                return;
            }

            body.innerHTML = this.groupByEvent(items).map((group) => {
                var ev = App.Birthday.eventsData().events[group.eventId];
                var studentId = ev ? ev.studentId : group.items[0].studentId;
                var title = (ev ? (ev.eventYear + ' 年 · ') : '') + this.studentName(studentId);
                return '<section class="bd-album-group">' +
                    '<h3>' + esc(title) + '</h3>' +
                    '<div class="bd-album-grid">' +
                    group.items.map((p) => this.photoCard(p, false)).join('') +
                    '</div></section>';
            }).join('');

            this.loadVisibleImages(body);
        },

        photoCard(item, manage) {
            return '<figure class="bd-album-card" data-bd-photo-id="' + esc(item.id) + '">' +
                '<div class="bd-album-img" data-bd-img="' + esc(item.id) + '"></div>' +
                '<figcaption>' +
                    '<span>' + esc(this.studentName(item.studentId)) + ' · ' + esc(dateText(item.ts)) + '</span>' +
                    '<span class="bd-album-badge ' + (item.public ? 'public' : 'private') + '">' +
                        (item.public ? '公开' : '私密') + '</span>' +
                '</figcaption>' +
                (manage ? '<div class="bd-album-manage">' +
                    '<button type="button" data-bd-album-act="toggle" data-id="' + esc(item.id) + '" data-public="' + (item.public ? '1' : '0') + '">' +
                        (item.public ? '设为私密' : '公开') + '</button>' +
                    '<button type="button" data-bd-album-act="export" data-id="' + esc(item.id) + '">导出</button>' +
                    '<button type="button" class="danger" data-bd-album-act="delete" data-id="' + esc(item.id) + '">删除</button>' +
                '</div>' : '') +
            '</figure>';
        },

        async loadVisibleImages(root) {
            var cards = root.querySelectorAll('[data-bd-img]');
            for (var i = 0; i < cards.length; i++) {
                var el = cards[i];
                var item = this.photos().find((p) => p.id === el.dataset.bdImg);
                if (!item) continue;
                try {
                    var data = await this.getPhoto(item);
                    el.style.backgroundImage = 'url("' + data.dataUrl + '")';
                } catch (e) {
                    el.textContent = '照片读取失败';
                }
            }
        },

        renderMine(body) {
            if (!this._owner) {
                var students = App.Plaza ? App.Plaza.students(true) : [];
                var me = App.Plaza ? App.Plaza.me() : null;
                body.innerHTML = '' +
                    '<div class="bd-album-verify">' +
                        '<p>查看和管理自己的照片，需要验证广场密码。公开照片不用验证。</p>' +
                        '<div class="bd-album-form">' +
                            '<label>我是<select data-bd-owner>' +
                                students.filter(function (st) { return !st.archived; }).map(function (st) {
                                    return '<option value="' + esc(st.id) + '"' + (me && me.id === st.id ? ' selected' : '') + '>' +
                                        esc(App.Plaza.displayName(st)) + '（' + esc(st.realName || '') + '）</option>';
                                }).join('') +
                            '</select></label>' +
                            '<label>广场密码<input type="password" data-bd-owner-password autocomplete="current-password"></label>' +
                            '<div class="bd-album-form-actions">' +
                                (me ? '<button type="button" data-bd-album-act="use-me">用当前登录身份</button>' : '') +
                                '<button type="button" class="primary" data-bd-album-act="verify-owner">验证</button>' +
                            '</div>' +
                        '</div>' +
                        '<div class="bd-album-note" data-bd-album-note></div>' +
                    '</div>';
                return;
            }

            var items = this.photos().filter((p) => p.studentId === this._owner.id);
            body.innerHTML = '' +
                '<div class="bd-album-owner-head">' +
                    '<span>正在查看：' + esc(App.Plaza.displayName(this._owner)) + ' 的照片</span>' +
                    '<button type="button" data-bd-album-act="close-owner">退出</button>' +
                '</div>' +
                (items.length
                    ? '<div class="bd-album-grid">' + items.map((p) => this.photoCard(p, true)).join('') + '</div>'
                    : '<div class="bd-album-empty">这个生日还没有保存照片。</div>');

            this.loadVisibleImages(body);
            body.querySelector('[data-bd-album-act="close-owner"]')?.addEventListener('click', () => {
                this._owner = null;
                this.renderBody();
            });
        },

        renderAdmin(body) {
            if (!this._admin) {
                body.innerHTML = '' +
                    '<div class="bd-album-verify">' +
                        '<p>管理员可以查看、导出、删除所有照片，并调整公开状态。</p>' +
                        '<div class="bd-album-form">' +
                            '<label>管理员密码<input type="password" data-bd-admin-password autocomplete="current-password"></label>' +
                            '<button type="button" class="primary" data-bd-album-act="verify-admin">验证</button>' +
                        '</div>' +
                        '<div class="bd-album-note" data-bd-album-note></div>' +
                    '</div>';
                return;
            }

            var items = this.photos();
            body.innerHTML = '' +
                '<div class="bd-album-owner-head"><span>管理员 · 全部照片</span>' +
                    '<button type="button" data-bd-album-act="close-owner">退出管理</button></div>' +
                (items.length
                    ? '<div class="bd-album-grid">' + items.map((p) => this.photoCard(p, true)).join('') + '</div>'
                    : '<div class="bd-album-empty">还没有照片。</div>');
            this.loadVisibleImages(body);
            body.querySelector('[data-bd-album-act="close-owner"]')?.addEventListener('click', () => {
                this._admin = false;
                this.renderBody();
            });
        },

        useCurrentStudent() {
            var me = App.Plaza ? App.Plaza.me() : null;
            if (!me) {
                this.note('当前没有登录');
                return;
            }
            this._owner = me;
            this.renderBody();
        },

        async verifyOwner() {
            if (this._busy) return;
            var body = this.el.content.querySelector('[data-bd-album-body]');
            var select = body.querySelector('[data-bd-owner]');
            var password = body.querySelector('[data-bd-owner-password]')?.value || '';
            if (!select || !password.trim()) {
                this.note('请选择自己并输入广场密码');
                return;
            }

            this._busy = true;
            this.note('正在验证…');
            var result = await App.Plaza.verifyStudentPassword(select.value, password);
            this._busy = false;

            if (!result.ok) {
                this.note(result.reason === 'locked'
                    ? '输错次数太多，请等 30 秒再试'
                    : (result.reason === 'nopwd' ? '这位同学还没有设置广场密码' : '广场密码不正确'));
                return;
            }
            this._owner = App.Plaza.getById(select.value);
            this.renderBody();
        },

        async verifyAdmin() {
            if (this._busy) return;
            var body = this.el.content.querySelector('[data-bd-album-body]');
            var password = body.querySelector('[data-bd-admin-password]')?.value || '';
            if (!password.trim()) {
                this.note('请输入管理员密码');
                return;
            }

            this._busy = true;
            this.note('正在验证…');
            var result = await App.Plaza.verifyAdminPassword(password);
            this._busy = false;

            if (!result.ok) {
                this.note('管理员密码不正确');
                return;
            }
            this._admin = true;
            this.renderBody();
        },

        note(text) {
            var el = this.el.content.querySelector('[data-bd-album-note]');
            if (el) el.textContent = text;
        },

        async getPhoto(item) {
            if (this._cache[item.id]) return this._cache[item.id];
            var data = await App.Birthday.loadPhoto(item);
            if (data && data.dataUrl) this._cache[item.id] = data;
            return data;
        },

        async view(id) {
            var item = this.photos().find((p) => p.id === id);
            if (!item) return;
            // 公开照片任何人都能点开；私密照片只允许本人或管理员。
            if (!item.public &&
                !this._admin &&
                (!this._owner || this._owner.id !== item.studentId)) return;

            try {
                var data = await this.getPhoto(item);
                if (!data) return;
                var overlay = document.createElement('div');
                overlay.className = 'bd-photo-view';
                overlay.innerHTML = '<img src="' + esc(data.dataUrl) + '" alt="生日合照">' +
                    '<button type="button">×</button>';
                document.body.appendChild(overlay);
                overlay.addEventListener('click', function () { overlay.remove(); });
            } catch (e) {
                App.Birthday.toast('照片读取失败', true);
            }
        },

        async exportPhoto(id) {
            var item = this.photos().find((p) => p.id === id);
            if (!item) return;
            if (!item.public &&
                !this._admin &&
                (!this._owner || this._owner.id !== item.studentId)) return;
            try {
                var data = await this.getPhoto(item);
                if (!data || !data.dataUrl) return;
                var a = document.createElement('a');
                a.href = data.dataUrl;
                a.download = '生日合照_' + this.studentName(item.studentId) + '_' +
                    dateText(item.ts) + '.jpg';
                document.body.appendChild(a);
                a.click();
                a.remove();
            } catch (e) {
                App.Birthday.toast('导出失败', true);
            }
        },

        async deletePhoto(id) {
            var item = this.photos().find((p) => p.id === id);
            if (!item) return;
            if (!this._admin && (!this._owner || this._owner.id !== item.studentId)) return;
            if (!confirm('删除这张照片？删除后不可恢复。')) return;
            await App.Birthday.deletePhoto(item);
            delete this._cache[id];
            this.renderBody();
        },

        togglePublic(id, isPublic) {
            var item = this.photos().find((p) => p.id === id);
            if (!item) return;
            if (!this._admin && (!this._owner || this._owner.id !== item.studentId)) return;
            App.Birthday.setPhotoPublic(item, !isPublic);
            this.renderBody();
        }
    };
})();
