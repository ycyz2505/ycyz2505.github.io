// ============================================================
// 生日管理：本班出生年份、批量生日、庆祝日期、恢复蜡烛、操作日志
// 入口在管理员名单面板；所有改动记入 birthdayAudit。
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

    function pad(n) { return String(n).padStart(2, '0'); }

    function parseDate(value) {
        var m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(value || '').trim());
        if (!m) return null;
        var y = Number(m[1]);
        var mo = Number(m[2]);
        var d = Number(m[3]);
        var dt = new Date(y, mo - 1, d);
        if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
        return { year: y, month: mo, day: d, mmdd: pad(mo) + '-' + pad(d), date: y + '-' + pad(mo) + '-' + pad(d) };
    }

    function dateOf(st, birthday) {
        var year = App.Birthday.studentYear(st);
        if (!year || !birthday) return '';
        return year + '-' + birthday;
    }

    App.BirthdayAdmin = {
        el: {},
        _busy: false,
        _year: new Date().getFullYear(),

        open() {
            if (!App.Plaza || !App.Plaza.adminUnlocked) {
                App.Birthday.toast('请先解锁管理员', true);
                return;
            }

            this.el.modal = document.getElementById('birthdayAdminModal');
            this.el.content = document.getElementById('birthdayAdminContent');
            if (!this.el.modal || !this.el.content) return;

            this._year = App.Birthday.now().getFullYear();
            this.render();
            this.el.modal.classList.add('active');
        },

        close() {
            this.el.modal?.classList.remove('active');
        },

        render() {
            if (!this.el.content) return;
            var years = App.Birthday.classYears();

            this.el.content.innerHTML = '' +
                '<div class="bd-admin">' +
                    '<div class="bd-admin-head">' +
                        '<div><div class="bd-admin-kicker">管理员</div><h2>生日管理</h2></div>' +
                        '<button type="button" class="bd-admin-close" data-bd-admin-act="close">×</button>' +
                    '</div>' +
                    '<section class="bd-admin-section">' +
                        '<h3>本班出生年份</h3>' +
                        '<p class="bd-admin-hint">用于给只填了月日、没有填年份的旧生日推算年份：9 月 1 日及以前算“较晚年份”，之后算“较早年份”。</p>' +
                        '<div class="bd-admin-years">' +
                            '<label>较早年份<input type="number" min="1990" max="2020" data-bd-early value="' + years.early + '"></label>' +
                            '<label>较晚年份<input type="number" min="1990" max="2020" data-bd-late value="' + years.late + '"></label>' +
                            '<button type="button" class="primary" data-bd-admin-act="save-years">保存年份</button>' +
                        '</div>' +
                    '</section>' +
                    '<section class="bd-admin-section">' +
                        '<h3>隐藏生日启用</h3>' +
                        '<p class="bd-admin-hint">所有人生日祝福默认开启。隐藏生日在数据里是密文，需要管理员解密一次，才能生成生日页档案；解密后的日期只用于生日功能，广场仍然不显示。</p>' +
                        '<div class="bd-admin-tools">' +
                            '<button type="button" class="primary" data-bd-admin-act="enable-hidden">解密一次并全部启用</button>' +
                            '<span class="bd-admin-hidden-status" data-bd-hidden-status>' + this.hiddenState().text + '</span>' +
                        '</div>' +
                        '<div class="bd-admin-note" data-bd-hidden-note></div>' +
                    '</section>' +
                    '<section class="bd-admin-section">' +
                        '<h3>批量设置生日</h3>' +
                        '<p class="bd-admin-hint">生日必须带年份。私密生日只显示为“本人设置”，管理员不能改；批量导入会跳过这些同学。</p>' +
                        '<div class="bd-admin-tools">' +
                            '<input type="search" placeholder="搜索姓名" data-bd-search>' +
                            '<button type="button" data-bd-admin-act="export-csv">导出名单</button>' +
                            '<button type="button" data-bd-admin-act="show-csv">导入名单</button>' +
                            '<button type="button" class="primary" data-bd-admin-act="save-birthdays">保存所有生日</button>' +
                        '</div>' +
                        '<div class="bd-admin-csv" data-bd-csv hidden>' +
                            '<textarea placeholder="每行：真实姓名,YYYY-MM-DD&#10;例如：张三,2009-03-14"></textarea>' +
                            '<div class="bd-admin-csv-actions">' +
                                '<button type="button" data-bd-admin-act="apply-csv">应用导入</button>' +
                                '<button type="button" data-bd-admin-act="cancel-csv">收起</button>' +
                            '</div>' +
                            '<div class="bd-admin-note" data-bd-csv-note></div>' +
                        '</div>' +
                        '<div class="bd-admin-table-wrap">' +
                            '<table class="bd-admin-table">' +
                                '<thead><tr><th>姓名</th><th>生日（含年份）</th><th>状态</th></tr></thead>' +
                                '<tbody>' + this.birthdayRows() + '</tbody>' +
                            '</table>' +
                        '</div>' +
                        '<div class="bd-admin-note" data-bd-birthday-note></div>' +
                    '</section>' +
                    '<section class="bd-admin-section">' +
                        '<h3>庆祝日期与蜡烛</h3>' +
                        '<p class="bd-admin-hint">只改庆祝日期，不改真实生日。蜡烛被误吹后可以在这里恢复。</p>' +
                        '<div class="bd-admin-yearline">' +
                            '<label>年份<select data-bd-event-year>' + this.yearOptions() + '</select></label>' +
                        '</div>' +
                        '<div class="bd-admin-event-list">' + this.eventRows() + '</div>' +
                        '<div class="bd-admin-note" data-bd-event-note></div>' +
                    '</section>' +
                    '<section class="bd-admin-section">' +
                        '<h3>最近操作</h3>' +
                        '<div class="bd-admin-audit">' + this.auditRows() + '</div>' +
                    '</section>' +
                '</div>';

            this.bind();
        },

        bind() {
            if (!this.el.content || this._bound) return;
            this._bound = true;
            this.el.content.addEventListener('click', (e) => this.handleClick(e));
            this.el.content.addEventListener('input', (e) => {
                if (e.target.matches('[data-bd-search]')) this.filterRows(e.target.value);
            });
            this.el.content.addEventListener('change', (e) => {
                if (e.target.matches('[data-bd-event-year]')) {
                    this._year = Number(e.target.value) || this._year;
                    this.refreshEvents();
                }
            });
        },

        handleClick(e) {
            var actEl = e.target.closest('[data-bd-admin-act]');
            if (!actEl) return;
            var act = actEl.dataset.bdAdminAct;

            if (act === 'close') { this.close(); return; }
            if (act === 'save-years') { this.saveYears(); return; }
            if (act === 'enable-hidden') { this.enableHidden(); return; }
            if (act === 'save-birthdays') { this.saveBirthdays(); return; }
            if (act === 'export-csv') { this.exportCsv(); return; }
            if (act === 'show-csv') {
                var box = this.el.content.querySelector('[data-bd-csv]');
                if (box) box.hidden = !box.hidden;
                return;
            }
            if (act === 'cancel-csv') {
                var csv = this.el.content.querySelector('[data-bd-csv]');
                if (csv) csv.hidden = true;
                return;
            }
            if (act === 'apply-csv') { this.applyCsv(); return; }
            if (act === 'save-event') { this.saveEvent(actEl.dataset.id); return; }
            if (act === 'restore-candle') { this.restoreCandle(actEl.dataset.id); return; }
        },

        filterRows(q) {
            var value = String(q || '').trim().toLowerCase();
            this.el.content.querySelectorAll('.bd-admin-table tbody tr').forEach(function (tr) {
                var name = String(tr.dataset.name || '').toLowerCase();
                tr.hidden = value && name.indexOf(value) < 0;
            });
        },

        birthdayRows() {
            var students = App.Plaza ? App.Plaza.students(true) : [];
            return students.filter(function (st) { return !st.archived; }).map(function (st) {
                var hidden = st.birthdayVisible === false;
                var birthday = hidden ? '' : String(st.birthday || '');
                var value = hidden ? '' : dateOf(st, birthday);
                var year = App.Birthday.studentYear(st);
                var status = hidden
                    ? '私密 · 本人设置'
                    : (birthday ? (year ? '公开展示' : '缺少年份') : '未设置');
                return '<tr data-name="' + esc(st.realName || '') + '" data-student="' + esc(st.id) + '">' +
                    '<td>' + esc(st.realName || '') + '<small>' + esc(App.Plaza.displayName(st)) + '</small></td>' +
                    '<td>' + (hidden
                        ? '<span class="bd-admin-locked">🔒 不可由管理员修改</span>'
                        : '<input type="date" min="1990-01-01" max="2020-12-31" data-bd-birthday value="' + esc(value) + '">') +
                    '</td>' +
                    '<td><span class="bd-admin-status ' + (hidden ? 'hidden' : (birthday ? 'ok' : 'empty')) + '">' +
                        esc(status) + '</span></td>' +
                '</tr>';
            }).join('');
        },

        hiddenState() {
            var students = App.Plaza ? App.Plaza.students(true) : [];
            var hidden = students.filter(function (st) {
                return st && !st.archived && st.birthdayVisible === false && st.secret;
            });
            var profiles = App.Birthday.syncProfiles();
            var enabled = hidden.filter(function (st) {
                return profiles[st.id] && profiles[st.id].enabled;
            }).length;
            return {
                total: hidden.length,
                enabled: enabled,
                text: hidden.length
                    ? '隐藏生日 ' + hidden.length + ' 人 · 已启用 ' + enabled + ' 人'
                    : '当前没有隐藏生日'
            };
        },

        async enableHidden() {
            if (this._busy) return;
            var state = this.hiddenState();
            if (!state.total) {
                App.Birthday.toast('当前没有隐藏生日');
                return;
            }
            if (!confirm('解密并启用全部隐藏生日？\n解密后的生日/年份会写入生日档案，广场和资料页仍然不显示。')) return;

            this._busy = true;
            var note = this.el.content.querySelector('[data-bd-hidden-note]');
            if (note) note.textContent = '正在解密…';
            var result = await App.Birthday.enableAllHidden();
            this._busy = false;
            var message = result.count
                ? '已启用 ' + result.count + ' 个隐藏生日' +
                    (result.skipped ? '，' + result.skipped + ' 个因缺少管理员密钥未能解密' : '')
                : (result.skipped ? '解密失败：' + result.skipped + ' 个隐藏生日缺少管理员密钥' : '没有需要启用的隐藏生日');
            if (note) note.textContent = message;
            App.Birthday.toast(message);
            this.render();
        },

        yearOptions() {
            var now = App.Birthday.now().getFullYear();
            var out = [];
            for (var y = now + 1; y >= now - 2; y--) {
                out.push('<option value="' + y + '"' + (y === this._year ? ' selected' : '') + '>' + y + ' 年</option>');
            }
            return out.join('');
        },

        eventRows() {
            var profiles = App.Birthday.syncProfiles();
            var students = App.Plaza ? App.Plaza.students(true) : [];
            var byId = {};
            students.forEach(function (st) { byId[st.id] = st; });

            var rows = Object.keys(profiles).map((id) => {
                var profile = profiles[id];
                var st = byId[id];
                if (!st) return '';
                var event = App.Birthday.ensureEvent(profile, this._year);
                if (!event) return '';
                return '<div class="bd-admin-event" data-event="' + esc(event.id) + '">' +
                    '<div class="bd-admin-event-main">' +
                        '<strong>' + esc(App.Plaza.displayName(st)) + '</strong>' +
                        '<span>真实生日 ' + esc(profile.birthday) + ' · ' + esc(profile.birthYear) + '</span>' +
                    '</div>' +
                    '<div class="bd-admin-event-date">' +
                        '<label>庆祝日期<input type="date" data-bd-celebrate value="' + esc(event.celebrateDate) + '"></label>' +
                        '<button type="button" data-bd-admin-act="save-event" data-id="' + esc(event.id) + '">保存</button>' +
                    '</div>' +
                    '<div class="bd-admin-event-candle">' +
                        '<span class="' + (event.candleBlown ? 'blown' : 'lit') + '">' +
                            (event.candleBlown ? '蜡烛已吹灭' : '蜡烛未吹') + '</span>' +
                        (event.candleBlown
                            ? '<button type="button" data-bd-admin-act="restore-candle" data-id="' + esc(event.id) + '">恢复蜡烛</button>'
                            : '') +
                    '</div>' +
                '</div>';
            }).filter(Boolean);

            return rows.length ? rows.join('') : '<div class="bd-admin-empty">还没有可用的生日档案。</div>';
        },

        refreshEvents() {
            var box = this.el.content?.querySelector('.bd-admin-event-list');
            if (box) box.innerHTML = this.eventRows();
        },

        auditRows() {
            var data = App.Store ? App.Store.get('birthdayAudit') : null;
            var items = data && Array.isArray(data.items) ? data.items.slice(0, 60) : [];
            if (!items.length) return '<div class="bd-admin-empty">还没有生日操作记录。</div>';
            return items.map(function (item) {
                var who = item.operator && item.operator.name ? item.operator.name : '未登录';
                return '<div class="bd-admin-audit-row">' +
                    '<time>' + esc(new Date(item.ts).toLocaleString('zh-CN')) + '</time>' +
                    '<span>' + esc(who) + '</span>' +
                    '<span>' + esc(item.summary || item.action) + '</span>' +
                '</div>';
            }).join('');
        },

        async saveYears() {
            var early = Number(this.el.content.querySelector('[data-bd-early]').value);
            var late = Number(this.el.content.querySelector('[data-bd-late]').value);
            if (!(early >= 1990 && early <= 2020) || !(late >= 1990 && late <= 2020) || early === late) {
                App.Birthday.toast('年份范围不正确', true);
                return;
            }
            if (!confirm('保存本班出生年份，并重新推算未填年份的生日？')) return;

            App.Store.setSetting('classBirthYearEarly', early);
            App.Store.setSetting('classBirthYearLate', late);
            App.Birthday.syncProfiles();
            App.Birthday.audit('birthday.classYears', '设置本班出生年份为 ' + early + '–' + late, {});
            this.render();
            App.Birthday.toast('出生年份已保存');
        },

        async saveBirthdays() {
            if (this._busy) return;
            var rows = this.el.content.querySelectorAll('.bd-admin-table tbody tr');
            var changes = [];
            rows.forEach(function (tr) {
                var input = tr.querySelector('[data-bd-birthday]');
                if (!input) return;
                var st = App.Plaza.getById(tr.dataset.student);
                if (!st) return;
                var oldValue = dateOf(st, String(st.birthday || ''));
                if (input.value === oldValue) return;
                if (input.value) {
                    var parsed = parseDate(input.value);
                    if (!parsed) {
                        changes.push({ st: st, error: '日期不正确' });
                        return;
                    }
                    changes.push({ st: st, parsed: parsed });
                } else {
                    changes.push({ st: st, clear: true });
                }
            });

            var invalid = changes.filter(function (c) { return c.error; });
            if (invalid.length) {
                App.Birthday.toast(invalid.length + ' 个日期格式不正确，未保存', true);
                return;
            }
            if (!changes.length) {
                App.Birthday.toast('没有改动');
                return;
            }
            if (!confirm('保存 ' + changes.length + ' 位同学的生日？')) return;

            this._busy = true;
            var done = 0;
            for (var i = 0; i < changes.length; i++) {
                var c = changes[i];
                var result = await App.Plaza.setBirthdayFor(c.st, c.clear ? '' : c.parsed.mmdd, true, c.clear ? 0 : c.parsed.year);
                if (result.ok) done++;
            }
            this._busy = false;
            App.Birthday.syncProfiles();
            App.Birthday.audit('birthday.batchBirthdays', '批量设置生日，成功 ' + done + ' 人', {});
            this.render();
            App.Birthday.toast('已保存 ' + done + ' 位同学的生日');
        },

        exportCsv() {
            var students = App.Plaza ? App.Plaza.students(true) : [];
            var lines = students.filter(function (st) { return !st.archived && st.birthdayVisible !== false; })
                .map(function (st) {
                    var value = dateOf(st, String(st.birthday || ''));
                    return st.realName + ',' + (value || '');
                });
            var text = lines.join('\n');
            var area = this.el.content.querySelector('[data-bd-csv] textarea');
            if (area) {
                area.value = text;
                this.el.content.querySelector('[data-bd-csv]').hidden = false;
            }
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(text).then(function () {
                    App.Birthday.toast('名单已复制到剪贴板，也可以直接编辑下方文本');
                }).catch(function () {
                    App.Birthday.toast('名单已填入下方文本框');
                });
            } else {
                App.Birthday.toast('名单已填入下方文本框');
            }
        },

        async applyCsv() {
            if (this._busy) return;
            var area = this.el.content.querySelector('[data-bd-csv] textarea');
            var note = this.el.content.querySelector('[data-bd-csv-note]');
            var lines = String(area?.value || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
            if (!lines.length) {
                if (note) note.textContent = '没有内容';
                return;
            }

            var students = App.Plaza ? App.Plaza.students(true) : [];
            var byName = {};
            students.forEach(function (st) {
                if (!st.archived && st.realName) byName[st.realName] = st;
            });

            var jobs = [];
            var skipped = [];
            lines.forEach(function (line) {
                var parts = line.split(',');
                if (parts.length < 2) return;
                var name = parts[0].trim();
                var parsed = parseDate(parts[1].trim());
                var st = byName[name];
                if (!st) { skipped.push(name + '（查无此人）'); return; }
                if (st.birthdayVisible === false) { skipped.push(name + '（私密）'); return; }
                if (!parsed) { skipped.push(name + '（日期无效）'); return; }
                jobs.push({ st: st, parsed: parsed });
            });

            if (!jobs.length) {
                if (note) note.textContent = '没有可应用的条目' + (skipped.length ? '；跳过：' + skipped.join('、') : '');
                return;
            }
            if (!confirm('应用 ' + jobs.length + ' 条生日？')) return;

            this._busy = true;
            var done = 0;
            for (var i = 0; i < jobs.length; i++) {
                var r = await App.Plaza.setBirthdayFor(jobs[i].st, jobs[i].parsed.mmdd, true, jobs[i].parsed.year);
                if (r.ok) done++;
            }
            this._busy = false;
            App.Birthday.syncProfiles();
            App.Birthday.audit('birthday.importBirthdays', '导入生日名单，成功 ' + done + ' 条', {});
            this.render();
            App.Birthday.toast('已导入 ' + done + ' 条生日' + (skipped.length ? '，跳过 ' + skipped.length + ' 条' : ''));
        },

        async saveEvent(eventId) {
            var row = this.el.content.querySelector('[data-event="' + CSS.escape(eventId) + '"]');
            var input = row?.querySelector('[data-bd-celebrate]');
            var note = this.el.content.querySelector('[data-bd-event-note]');
            if (!input) return;
            var parsed = parseDate(input.value);
            if (!parsed) {
                if (note) note.textContent = '日期格式不正确';
                return;
            }
            var event = App.Birthday.eventsData().events[eventId];
            if (!event) return;
            var result = App.Birthday.setCelebrateDate(event.studentId, event.eventYear, parsed.date);
            if (!result.ok) {
                if (note) note.textContent = '保存失败：' + result.reason;
                return;
            }
            if (note) note.textContent = '已保存';
            this.refreshEvents();
            App.Birthday.toast('庆祝日期已修改');
        },

        restoreCandle(eventId) {
            var event = App.Birthday.eventsData().events[eventId];
            if (!event) return;
            if (!confirm('恢复蜡烛？页面会重新显示点燃状态。')) return;
            App.Birthday.restoreCandle(event);
            this.refreshEvents();
            this.render();
            App.Birthday.toast('蜡烛已恢复');
        }
    };
})();
