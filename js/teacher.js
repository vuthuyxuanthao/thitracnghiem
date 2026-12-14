import { apiRequest, getTeacherToken, setTeacherToken, downloadTeacherFile, isGasBackend } from './api.js';
import { renderReviewItemsHtml } from './student.js';
import {
  escapeHtml,
  formatDateTime,
  formatDuration,
  questionTypeLabel,
  showToast,
  openModal,
  closeModal,
  confirmDialog,
  applyThemeColor,
  copyText,
} from './utils.js';

const THEME_COLORS = ['#5e35b1', '#1a73e8', '#0f9d58', '#d93025', '#e65100', '#00838f'];
const TEACHER_CACHE_TTL_MS = 20000;
const TEACHER_CACHE_PREFIX = 'exam_tc_v1_';

function readTeacherCache(key) {
  try {
    const raw = sessionStorage.getItem(`${TEACHER_CACHE_PREFIX}${key}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeTeacherCache(key, data) {
  try {
    sessionStorage.setItem(
      `${TEACHER_CACHE_PREFIX}${key}`,
      JSON.stringify({ fetchedAt: Date.now(), data })
    );
  } catch {
    // Ignore storage quota overflow
  }
}

function clearTeacherCaches() {
  try {
    const keysToRemove = [];
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith(TEACHER_CACHE_PREFIX)) keysToRemove.push(k);
    }
    keysToRemove.forEach((k) => sessionStorage.removeItem(k));
  } catch {
    // Ignore sessionStorage error
  }
}

function computeLocalSubmissionStats(rows) {
  const count = rows.length;
  if (count === 0) {
    return { count: 0, avgScore10: 0, maxScore10: 0, minScore10: 0, passRate: 0 };
  }
  let sum = 0;
  let max = -Infinity;
  let min = Infinity;
  let pass = 0;
  for (const r of rows) {
    const sc = Number(r.score10) || 0;
    sum += sc;
    if (sc > max) max = sc;
    if (sc < min) min = sc;
    if (sc >= 5) pass++;
  }
  const round2 = (n) => Math.round(n * 100) / 100;
  return {
    count,
    avgScore10: round2(sum / count),
    maxScore10: round2(max),
    minScore10: round2(min),
    passRate: round2((pass / count) * 100),
  };
}

function buildSttLookupFromClasses(classes) {
  const map = new Map();
  (classes || []).forEach((cls) => {
    (cls.students || []).forEach((stu, idx) => {
      map.set(String(stu.id), idx + 1);
    });
  });
  return map;
}

function filterAndSortSubmissionsLocal(baseRows, { examId, className, searchText, sortMode, sttLookup }) {
  const clsLower = String(className || '').trim().toLowerCase();
  const qLower = String(searchText || '').trim().toLowerCase();
  const filtered = baseRows.filter((r) => {
    if (examId && String(r.examId) !== String(examId)) return false;
    if (clsLower && String(r.studentClass || '').toLowerCase() !== clsLower) return false;
    if (qLower) {
      const hay = `${r.studentName || ''} ${r.studentCode || ''} ${r.studentClass || ''}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const getOrder = (r) => {
    if (r.studentOrder !== null && r.studentOrder !== undefined) return Number(r.studentOrder);
    if (sttLookup && r.studentId && sttLookup.has(String(r.studentId))) {
      return sttLookup.get(String(r.studentId));
    }
    return 999999;
  };

  filtered.sort((a, b) => {
    if (sortMode === 'time') {
      return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
    }
    const cmpCls = String(a.studentClass || '').localeCompare(String(b.studentClass || ''), 'vi');
    if (cmpCls !== 0) return cmpCls;
    if (sortMode !== 'name') {
      const sttA = getOrder(a);
      const sttB = getOrder(b);
      if (sttA !== sttB) return sttA - sttB;
    }
    const cmpName = String(a.studentName || '').localeCompare(String(b.studentName || ''), 'vi');
    if (cmpName !== 0) return cmpName;
    return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
  });

  return filtered;
}

/**
 * Entry point for the Teacher Portal.
 * @param {HTMLElement} app
 */
export async function renderTeacherPortal(app) {
  applyThemeColor('#5e35b1');
  document.body.classList.add('teacher-mode');

  const token = getTeacherToken();
  if (!token) {
    renderTeacherLogin(app);
    return;
  }

  try {
    const me = await apiRequest('/api/teacher/me', { auth: true });
    renderTeacherWorkspace(app, me.serverUrls || [], me.spreadsheetUrl || '');
  } catch {
    renderTeacherLogin(app);
  }
}

function renderTeacherLogin(app) {
  app.innerHTML = `
    <div class="form-container" style="max-width:460px;margin-top:24px;">
      <div class="card form-header-card">
        <h1 class="exam-title" style="font-size:22px;">Đăng nhập Cổng Giáo viên</h1>
        <p class="muted" style="margin:6px 0 16px;">
          Quản lý Lớp &amp; Học sinh (Khối 3, 4, 5), mở lớp vào thi, soạn đề và lưu bảng điểm / bài làm theo lớp.
        </p>
        <form id="teacher-login-form" style="display:flex;flex-direction:column;gap:14px;">
          <div class="field">
            <label for="teacher-pin-input">Mã PIN giáo viên</label>
            <input id="teacher-pin-input" type="password" class="input" placeholder="Nhập mã PIN" autocomplete="current-password" required />
            <small class="muted">Mã PIN mặc định ban đầu là <strong>123456</strong> (có thể đổi trong Cài đặt).</small>
          </div>
          <button type="submit" class="btn btn-primary btn-lg">Đăng nhập</button>
        </form>
      </div>
    </div>
  `;

  const input = document.getElementById('teacher-pin-input');
  input?.focus();

  document.getElementById('teacher-login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const data = await apiRequest('/api/teacher/login', {
        method: 'POST',
        body: { pin: input.value },
      });
      setTeacherToken(data.token);
      showToast('Đăng nhập giáo viên thành công!', 'success');
      renderTeacherWorkspace(app, data.serverUrls || [], data.spreadsheetUrl || '');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

function renderTeacherWorkspace(app, serverUrls, spreadsheetUrl = '') {
  const cachedClasses = readTeacherCache('classes');
  const cachedExams = readTeacherCache('exams');
  const cachedAllSubs = readTeacherCache('subs_ALL');

  const state = {
    tab: 'exams', // 'exams' | 'classes' | 'submissions' | 'settings'
    editingExam: null,
    exams: cachedExams?.data || [],
    examsFetchedAt: cachedExams?.fetchedAt || 0,
    classes: cachedClasses?.data || [],
    classesFetchedAt: cachedClasses?.fetchedAt || 0,
    classSearchText: '',
    selectedExamId: '',
    selectedClass: '',
    searchText: '',
    sortMode: 'class', // 'class' | 'time'
    submissionsByExam: cachedAllSubs ? { ALL: cachedAllSubs } : {},
    qStatsByScope: {},
    prefetchStarted: false,
  };

  function invalidateClassCache() {
    state.classesFetchedAt = 0;
  }

  function invalidateExamCache() {
    state.examsFetchedAt = 0;
  }

  function invalidateSubmissionsCache(examId = '') {
    if (!examId) {
      state.submissionsByExam = {};
      state.qStatsByScope = {};
      try {
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith(`${TEACHER_CACHE_PREFIX}subs_`)) sessionStorage.removeItem(k);
        }
      } catch {}
    } else {
      delete state.submissionsByExam[examId];
      delete state.submissionsByExam.ALL;
      Object.keys(state.qStatsByScope).forEach((k) => {
        if (k.startsWith(`${examId}::`)) delete state.qStatsByScope[k];
      });
    }
  }

  let classesPromise = null;
  async function refreshClasses(force = false) {
    if (!force && state.classes.length > 0 && Date.now() - state.classesFetchedAt < TEACHER_CACHE_TTL_MS) {
      return state.classes;
    }
    if (classesPromise && !force) return classesPromise;
    classesPromise = apiRequest('/api/teacher/classes', { auth: true })
      .then((res) => {
        state.classes = res.classes || [];
        state.classesFetchedAt = Date.now();
        writeTeacherCache('classes', state.classes);
        return state.classes;
      })
      .finally(() => {
        classesPromise = null;
      });
    return classesPromise;
  }

  let examsPromise = null;
  async function refreshExams(force = false) {
    if (!force && state.exams.length > 0 && Date.now() - state.examsFetchedAt < TEACHER_CACHE_TTL_MS) {
      return state.exams;
    }
    if (examsPromise && !force) return examsPromise;
    examsPromise = apiRequest('/api/teacher/exams', { auth: true })
      .then((res) => {
        state.exams = res.exams || [];
        state.examsFetchedAt = Date.now();
        writeTeacherCache('exams', state.exams);
        return state.exams;
      })
      .finally(() => {
        examsPromise = null;
      });
    return examsPromise;
  }

  function getCachedSubsEntry(examId) {
    const key = examId || 'ALL';
    if (state.submissionsByExam[key]) return state.submissionsByExam[key];
    const stored = readTeacherCache(`subs_${key}`);
    if (stored) {
      state.submissionsByExam[key] = stored;
      return stored;
    }
    return null;
  }

  async function fetchSubmissionsForExam(examId = '', force = false) {
    const key = examId || 'ALL';
    const existing = getCachedSubsEntry(examId);
    if (!force && existing && Date.now() - existing.fetchedAt < TEACHER_CACHE_TTL_MS) {
      return existing.data;
    }
    const params = new URLSearchParams();
    if (examId) params.set('examId', examId);
    params.set('sort', 'class');
    const data = await apiRequest(`/api/teacher/submissions?${params.toString()}`, { auth: true });
    const entry = { fetchedAt: Date.now(), data };
    state.submissionsByExam[key] = entry;
    if (examId && data.questionStats) {
      state.qStatsByScope[`${examId}::`] = data.questionStats;
    }
    writeTeacherCache(`subs_${key}`, data);
    return data;
  }

  function warmSubmissionsInBackground() {
    if (state.prefetchStarted) return;
    state.prefetchStarted = true;
    const allEntry = getCachedSubsEntry('');
    if (allEntry && Date.now() - allEntry.fetchedAt < TEACHER_CACHE_TTL_MS) return;
    setTimeout(() => {
      if (state.tab === 'exams' && !state.editingExam) {
        fetchSubmissionsForExam('', false).catch(() => {});
      }
    }, 150);
  }

  async function renderShell() {
    if (state.editingExam) {
      if (state.classes.length === 0) {
        await refreshClasses().catch(() => {});
      }
      renderExamBuilder(app, state.editingExam, state.classes, {
        onCancel: () => {
          state.editingExam = null;
          renderShell();
        },
        onSaved: () => {
          state.editingExam = null;
          invalidateExamCache();
          invalidateSubmissionsCache();
          state.tab = 'exams';
          renderShell();
        },
      });
      return;
    }

    app.innerHTML = `
      <div class="wide-container">
        <div class="toolbar">
          <div>
            <h1 style="margin:0;font-size:24px;">Không gian Giáo viên</h1>
            <p class="muted" style="margin:2px 0 0;">Quản lý Lớp 3-4-5, mở lớp vào thi, soạn đề theo điểm từng câu và lưu bài làm theo Lớp</p>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-primary" id="new-exam-btn">+ Tạo đề thi mới</button>
            <button type="button" class="btn btn-secondary" id="teacher-logout-btn">Đăng xuất</button>
          </div>
        </div>

        <div class="teacher-tabs" role="tablist">
          <button type="button" class="tab-btn ${state.tab === 'exams' ? 'active' : ''}" data-tab="exams">Đề thi &amp; Mở lớp thi</button>
          <button type="button" class="tab-btn ${state.tab === 'classes' ? 'active' : ''}" data-tab="classes">Lớp &amp; Danh sách HS</button>
          <button type="button" class="tab-btn ${state.tab === 'submissions' ? 'active' : ''}" data-tab="submissions">Điểm &amp; Bài làm theo Lớp</button>
          <button type="button" class="tab-btn ${state.tab === 'settings' ? 'active' : ''}" data-tab="settings">Chia sẻ LAN &amp; Cài đặt</button>
        </div>

        <div id="teacher-tab-body"></div>
      </div>
    `;

    document.getElementById('new-exam-btn').addEventListener('click', () => {
      state.editingExam = createBlankExam();
      renderShell();
    });

    document.getElementById('teacher-logout-btn').addEventListener('click', async () => {
      await apiRequest('/api/teacher/logout', { method: 'POST', auth: true }).catch(() => {});
      clearTeacherCaches();
      setTeacherToken('');
      showToast('Đã đăng xuất.', 'info');
      renderTeacherLogin(app);
    });

    app.querySelectorAll('[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.tab = btn.dataset.tab;
        renderShell();
      });
    });

    const bodyEl = document.getElementById('teacher-tab-body');
    if (state.tab === 'exams') {
      await loadAndRenderExamsTab(bodyEl);
    } else if (state.tab === 'classes') {
      await loadAndRenderClassesTab(bodyEl);
    } else if (state.tab === 'submissions') {
      await loadAndRenderSubmissionsTab(bodyEl);
    } else {
      renderSettingsTab(bodyEl, serverUrls, spreadsheetUrl);
    }
  }

  /**
   * Quick bar allowing the teacher to open/close which class is currently taking the exam.
   */
  function renderActiveClassQuickBar(classes) {
    if (!classes || classes.length === 0) {
      return `
        <div class="card" style="background:var(--warning-bg);border-color:#f9ab00;">
          <strong>Chưa có lớp học nào.</strong> Hãy vào mục <em>Lớp &amp; Danh sách HS</em> để thêm lớp (3, 4, 5) và danh sách học sinh trước khi cho học sinh vào thi.
        </div>
      `;
    }
    const openNames = classes.filter((c) => c.isOpenForExam).map((c) => c.name);
    return `
      <div class="card">
        <div class="toolbar" style="margin-bottom:10px;">
          <div>
            <strong>Điều khiển Lớp được phép vào thi</strong>
            <div class="muted">
              ${
                openNames.length > 0
                  ? `Đang mở vào thi: <strong>${openNames.map(escapeHtml).join(', ')}</strong>`
                  : 'Hiện chưa có lớp nào được mở vào thi — bấm chọn lớp để mở.'
              }
            </div>
          </div>
          <span class="chip info">Đến tiết lớp nào, bấm "Chỉ mở lớp này"</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:8px;">
          ${classes
            .map(
              (c) => `
              <div style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:10px;border:1.5px solid ${
                c.isOpenForExam ? 'var(--success)' : 'var(--border)'
              };background:${c.isOpenForExam ? 'var(--success-bg)' : '#fff'};">
                <strong>Lớp ${escapeHtml(c.name)}</strong>
                <span class="muted">(${c.studentCount} HS)</span>
                <button type="button" class="btn btn-sm ${
                  c.isOpenForExam ? 'btn-primary' : 'btn-soft'
                }" data-quick-exclusive="${escapeHtml(c.id)}" title="Mở lớp này và tự động khóa các lớp khác">
                  ${c.isOpenForExam ? 'Đang mở' : 'Chỉ mở lớp này'}
                </button>
                <button type="button" class="btn btn-secondary btn-sm" data-quick-toggle="${escapeHtml(c.id)}">
                  ${c.isOpenForExam ? 'Khóa' : 'Mở thêm'}
                </button>
              </div>
            `
            )
            .join('')}
        </div>
      </div>
    `;
  }

  function bindQuickClassBarEvents(container, reloadFn) {
    container.querySelectorAll('[data-quick-exclusive]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.quickExclusive)}/toggle`, {
            method: 'PATCH',
            body: { isOpenForExam: true, exclusive: true },
            auth: true,
          });
          invalidateClassCache();
          showToast('Đã chuyển lớp được phép vào thi!', 'success');
          reloadFn();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });

    container.querySelectorAll('[data-quick-toggle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.quickToggle)}/toggle`, {
            method: 'PATCH',
            body: {},
            auth: true,
          });
          invalidateClassCache();
          showToast('Đã cập nhật trạng thái lớp.', 'success');
          reloadFn();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  async function loadAndRenderExamsTab(container, { force = false } = {}) {
    const paintExamsView = () => {
      const classes = state.classes;
      const classMap = new Map(classes.map((c) => [c.id, c]));
      const quickBarHtml = renderActiveClassQuickBar(classes);

      if (state.exams.length === 0) {
        container.innerHTML = `
          ${quickBarHtml}
          <div class="card empty-state">
            <p>Chưa có đề thi nào.</p>
            <button type="button" class="btn btn-primary" id="empty-create-btn">+ Tạo đề thi đầu tiên</button>
          </div>
        `;
        bindQuickClassBarEvents(container, () => loadAndRenderExamsTab(container, { force: true }));
        document.getElementById('empty-create-btn')?.addEventListener('click', () => {
          state.editingExam = createBlankExam();
          renderShell();
        });
        return;
      }

      container.innerHTML = `
        ${quickBarHtml}
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Đề thi</th>
                <th>Mã đề</th>
                <th>Phạm vi lớp</th>
                <th>Cấu trúc</th>
                <th>Trạng thái</th>
                <th>Bài đã nộp</th>
                <th>Điểm TB</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              ${state.exams
                .map((ex) => {
                  const scopeLabel =
                    ex.allowedClassMode === 'selected'
                      ? ex.allowedClassIds.length > 0
                        ? `Chỉ lớp: ${ex.allowedClassIds
                            .map((cid) => classMap.get(cid)?.name || cid)
                            .join(', ')}`
                        : 'Chưa chọn lớp'
                      : 'Theo lớp đang mở';

                  return `
                    <tr>
                      <td>
                        <div style="font-weight:600;">${escapeHtml(ex.title)}</div>
                        <div class="muted">${ex.subject ? escapeHtml(ex.subject) : 'Chưa gắn môn'} • ${
                    ex.durationMinutes > 0 ? `${ex.durationMinutes} phút` : 'Không giới hạn giờ'
                  }</div>
                      </td>
                      <td><span class="chip primary">${escapeHtml(ex.code)}</span></td>
                      <td><span class="chip">${escapeHtml(scopeLabel)}</span></td>
                      <td>
                        <div>${ex.questionCount} câu • ${ex.totalPoints}đ</div>
                        <div class="muted">${
                          ex.shuffleQuestions && ex.shuffleOptions
                            ? 'Xáo câu &amp; đáp án'
                            : ex.shuffleQuestions
                            ? 'Xáo câu hỏi'
                            : ex.shuffleOptions
                            ? 'Xáo đáp án'
                            : 'Thứ tự cố định'
                        }</div>
                      </td>
                      <td>
                        ${
                          ex.isActive
                            ? '<span class="chip success">Đang mở</span>'
                            : '<span class="chip danger">Đã đóng</span>'
                        }
                      </td>
                      <td><strong>${ex.submissionCount ?? 0}</strong> lượt</td>
                      <td>${ex.avgScore10 !== null ? `<strong>${ex.avgScore10}</strong>/10` : '<span class="muted">—</span>'}</td>
                      <td>
                        <div class="toolbar-group">
                          <button type="button" class="btn btn-soft btn-sm" data-copy-link="${escapeHtml(ex.code)}">Copy link</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-view-subs="${escapeHtml(ex.id)}">Xem bài làm</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-edit-exam="${escapeHtml(ex.id)}">Sửa đề</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-toggle-exam="${escapeHtml(ex.id)}">${
                    ex.isActive ? 'Đóng đề' : 'Mở đề'
                  }</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-dup-exam="${escapeHtml(ex.id)}">Nhân bản</button>
                          <button type="button" class="btn btn-danger btn-sm" data-del-exam="${escapeHtml(ex.id)}" data-del-title="${escapeHtml(ex.title)}">Xóa</button>
                        </div>
                      </td>
                    </tr>
                  `;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      `;

      bindQuickClassBarEvents(container, () => loadAndRenderExamsTab(container, { force: true }));

      container.querySelectorAll('[data-copy-link]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const baseUrl = window.location.href.split('#')[0].replace(/\/(index\.html)?$/, '');
          const url = `${baseUrl}/#/exam/${encodeURIComponent(btn.dataset.copyLink)}`;
          copyText(url);
        });
      });

      container.querySelectorAll('[data-view-subs]').forEach((btn) => {
        btn.addEventListener('click', () => {
          state.selectedExamId = btn.dataset.viewSubs;
          state.selectedClass = '';
          state.tab = 'submissions';
          renderShell();
        });
      });

      container.querySelectorAll('[data-edit-exam]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const detail = await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.editExam)}`, {
              auth: true,
            });
            state.editingExam = { ...detail.exam, questions: detail.questions };
            renderShell();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-toggle-exam]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.toggleExam)}/toggle`, {
              method: 'PATCH',
              body: {},
              auth: true,
            });
            invalidateExamCache();
            showToast('Đã cập nhật trạng thái đề thi.', 'success');
            loadAndRenderExamsTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-dup-exam]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const res = await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.dupExam)}/duplicate`, {
              method: 'POST',
              body: {},
              auth: true,
            });
            invalidateExamCache();
            showToast(`Đã nhân bản thành mã đề ${res.code}`, 'success');
            loadAndRenderExamsTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      container.querySelectorAll('[data-del-exam]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ok = await confirmDialog(
            'Xóa đề thi?',
            `Xóa đề "${btn.dataset.delTitle}" sẽ xóa toàn bộ câu hỏi và bài làm đã lưu của đề này.`,
            'Xóa vĩnh viễn',
            true
          );
          if (!ok) return;
          try {
            await apiRequest(`/api/teacher/exams/${encodeURIComponent(btn.dataset.delExam)}`, {
              method: 'DELETE',
              auth: true,
            });
            if (state.selectedExamId === btn.dataset.delExam) state.selectedExamId = '';
            invalidateExamCache();
            invalidateSubmissionsCache(btn.dataset.delExam);
            showToast('Đã xóa đề thi.', 'success');
            loadAndRenderExamsTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    };

    const hasWarm = state.examsFetchedAt > 0 && state.classesFetchedAt > 0;
    if (!force && hasWarm) {
      paintExamsView();
      warmSubmissionsInBackground();
      const stale =
        Date.now() - state.examsFetchedAt >= TEACHER_CACHE_TTL_MS ||
        Date.now() - state.classesFetchedAt >= TEACHER_CACHE_TTL_MS;
      if (!stale) return;

      const prevSnap = JSON.stringify({ e: state.exams, c: state.classes });
      Promise.all([refreshExams(true), refreshClasses(true)])
        .then(() => {
          if (state.tab !== 'exams' || !container.isConnected) return;
          if (JSON.stringify({ e: state.exams, c: state.classes }) !== prevSnap) {
            paintExamsView();
          }
        })
        .catch(() => {});
      return;
    }

    if (!force && state.exams.length === 0 && state.classes.length === 0) {
      container.innerHTML = `<div class="card empty-state">Đang tải danh sách đề thi...</div>`;
    }
    try {
      await Promise.all([refreshExams(force), refreshClasses(force)]);
      if (state.tab === 'exams' && container.isConnected) {
        paintExamsView();
        warmSubmissionsInBackground();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  async function loadAndRenderClassesTab(container, { force = false } = {}) {
    const renderClassesDynamic = (listHost) => {
      const classes = state.classes;
      const qLower = state.classSearchText.trim().toLowerCase();
      const quickBarHtml = renderActiveClassQuickBar(classes);

      if (classes.length === 0) {
        listHost.innerHTML = `${quickBarHtml}<div class="card empty-state">Chưa có lớp nào. Hãy thêm lớp ở khung phía trên.</div>`;
        bindQuickClassBarEvents(listHost, () => loadAndRenderClassesTab(container, { force: true }));
        return;
      }

      const cards = [];
      for (const cls of classes) {
        const allStudents = cls.students || [];
        const matchedStudents = qLower
          ? allStudents.filter((s) => {
              const hay = `${s.fullName || ''} ${s.studentCode || ''} ${cls.name || ''}`.toLowerCase();
              return hay.includes(qLower);
            })
          : allStudents;

        if (qLower && matchedStudents.length === 0 && !cls.name.toLowerCase().includes(qLower)) {
          continue;
        }

        cards.push(`
          <div class="card">
            <div class="toolbar" style="margin-bottom:12px;">
              <div class="toolbar-group">
                <h3 style="margin:0;">Lớp ${escapeHtml(cls.name)}</h3>
                <span class="chip">Khối ${cls.grade}</span>
                <span class="chip">${qLower ? `${matchedStudents.length}/${cls.studentCount}` : cls.studentCount} học sinh</span>
                ${
                  cls.isOpenForExam
                    ? '<span class="chip success">Đang mở vào thi</span>'
                    : '<span class="chip">Đang khóa</span>'
                }
              </div>
              <div class="toolbar-group">
                <button type="button" class="btn btn-soft btn-sm" data-add-students="${escapeHtml(cls.id)}" data-cls-name="${escapeHtml(cls.name)}">+ Thêm / Dán danh sách HS</button>
                <button type="button" class="btn btn-secondary btn-sm" data-quick-exclusive="${escapeHtml(cls.id)}">Chỉ mở lớp này thi</button>
                <button type="button" class="btn btn-secondary btn-sm" data-quick-toggle="${escapeHtml(cls.id)}">${cls.isOpenForExam ? 'Khóa lớp' : 'Mở thêm'}</button>
                <button type="button" class="btn btn-danger btn-sm" data-del-class="${escapeHtml(cls.id)}" data-cls-name="${escapeHtml(cls.name)}">Xóa lớp</button>
              </div>
            </div>

            ${
              allStudents.length === 0
                ? `<div class="muted">Lớp này chưa có học sinh nào. Bấm "+ Thêm / Dán danh sách HS" để nhập tên học sinh.</div>`
                : matchedStudents.length === 0
                ? `<div class="muted">Không tìm thấy học sinh phù hợp "${escapeHtml(state.classSearchText)}".</div>`
                : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th style="width:60px;">STT</th>
                        <th>Họ và tên học sinh</th>
                        <th style="width:160px;">SBD / Mã HS</th>
                        <th style="width:180px;">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${matchedStudents
                        .map(
                          (s, idx) => `
                          <tr>
                            <td>${idx + 1}</td>
                            <td><strong>${escapeHtml(s.fullName)}</strong></td>
                            <td>${s.studentCode ? escapeHtml(s.studentCode) : '<span class="muted">—</span>'}</td>
                            <td>
                              <div class="toolbar-group">
                                <button type="button" class="btn btn-secondary btn-sm" data-edit-stu="${escapeHtml(s.id)}" data-stu-name="${escapeHtml(s.fullName)}" data-stu-code="${escapeHtml(s.studentCode || '')}">Sửa</button>
                                <button type="button" class="btn btn-danger btn-sm" data-del-stu="${escapeHtml(s.id)}" data-stu-name="${escapeHtml(s.fullName)}">Xóa</button>
                              </div>
                            </td>
                          </tr>
                        `
                        )
                        .join('')}
                    </tbody>
                  </table>
                </div>
              `
            }
          </div>
        `);
      }

      listHost.innerHTML =
        quickBarHtml +
        (cards.length > 0
          ? cards.join('')
          : `<div class="card empty-state">Không tìm thấy học sinh nào khớp "${escapeHtml(state.classSearchText)}".</div>`);

      bindQuickClassBarEvents(listHost, () => loadAndRenderClassesTab(container, { force: true }));

      listHost.querySelectorAll('[data-add-students]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openAddStudentsModal(btn.dataset.addStudents, btn.dataset.clsName, () => {
            invalidateClassCache();
            loadAndRenderClassesTab(container, { force: true });
          });
        });
      });

      listHost.querySelectorAll('[data-del-class]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ok = await confirmDialog(
            `Xóa Lớp ${btn.dataset.clsName}?`,
            `Xóa Lớp ${btn.dataset.clsName} sẽ xóa danh sách học sinh trong lớp này (các bài thi đã nộp trước đây vẫn được giữ lại).`,
            'Xóa lớp',
            true
          );
          if (!ok) return;
          try {
            await apiRequest(`/api/teacher/classes/${encodeURIComponent(btn.dataset.delClass)}`, {
              method: 'DELETE',
              auth: true,
            });
            invalidateClassCache();
            showToast(`Đã xóa Lớp ${btn.dataset.clsName}.`, 'success');
            loadAndRenderClassesTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });

      listHost.querySelectorAll('[data-edit-stu]').forEach((btn) => {
        btn.addEventListener('click', () => {
          openEditStudentModal(
            btn.dataset.editStu,
            btn.dataset.stuName,
            btn.dataset.stuCode,
            () => {
              invalidateClassCache();
              loadAndRenderClassesTab(container, { force: true });
            }
          );
        });
      });

      listHost.querySelectorAll('[data-del-stu]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ok = await confirmDialog(
            'Xóa học sinh?',
            `Xóa học sinh "${btn.dataset.delStuName}" khỏi danh sách lớp?`,
            'Xóa',
            true
          );
          if (!ok) return;
          try {
            await apiRequest(`/api/teacher/students/${encodeURIComponent(btn.dataset.delStu)}`, {
              method: 'DELETE',
              auth: true,
            });
            invalidateClassCache();
            showToast('Đã xóa học sinh.', 'success');
            loadAndRenderClassesTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    };

    const paintClassesScaffold = () => {
      container.innerHTML = `
        <div class="card">
          <div class="toolbar" style="margin-bottom:12px;">
            <h3 style="margin:0;">Thêm Lớp mới (Tiểu học Khối 3, 4, 5)</h3>
            <div class="toolbar-group">
              <input id="class-stu-search" class="input" style="max-width:230px;" placeholder="Tìm nhanh tên HS, SBD, lớp..." value="${escapeHtml(state.classSearchText)}" />
              <button type="button" class="btn btn-secondary btn-sm" id="refresh-classes-btn">Làm mới</button>
            </div>
          </div>
          <form id="create-class-form" class="toolbar">
            <div class="toolbar-group" style="flex:1;">
              <input id="new-class-name" class="input" style="max-width:200px;" placeholder="Tên lớp (VD: 3A, 4B, 5C)" required maxlength="40" />
              <select id="new-class-grade" class="select" style="max-width:140px;">
                <option value="3">Khối 3</option>
                <option value="4" selected>Khối 4</option>
                <option value="5">Khối 5</option>
              </select>
              <label class="switch-row">
                <input type="checkbox" id="new-class-open" />
                <span>Mở cho vào thi ngay</span>
              </label>
            </div>
            <button type="submit" class="btn btn-primary">+ Thêm Lớp</button>
          </form>
        </div>
        <div id="classes-list-host"></div>
      `;

      const listHost = container.querySelector('#classes-list-host');
      renderClassesDynamic(listHost);

      document.getElementById('class-stu-search').addEventListener('input', (e) => {
        state.classSearchText = e.target.value;
        renderClassesDynamic(listHost);
      });

      document.getElementById('refresh-classes-btn').addEventListener('click', () => {
        invalidateClassCache();
        loadAndRenderClassesTab(container, { force: true });
      });

      document.getElementById('create-class-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = document.getElementById('new-class-name').value.trim();
        const grade = Number(document.getElementById('new-class-grade').value);
        const isOpenForExam = document.getElementById('new-class-open').checked;
        try {
          await apiRequest('/api/teacher/classes', {
            method: 'POST',
            body: { name, grade, isOpenForExam },
            auth: true,
          });
          invalidateClassCache();
          showToast(`Đã tạo Lớp ${name}!`, 'success');
          loadAndRenderClassesTab(container, { force: true });
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    };

    if (!force && state.classesFetchedAt > 0) {
      paintClassesScaffold();
      if (Date.now() - state.classesFetchedAt < TEACHER_CACHE_TTL_MS) return;

      const prevSnap = JSON.stringify(state.classes);
      refreshClasses(true)
        .then(() => {
          if (state.tab !== 'classes' || !container.isConnected) return;
          if (JSON.stringify(state.classes) !== prevSnap) {
            const listHost = container.querySelector('#classes-list-host');
            if (listHost) renderClassesDynamic(listHost);
          }
        })
        .catch(() => {});
      return;
    }

    if (!force && state.classes.length === 0) {
      container.innerHTML = `<div class="card empty-state">Đang tải danh sách Lớp &amp; Học sinh...</div>`;
    }
    try {
      await refreshClasses(force);
      if (state.tab === 'classes' && container.isConnected) {
        paintClassesScaffold();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  function openAddStudentsModal(classId, className, onAdded) {
    openModal({
      title: `Thêm học sinh vào Lớp ${className}`,
      bodyHtml: `
        <form id="bulk-stu-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label>Nhập danh sách học sinh (mỗi dòng 1 em — có thể dán từ Excel/Word):</label>
            <textarea id="bulk-stu-text" class="textarea" rows="8" placeholder="Ví dụ:
Nguyễn Minh Anh
Lê Gia Bảo
HS003, Trần Thảo Vy
Phạm Quốc Hưng | HS004" required></textarea>
            <small class="muted">
              Hỗ trợ gõ chỉ <strong>Họ và tên</strong>, hoặc <strong>SBD, Họ và tên</strong>, hoặc dán trực tiếp 2 cột từ Excel.
            </small>
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-secondary" data-modal-close>Hủy</button>
            <button type="submit" class="btn btn-primary">Lưu vào Lớp ${escapeHtml(className)}</button>
          </div>
        </form>
      `,
      onMount(dialog) {
        dialog.querySelector('#bulk-stu-text').focus();
        dialog.querySelector('#bulk-stu-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const text = dialog.querySelector('#bulk-stu-text').value;
          try {
            const res = await apiRequest(
              `/api/teacher/classes/${encodeURIComponent(classId)}/students`,
              {
                method: 'POST',
                body: { text },
                auth: true,
              }
            );
            closeModal();
            showToast(`Đã thêm ${res.addedCount} học sinh vào Lớp ${className}!`, 'success');
            onAdded();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  }

  function openEditStudentModal(studentId, currentName, currentCode, onSaved) {
    openModal({
      title: 'Cập nhật thông tin học sinh',
      small: true,
      bodyHtml: `
        <form id="edit-stu-form" style="display:flex;flex-direction:column;gap:12px;">
          <div class="field">
            <label>Họ và tên <span class="req">*</span></label>
            <input id="edit-stu-name" class="input" value="${escapeHtml(currentName)}" required maxlength="120" />
          </div>
          <div class="field">
            <label>SBD / Mã học sinh</label>
            <input id="edit-stu-code" class="input" value="${escapeHtml(currentCode)}" maxlength="60" />
          </div>
          <div style="display:flex;justify-content:flex-end;gap:10px;">
            <button type="button" class="btn btn-secondary" data-modal-close>Hủy</button>
            <button type="submit" class="btn btn-primary">Lưu thay đổi</button>
          </div>
        </form>
      `,
      onMount(dialog) {
        dialog.querySelector('#edit-stu-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          const fullName = dialog.querySelector('#edit-stu-name').value.trim();
          const studentCode = dialog.querySelector('#edit-stu-code').value.trim();
          try {
            await apiRequest(`/api/teacher/students/${encodeURIComponent(studentId)}`, {
              method: 'PUT',
              body: { fullName, studentCode },
              auth: true,
            });
            closeModal();
            showToast('Đã cập nhật học sinh.', 'success');
            onSaved();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      },
    });
  }

  async function loadAndRenderSubmissionsTab(container, { force = false } = {}) {
    const getBestBaseData = () => {
      const scopedEntry = getCachedSubsEntry(state.selectedExamId);
      if (scopedEntry) return scopedEntry.data;
      if (state.selectedExamId) {
        const allEntry = getCachedSubsEntry('');
        if (allEntry) {
          const filteredByExam = (allEntry.data.submissions || []).filter(
            (r) => String(r.examId) === String(state.selectedExamId)
          );
          const clsSet = new Set();
          filteredByExam.forEach((r) => {
            if (r.studentClass) clsSet.add(r.studentClass);
          });
          return {
            submissions: filteredByExam,
            classes: Array.from(clsSet).sort((a, b) => a.localeCompare(b, 'vi')),
            stats: computeLocalSubmissionStats(filteredByExam),
            questionStats: [],
          };
        }
      }
      return null;
    };

    const refreshQuestionStatsForClass = async () => {
      if (!state.selectedExamId || !state.selectedClass) return;
      const scopeKey = `${state.selectedExamId}::${state.selectedClass}`;
      if (state.qStatsByScope[scopeKey]) return;
      try {
        const qParams = new URLSearchParams({
          examId: state.selectedExamId,
          class: state.selectedClass,
          sort: state.sortMode,
        });
        const res = await apiRequest(`/api/teacher/submissions?${qParams.toString()}`, { auth: true });
        state.qStatsByScope[scopeKey] = res.questionStats || [];
        if (state.tab === 'submissions' && container.isConnected && !state.searchText) {
          renderDynamicArea();
        }
      } catch {
        // Ignore non-critical background questionStats refresh
      }
    };

    const renderExportControls = () => {
      const exportHost = container.querySelector('#subs-export-host');
      if (!exportHost) return;
      const selectedExamObj = state.exams.find((e) => e.id === state.selectedExamId);
      const classTargetText = state.selectedClass ? `Lớp ${state.selectedClass}` : 'Tất cả lớp';

      if (!selectedExamObj) {
        exportHost.innerHTML = `<span class="muted">Chọn 1 đề thi cụ thể ở ô đầu tiên để xuất bảng điểm &amp; bài làm cả lớp</span>`;
        return;
      }

      exportHost.innerHTML = `
        <button type="button" class="btn btn-primary btn-sm" id="export-stats-csv-btn">Thống kê điểm theo STT ${escapeHtml(classTargetText)} (CSV)</button>
        <button type="button" class="btn btn-soft btn-sm" id="export-stats-html-btn">Thống kê điểm theo STT (In/HTML)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-csv-btn">Bảng điểm đã nộp (CSV)</button>
        <button type="button" class="btn btn-soft btn-sm" id="export-html-btn">Lưu toàn bộ bài làm ${escapeHtml(classTargetText)} (HTML)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-detail-csv-btn">Chi tiết câu trả lời (CSV)</button>
        <button type="button" class="btn btn-secondary btn-sm" id="export-json-btn">JSON</button>
      `;

      const buildExportUrl = (format, clsName) => {
        const q = new URLSearchParams({ format });
        if (clsName) q.set('class', clsName);
        return `/api/teacher/exams/${encodeURIComponent(selectedExamObj.id)}/export?${q.toString()}`;
      };

      const cls = state.selectedClass;
      const slug = cls ? `Lop_${cls}_` : '';
      exportHost.querySelector('#export-stats-csv-btn')?.addEventListener('click', () => {
        downloadTeacherFile(
          buildExportUrl('stats-csv', cls),
          `ThongKeDiem_${slug}${selectedExamObj.code}.csv`
        ).catch((err) => showToast(err.message, 'error'));
      });
      exportHost.querySelector('#export-stats-html-btn')?.addEventListener('click', () => {
        downloadTeacherFile(
          buildExportUrl('stats-html', cls),
          `ThongKeDiem_${slug}${selectedExamObj.code}.html`
        ).catch((err) => showToast(err.message, 'error'));
      });
      exportHost.querySelector('#export-csv-btn')?.addEventListener('click', () => {
        downloadTeacherFile(buildExportUrl('csv', cls), `BangDiem_${slug}${selectedExamObj.code}.csv`).catch((err) =>
          showToast(err.message, 'error')
        );
      });
      exportHost.querySelector('#export-html-btn')?.addEventListener('click', () => {
        downloadTeacherFile(buildExportUrl('html', cls), `ToanBoBaiLam_${slug}${selectedExamObj.code}.html`).catch(
          (err) => showToast(err.message, 'error')
        );
      });
      exportHost.querySelector('#export-detail-csv-btn')?.addEventListener('click', () => {
        downloadTeacherFile(
          buildExportUrl('detail-csv', cls),
          `ChiTietBaiLam_${slug}${selectedExamObj.code}.csv`
        ).catch((err) => showToast(err.message, 'error'));
      });
      exportHost.querySelector('#export-json-btn')?.addEventListener('click', () => {
        downloadTeacherFile(buildExportUrl('json', cls), `BaiLam_${slug}${selectedExamObj.code}.json`).catch((err) =>
          showToast(err.message, 'error')
        );
      });
    };

    const syncClassSelectOptions = (classes) => {
      const sel = container.querySelector('#filter-class');
      if (!sel) return;
      sel.innerHTML = `
        <option value="">Tất cả lớp</option>
        ${(classes || [])
          .map(
            (cls) =>
              `<option value="${escapeHtml(cls)}" ${state.selectedClass === cls ? 'selected' : ''}>Lớp ${escapeHtml(cls)}</option>`
          )
          .join('')}
      `;
    };

    const renderDynamicArea = () => {
      const bodyHost = container.querySelector('#subs-body-host');
      if (!bodyHost) return;
      const baseData = getBestBaseData();
      if (!baseData) return;

      const selectedExamObj = state.exams.find((e) => e.id === state.selectedExamId);
      const classTargetText = state.selectedClass ? `Lớp ${state.selectedClass}` : 'Tất cả lớp';
      const sttLookup = buildSttLookupFromClasses(state.classes);
      const submissions = filterAndSortSubmissionsLocal(baseData.submissions || [], {
        examId: state.selectedExamId,
        className: state.selectedClass,
        searchText: state.searchText,
        sortMode: state.sortMode,
        sttLookup,
      });
      const stats = computeLocalSubmissionStats(submissions);

      let questionStats = [];
      if (state.selectedExamId && !state.searchText && submissions.length > 0) {
        const scopeKey = `${state.selectedExamId}::${state.selectedClass}`;
        if (state.qStatsByScope[scopeKey]) {
          questionStats = state.qStatsByScope[scopeKey];
        } else if (!state.selectedClass) {
          questionStats = baseData.questionStats || [];
        }
      }

      const renderSubmissionRows = () => {
        if (submissions.length === 0) {
          return `<div class="empty-state">Chưa có bài làm nào phù hợp bộ lọc.</div>`;
        }

        const rowsHtml = [];
        let lastClassGroup = null;

        for (const s of submissions) {
          const clsLabel = s.studentClass || 'Chưa phân lớp';
          const stuStt =
            s.studentOrder ?? (s.studentId && sttLookup.get(String(s.studentId))) ?? null;
          if (state.sortMode !== 'time' && clsLabel !== lastClassGroup) {
            lastClassGroup = clsLabel;
            const groupCount = submissions.filter(
              (x) => (x.studentClass || 'Chưa phân lớp') === clsLabel
            ).length;
            const groupExamId = selectedExamObj ? selectedExamObj.id : s.examId;
            const groupExamCode = selectedExamObj ? selectedExamObj.code : s.examCode;
            rowsHtml.push(`
              <tr class="class-group-header">
                <td colspan="9">
                  <div class="toolbar">
                    <span>Lớp ${escapeHtml(clsLabel)} — ${groupCount} bài làm</span>
                    ${
                      s.studentClass
                        ? `
                        <div class="toolbar-group">
                          <button type="button" class="btn btn-primary btn-sm" data-cls-stats-csv="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Thống kê điểm STT Lớp ${escapeHtml(s.studentClass)} (CSV)</button>
                          <button type="button" class="btn btn-soft btn-sm" data-cls-stats-html="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Thống kê STT (In/HTML)</button>
                          <button type="button" class="btn btn-secondary btn-sm" data-cls-csv="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Bảng điểm đã nộp (CSV)</button>
                          <button type="button" class="btn btn-soft btn-sm" data-cls-html="${escapeHtml(groupExamId)}:${escapeHtml(groupExamCode)}:${escapeHtml(s.studentClass)}">Lưu toàn bộ bài làm Lớp ${escapeHtml(s.studentClass)} (HTML)</button>
                        </div>
                      `
                        : ''
                    }
                  </div>
                </td>
              </tr>
            `);
          }

          rowsHtml.push(`
            <tr>
              <td>${stuStt !== null ? `<span class="chip">${stuStt}</span>` : '<span class="muted">—</span>'}</td>
              <td><strong>${escapeHtml(s.studentName)}</strong></td>
              <td>
                <span class="chip">${escapeHtml(clsLabel)}</span>
                ${s.studentCode ? `<div class="muted">SBD: ${escapeHtml(s.studentCode)}</div>` : ''}
              </td>
              <td>
                <span class="chip">${escapeHtml(s.examCode)}</span>
                <div class="muted" style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(s.examTitle)}</div>
              </td>
              <td>
                <span class="chip ${s.score10 >= 5 ? 'success' : 'danger'}" style="font-size:14px;">
                  ${s.score10} / 10
                </span>
                ${
                  s.signatureValid === false
                    ? '<div style="margin-top:4px;"><span class="chip danger">Cảnh báo: Điểm bị sửa</span></div>'
                    : ''
                }
              </td>
              <td>
                <strong>${s.earnedPoints}/${s.totalPoints}đ</strong>
                <div class="muted">${s.correctCount}/${s.questionCount} câu đúng</div>
              </td>
              <td>${formatDuration(s.durationSeconds)}</td>
              <td>${formatDateTime(s.submittedAt)}</td>
              <td>
                <div class="toolbar-group">
                  <button type="button" class="btn btn-soft btn-sm" data-inspect-sub="${escapeHtml(s.id)}">Xem bài làm</button>
                  <button type="button" class="btn btn-secondary btn-sm" data-save-sub-html="${escapeHtml(s.id)}" data-save-sub-name="${escapeHtml(s.studentName)}">Lưu bài HS</button>
                  <button type="button" class="btn btn-danger btn-sm" data-del-sub="${escapeHtml(s.id)}" data-del-stu="${escapeHtml(s.studentName)}" title="Xóa bài làm để cho học sinh làm lại">Cho thi lại</button>
                </div>
              </td>
            </tr>
          `);
        }

        return `
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:54px;">STT</th>
                <th>Học sinh</th>
                <th>Lớp / SBD</th>
                <th>Đề thi</th>
                <th>Điểm (Hệ 10)</th>
                <th>Chi tiết điểm</th>
                <th>Thời gian làm</th>
                <th>Thời điểm nộp</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>${rowsHtml.join('')}</tbody>
          </table>
        `;
      };

      bodyHost.innerHTML = `
        <div class="stats-grid">
          <div class="stat-card">
            <div class="stat-label">Tổng bài làm</div>
            <div class="stat-value">${stats.count}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Điểm TB (Hệ 10)</div>
            <div class="stat-value">${stats.avgScore10}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Điểm cao nhất</div>
            <div class="stat-value">${stats.maxScore10}</div>
          </div>
          <div class="stat-card">
            <div class="stat-label">Tỉ lệ đạt (&ge; 5.0)</div>
            <div class="stat-value">${stats.passRate}%</div>
          </div>
        </div>

        ${
          questionStats && questionStats.length > 0
            ? `
            <div class="card">
              <h3 style="margin:0 0 12px;font-size:16px;">Thống kê độ chính xác theo từng câu hỏi (${escapeHtml(classTargetText)})</h3>
              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>Câu</th>
                      <th>Dạng</th>
                      <th>Nội dung câu hỏi</th>
                      <th>Đúng</th>
                      <th>1 phần</th>
                      <th>Sai / Bỏ</th>
                      <th>Tỉ lệ đúng hoàn toàn</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${questionStats
                      .map(
                        (q) => `
                        <tr>
                          <td><strong>Câu ${q.questionOrder + 1}</strong></td>
                          <td><span class="chip">${escapeHtml(questionTypeLabel(q.questionType))}</span></td>
                          <td style="max-width:340px;">${escapeHtml(q.prompt)}</td>
                          <td><span class="chip success">${q.correctCount}</span></td>
                          <td>${q.partialCount > 0 ? `<span class="chip warning">${q.partialCount}</span>` : '0'}</td>
                          <td>${q.incorrectCount + q.unansweredCount}</td>
                          <td><strong>${q.correctRate}%</strong> (${q.avgEarnedPoints}/${q.maxPoints}đ)</td>
                        </tr>
                      `
                      )
                      .join('')}
                  </tbody>
                </table>
              </div>
            </div>
          `
            : ''
        }

        <div class="table-wrap">${renderSubmissionRows()}</div>
      `;

      bodyHost.querySelectorAll('[data-cls-stats-csv]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [exId, exCode, clsName] = btn.dataset.clsStatsCsv.split(':');
          downloadTeacherFile(
            `/api/teacher/exams/${encodeURIComponent(exId)}/export?format=stats-csv&class=${encodeURIComponent(clsName)}`,
            `ThongKeDiem_Lop_${clsName}_${exCode}.csv`
          ).catch((err) => showToast(err.message, 'error'));
        });
      });

      bodyHost.querySelectorAll('[data-cls-stats-html]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [exId, exCode, clsName] = btn.dataset.clsStatsHtml.split(':');
          downloadTeacherFile(
            `/api/teacher/exams/${encodeURIComponent(exId)}/export?format=stats-html&class=${encodeURIComponent(clsName)}`,
            `ThongKeDiem_Lop_${clsName}_${exCode}.html`
          ).catch((err) => showToast(err.message, 'error'));
        });
      });

      bodyHost.querySelectorAll('[data-cls-csv]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [exId, exCode, clsName] = btn.dataset.clsCsv.split(':');
          downloadTeacherFile(
            `/api/teacher/exams/${encodeURIComponent(exId)}/export?format=csv&class=${encodeURIComponent(clsName)}`,
            `BangDiem_Lop_${clsName}_${exCode}.csv`
          ).catch((err) => showToast(err.message, 'error'));
        });
      });

      bodyHost.querySelectorAll('[data-cls-html]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const [exId, exCode, clsName] = btn.dataset.clsHtml.split(':');
          downloadTeacherFile(
            `/api/teacher/exams/${encodeURIComponent(exId)}/export?format=html&class=${encodeURIComponent(clsName)}`,
            `ToanBoBaiLam_Lop_${clsName}_${exCode}.html`
          ).catch((err) => showToast(err.message, 'error'));
        });
      });

      bodyHost.querySelectorAll('[data-inspect-sub]').forEach((btn) => {
        btn.addEventListener('click', () => openSubmissionInspector(btn.dataset.inspectSub));
      });

      bodyHost.querySelectorAll('[data-save-sub-html]').forEach((btn) => {
        btn.addEventListener('click', () => {
          downloadTeacherFile(
            `/api/teacher/submissions/${encodeURIComponent(btn.dataset.saveSubHtml)}/export?format=html`,
            `BaiLam_${btn.dataset.saveSubName}.html`
          ).catch((err) => showToast(err.message, 'error'));
        });
      });

      bodyHost.querySelectorAll('[data-del-sub]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const ok = await confirmDialog(
            'Xóa bài làm để cho học sinh thi lại?',
            `Xóa bài làm của "${btn.dataset.delStu}" sẽ mở khóa để học sinh này có thể làm lại bài thi.`,
            'Xóa & Cho thi lại',
            true
          );
          if (!ok) return;
          try {
            await apiRequest(`/api/teacher/submissions/${encodeURIComponent(btn.dataset.delSub)}`, {
              method: 'DELETE',
              auth: true,
            });
            invalidateExamCache();
            invalidateSubmissionsCache();
            showToast('Đã xóa bài làm và mở khóa thi lại.', 'success');
            loadAndRenderSubmissionsTab(container, { force: true });
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    };

    const paintSubmissionsScaffold = () => {
      const baseData = getBestBaseData();
      const classes = baseData?.classes || [];

      container.innerHTML = `
        <div class="card">
          <div class="toolbar">
            <div class="toolbar-group" style="flex:1;">
              <select class="select" id="filter-exam" style="max-width:290px;">
                <option value="">-- Tất cả bài thi --</option>
                ${state.exams
                  .map(
                    (ex) =>
                      `<option value="${escapeHtml(ex.id)}" ${state.selectedExamId === ex.id ? 'selected' : ''}>[${escapeHtml(ex.code)}] ${escapeHtml(ex.title)}</option>`
                  )
                  .join('')}
              </select>

              <select class="select" id="filter-class" style="max-width:160px;">
                <option value="">Tất cả lớp</option>
                ${classes
                  .map(
                    (cls) =>
                      `<option value="${escapeHtml(cls)}" ${state.selectedClass === cls ? 'selected' : ''}>Lớp ${escapeHtml(cls)}</option>`
                  )
                  .join('')}
              </select>

              <select class="select" id="filter-sort" style="max-width:220px;">
                <option value="class" ${state.sortMode === 'class' ? 'selected' : ''}>Sắp xếp: Theo Lớp &amp; STT</option>
                <option value="name" ${state.sortMode === 'name' ? 'selected' : ''}>Sắp xếp: Theo Lớp &amp; Tên</option>
                <option value="time" ${state.sortMode === 'time' ? 'selected' : ''}>Sắp xếp: Mới nộp nhất</option>
              </select>

              <input class="input" id="filter-search" style="max-width:220px;" placeholder="Tìm tên học sinh, SBD..." value="${escapeHtml(state.searchText)}" />
              <button type="button" class="btn btn-secondary btn-sm" id="refresh-subs-btn">Làm mới</button>
            </div>

            <div class="toolbar-group" id="subs-export-host"></div>
          </div>
        </div>
        <div id="subs-body-host"></div>
      `;

      renderExportControls();
      renderDynamicArea();

      document.getElementById('filter-exam').addEventListener('change', async (e) => {
        state.selectedExamId = e.target.value;
        state.selectedClass = '';
        renderExportControls();
        if (getBestBaseData()) {
          syncClassSelectOptions(getBestBaseData().classes);
          renderDynamicArea();
        }
        try {
          await fetchSubmissionsForExam(state.selectedExamId, false);
          if (state.tab === 'submissions' && container.isConnected) {
            syncClassSelectOptions(getBestBaseData()?.classes || []);
            renderExportControls();
            renderDynamicArea();
          }
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      document.getElementById('filter-class').addEventListener('change', (e) => {
        state.selectedClass = e.target.value;
        renderExportControls();
        renderDynamicArea();
        refreshQuestionStatsForClass();
      });

      document.getElementById('filter-sort').addEventListener('change', (e) => {
        state.sortMode = e.target.value;
        renderDynamicArea();
      });

      document.getElementById('filter-search').addEventListener('input', (e) => {
        state.searchText = e.target.value;
        renderDynamicArea();
      });

      document.getElementById('refresh-subs-btn').addEventListener('click', () => {
        invalidateSubmissionsCache(state.selectedExamId);
        loadAndRenderSubmissionsTab(container, { force: true });
      });
    };

    try {
      const warmBase = getBestBaseData();
      if (!force && state.exams.length > 0 && warmBase) {
        paintSubmissionsScaffold();
        if (state.selectedExamId && state.selectedClass) refreshQuestionStatsForClass();

        const cachedExact = getCachedSubsEntry(state.selectedExamId);
        const isStale = !cachedExact || Date.now() - cachedExact.fetchedAt >= TEACHER_CACHE_TTL_MS;
        if (isStale) {
          const prevCount = (warmBase.submissions || []).length;
          const prevLatest = warmBase.submissions?.[0]?.submittedAt || '';
          fetchSubmissionsForExam(state.selectedExamId, !cachedExact)
            .then((fresh) => {
              if (state.tab !== 'submissions' || !container.isConnected) return;
              const freshLatest = fresh.submissions?.[0]?.submittedAt || '';
              if (
                !cachedExact ||
                (fresh.submissions || []).length !== prevCount ||
                freshLatest !== prevLatest ||
                state.selectedExamId
              ) {
                syncClassSelectOptions(fresh.classes || []);
                renderExportControls();
                renderDynamicArea();
              }
            })
            .catch(() => {});
        }
        return;
      }

      if (!force || !warmBase) {
        container.innerHTML = `<div class="card empty-state">Đang tải danh sách bài làm...</div>`;
      }

      const tasks = [fetchSubmissionsForExam(state.selectedExamId, force)];
      if (state.exams.length === 0) tasks.push(refreshExams(false));
      await Promise.all(tasks);

      if (state.tab === 'submissions' && container.isConnected) {
        paintSubmissionsScaffold();
        if (state.selectedExamId && state.selectedClass) refreshQuestionStatsForClass();
      }
    } catch (err) {
      container.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }

  async function openSubmissionInspector(submissionId) {
    try {
      const data = await apiRequest(`/api/teacher/submissions/${encodeURIComponent(submissionId)}`, {
        auth: true,
      });
      const sub = data.submission;
      const reviewHtml = renderReviewItemsHtml(sub.items || []);

      const headerSummaryHtml = `
        <div class="card" style="background:#f8f9fa;box-shadow:none;">
          <div class="score-banner">
            <div class="score-circle">
              <strong>${sub.score10}</strong>
              <span>Thang 10</span>
            </div>
            <div style="display:flex;flex-direction:column;gap:5px;">
              <div><strong>Bài thi:</strong> [${escapeHtml(sub.examCode)}] ${escapeHtml(sub.examTitle)}</div>
              <div>
                <strong>Học sinh:</strong> ${escapeHtml(sub.studentName)}
                ${sub.studentClass ? ` • <strong>Lớp:</strong> ${escapeHtml(sub.studentClass)}` : ''}
                ${sub.studentCode ? ` • <strong>SBD:</strong> ${escapeHtml(sub.studentCode)}` : ''}
              </div>
              <div>
                <strong>Điểm:</strong> ${sub.earnedPoints} / ${sub.totalPoints} điểm
                &nbsp;|&nbsp;
                <strong>Đúng hoàn toàn:</strong> ${sub.correctCount} / ${sub.questionCount} câu
              </div>
              <div class="muted">
                Thời gian làm: ${formatDuration(sub.durationSeconds)} • Nộp lúc: ${formatDateTime(sub.submittedAt)}
              </div>
            </div>
          </div>
        </div>
      `;

      openModal({
        title: `Chi tiết bài làm: ${sub.studentName} (${sub.studentClass || '—'})`,
        bodyHtml: `${headerSummaryHtml}${reviewHtml}`,
        footerHtml: `
          <button type="button" class="btn btn-soft" id="save-sub-file-btn">Lưu bài làm (HTML)</button>
          <button type="button" class="btn btn-secondary" id="print-sub-btn">In bài làm</button>
          <button type="button" class="btn btn-primary" data-modal-close>Đóng</button>
        `,
        onMount(dialog) {
          dialog.querySelector('#save-sub-file-btn').addEventListener('click', () => {
            downloadTeacherFile(
              `/api/teacher/submissions/${encodeURIComponent(sub.id)}/export?format=html`,
              `BaiLam_${sub.studentName}.html`
            ).catch((err) => showToast(err.message, 'error'));
          });

          dialog.querySelector('#print-sub-btn').addEventListener('click', () => {
            let printSheet = document.getElementById('print-only-sheet');
            if (!printSheet) {
              printSheet = document.createElement('div');
              printSheet.id = 'print-only-sheet';
              printSheet.className = 'print-only-sheet form-container';
              document.body.appendChild(printSheet);
            }
            printSheet.innerHTML = `${headerSummaryHtml}${reviewHtml}`;
            document.body.classList.add('printing-sheet');
            window.addEventListener(
              'afterprint',
              () => document.body.classList.remove('printing-sheet'),
              { once: true }
            );
            window.print();
          });
        },
      });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderSettingsTab(container, urls, sheetUrl) {
    const basePageUrl = window.location.href.split('#')[0].replace(/\/(index\.html)?$/, '');
    const effectiveUrls = urls.length > 0 ? urls : [basePageUrl];
    const urlRows = effectiveUrls
      .map(
        (u) => `
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#f8f9fa;">
          <code>${escapeHtml(u)}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-copy-url="${escapeHtml(u)}">Sao chép</button>
        </div>
      `
      )
      .join('');

    const teacherDirectUrl = `${basePageUrl}/#/teacher`;
    const backendLabel = isGasBackend()
      ? 'Google Sheets + Google Apps Script (Chạy online 24/7)'
      : 'Máy chủ Node.js + SQLite cục bộ';

    container.innerHTML = `
      <div class="form-grid">
        <div class="card">
          <h3 style="margin-top:0;">Địa chỉ truy cập &amp; Nơi lưu dữ liệu</h3>
          <div style="margin-bottom:12px;">
            <span class="chip primary">Chế độ: ${escapeHtml(backendLabel)}</span>
          </div>
          ${
            sheetUrl
              ? `<div style="margin-bottom:12px;"><a href="${escapeHtml(sheetUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-soft btn-sm">Mở Google Sheet dữ liệu</a></div>`
              : ''
          }
          <p class="muted">
            Trang học sinh đã ẩn hoàn toàn phần của Giáo viên. Chia sẻ địa chỉ bên dưới cho học sinh:
          </p>
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:14px;">
            ${urlRows}
          </div>
          <h4 style="margin:0 0 6px;font-size:14px;">Đường dẫn riêng vào Cổng Giáo viên:</h4>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:#ede7f6;">
            <code>${escapeHtml(teacherDirectUrl)}</code>
            <button type="button" class="btn btn-soft btn-sm" data-copy-url="${escapeHtml(teacherDirectUrl)}">Sao chép</button>
          </div>
        </div>

        <div class="card">
          <h3 style="margin-top:0;">Đổi mã PIN Giáo viên</h3>
          <form id="change-pin-form" style="display:flex;flex-direction:column;gap:12px;">
            <div class="field">
              <label>Mã PIN hiện tại</label>
              <input type="password" class="input" id="cur-pin" required />
            </div>
            <div class="field">
              <label>Mã PIN mới (tối thiểu 4 ký tự)</label>
              <input type="password" class="input" id="new-pin" minlength="4" maxlength="32" required />
            </div>
            <div class="field">
              <label>Nhập lại mã PIN mới</label>
              <input type="password" class="input" id="confirm-pin" minlength="4" maxlength="32" required />
            </div>
            <button type="submit" class="btn btn-primary">Lưu mã PIN mới</button>
          </form>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-copy-url]').forEach((btn) => {
      btn.addEventListener('click', () => copyText(btn.dataset.copyUrl));
    });

    document.getElementById('change-pin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const currentPin = document.getElementById('cur-pin').value;
      const newPin = document.getElementById('new-pin').value;
      const confirmPin = document.getElementById('confirm-pin').value;
      if (newPin !== confirmPin) {
        showToast('Mã PIN mới nhập lại không khớp.', 'error');
        return;
      }
      try {
        await apiRequest('/api/teacher/pin', {
          method: 'PUT',
          body: { currentPin, newPin },
          auth: true,
        });
        showToast('Đổi mã PIN giáo viên thành công!', 'success');
        e.target.reset();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  renderShell();
}

function createBlankExam() {
  return {
    id: null,
    code: '',
    title: '',
    subject: 'Tin học Tiểu học',
    description: '',
    durationMinutes: 15,
    isActive: true,
    shuffleQuestions: true,
    shuffleOptions: true,
    showResultAfterSubmit: true,
    requireStudentCode: false,
    allowedClassMode: 'open_classes',
    allowedClassIds: [],
    themeColor: '#5e35b1',
    questions: [createBlankQuestion('single_choice')],
  };
}

function createBlankQuestion(type, preset = '3-2-reuse') {
  if (type === 'single_choice') {
    return {
      type: 'single_choice',
      prompt: '',
      points: 1,
      explanation: '',
      config: {
        options: [
          { id: 'A', text: '' },
          { id: 'B', text: '' },
          { id: 'C', text: '' },
          { id: 'D', text: '' },
        ],
        correctOptionId: 'A',
      },
    };
  }
  if (type === 'true_false') {
    return {
      type: 'true_false',
      prompt: '',
      points: 1,
      explanation: '',
      config: {
        correctAnswer: true,
        trueLabel: 'Đúng',
        falseLabel: 'Sai',
      },
    };
  }
  return {
    type: 'matching',
    prompt: '',
    points: 1.5,
    explanation: '',
    config: buildMatchingPreset(preset),
  };
}

function buildMatchingPreset(preset) {
  if (preset === '2-3-distractor') {
    return {
      leftItems: [
        { id: 'L1', text: '' },
        { id: 'L2', text: '' },
      ],
      rightItems: [
        { id: 'R1', text: '' },
        { id: 'R2', text: '' },
        { id: 'R3', text: '' },
      ],
      correctPairs: { L1: 'R1', L2: 'R2' },
      allowReuseRight: false,
      allowUnmatched: false,
      partialCredit: true,
    };
  }
  if (preset === '3-2-unmatched') {
    return {
      leftItems: [
        { id: 'L1', text: '' },
        { id: 'L2', text: '' },
        { id: 'L3', text: '' },
      ],
      rightItems: [
        { id: 'R1', text: '' },
        { id: 'R2', text: '' },
      ],
      correctPairs: { L1: 'R1', L2: 'R2', L3: null },
      allowReuseRight: false,
      allowUnmatched: true,
      partialCredit: true,
    };
  }
  return {
    leftItems: [
      { id: 'L1', text: '' },
      { id: 'L2', text: '' },
      { id: 'L3', text: '' },
    ],
    rightItems: [
      { id: 'R1', text: '' },
      { id: 'R2', text: '' },
    ],
    correctPairs: { L1: 'R1', L2: 'R2', L3: 'R1' },
    allowReuseRight: true,
    allowUnmatched: false,
    partialCredit: true,
  };
}

/**
 * Interactive Exam Builder supporting all 3 question types, per-question point setup, and class permissions.
 */
function renderExamBuilder(app, initialExam, classes, { onCancel, onSaved }) {
  const exam = JSON.parse(JSON.stringify(initialExam));
  if (!exam.allowedClassMode) exam.allowedClassMode = 'open_classes';
  if (!Array.isArray(exam.allowedClassIds)) exam.allowedClassIds = [];

  function totalPoints() {
    return (
      Math.round(
        exam.questions.reduce((acc, q) => acc + (Number(q.points) || 0), 0) * 100
      ) / 100
    );
  }

  function render() {
    applyThemeColor(exam.themeColor);

    const questionsHtml = exam.questions
      .map((q, qIdx) => renderBuilderQuestionCard(q, qIdx, exam.questions.length))
      .join('');

    const classCheckboxesHtml =
      classes.length === 0
        ? `<span class="muted">Chưa có lớp nào được tạo trong mục Lớp &amp; Danh sách HS.</span>`
        : classes
            .map(
              (c) => `
              <label class="switch-row" style="padding:6px 10px;border:1px solid var(--border);border-radius:8px;background:#fff;">
                <input type="checkbox" data-ex-cls-id="${escapeHtml(c.id)}" ${
                exam.allowedClassIds.includes(c.id) ? 'checked' : ''
              } />
                <span>Lớp ${escapeHtml(c.name)} (Khối ${c.grade})</span>
              </label>
            `
            )
            .join('');

    app.innerHTML = `
      <div class="form-container" style="max-width:880px;">
        <div class="toolbar">
          <button type="button" class="btn btn-secondary" id="builder-back-btn">← Quay lại danh sách</button>
          <div class="toolbar-group">
            <span class="chip primary" id="builder-summary-chip">${exam.questions.length} câu hỏi • Tổng ${totalPoints()} điểm</span>
            <button type="button" class="btn btn-secondary btn-sm" id="equalize-10-btn" title="Chia đều 10 điểm cho tất cả câu hỏi">Chia đều = 10 điểm</button>
            <button type="button" class="btn btn-primary" id="builder-save-top-btn">Lưu đề thi</button>
          </div>
        </div>

        <div class="card form-header-card">
          <h2 style="margin-top:0;">${exam.id ? 'Chỉnh sửa đề thi' : 'Tạo đề thi mới'}</h2>
          <div class="form-grid">
            <div class="field" style="grid-column:span 2;">
              <label>Tiêu đề bài thi <span class="req">*</span></label>
              <input class="input" id="ex-title" value="${escapeHtml(exam.title)}" placeholder="Ví dụ: Kiểm tra Lý thuyết Tin học Lớp 4" />
            </div>
            <div class="field">
              <label>Mã đề (để trống để tự tạo)</label>
              <input class="input" id="ex-code" value="${escapeHtml(exam.code)}" placeholder="VD: TIN4GK1" style="text-transform:uppercase;" />
            </div>
            <div class="field">
              <label>Môn học</label>
              <input class="input" id="ex-subject" value="${escapeHtml(exam.subject)}" placeholder="Ví dụ: Tin học 4" />
            </div>
            <div class="field">
              <label>Thời gian làm bài (phút, 0 = không giới hạn)</label>
              <input type="number" min="0" max="360" class="input" id="ex-duration" value="${exam.durationMinutes}" />
            </div>
            <div class="field">
              <label>Màu chủ đề kiểu Google Form</label>
              <div class="color-swatches">
                ${THEME_COLORS.map(
                  (c) =>
                    `<button type="button" class="color-swatch ${exam.themeColor === c ? 'active' : ''}" data-color="${c}" style="background:${c};" aria-label="Chọn màu ${c}"></button>`
                ).join('')}
              </div>
            </div>
            <div class="field" style="grid-column:1 / -1;">
              <label>Hướng dẫn / Mô tả bài thi</label>
              <textarea class="textarea" id="ex-desc" placeholder="Ghi chú hướng dẫn cho học sinh...">${escapeHtml(exam.description)}</textarea>
            </div>
          </div>

          <div style="margin-top:14px;padding-top:12px;border-top:1px solid #eef0f2;">
            <strong style="display:block;margin-bottom:8px;">Phạm vi Lớp được vào thi bài này:</strong>
            <div style="display:flex;flex-wrap:wrap;gap:16px;margin-bottom:10px;">
              <label class="switch-row">
                <input type="radio" name="ex_cls_mode" value="open_classes" ${exam.allowedClassMode !== 'selected' ? 'checked' : ''} />
                <span>Tất cả các lớp đang được giáo viên mở vào thi</span>
              </label>
              <label class="switch-row">
                <input type="radio" name="ex_cls_mode" value="selected" ${exam.allowedClassMode === 'selected' ? 'checked' : ''} />
                <span>Chỉ các lớp được chọn bên dưới (khi lớp đó đang mở)</span>
              </label>
            </div>
            ${
              exam.allowedClassMode === 'selected'
                ? `<div style="display:flex;flex-wrap:wrap;gap:8px;padding:10px;background:#f8f9fa;border-radius:8px;">${classCheckboxesHtml}</div>`
                : ''
            }
          </div>

          <div style="display:flex;flex-wrap:wrap;gap:16px;margin-top:14px;padding-top:12px;border-top:1px solid #eef0f2;">
            <label class="switch-row">
              <input type="checkbox" id="ex-active" ${exam.isActive ? 'checked' : ''} />
              <span>Mở cho học sinh làm bài</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-show-result" ${exam.showResultAfterSubmit ? 'checked' : ''} />
              <span>Cho học sinh xem điểm và đáp án sau khi nộp</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-shuffle" ${exam.shuffleQuestions ? 'checked' : ''} />
              <span>Xáo trộn thứ tự câu hỏi (tránh 2 máy giống nhau)</span>
            </label>
            <label class="switch-row">
              <input type="checkbox" id="ex-shuffle-options" ${exam.shuffleOptions !== false ? 'checked' : ''} />
              <span>Xáo trộn thứ tự đáp án trong từng câu</span>
            </label>
          </div>
        </div>

        ${questionsHtml}

        <div class="card">
          <div style="font-weight:600;margin-bottom:10px;">Thêm câu hỏi mới:</div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-soft" data-add-q="single_choice">+ Trắc nghiệm 1 lựa chọn</button>
            <button type="button" class="btn btn-soft" data-add-q="true_false">+ Câu hỏi Đúng / Sai (HS tự ghi Đ/S)</button>
            <button type="button" class="btn btn-soft" data-add-q="matching" data-preset="3-2-reuse">+ Ghép nối (3 trái - 2 phải)</button>
            <button type="button" class="btn btn-soft" data-add-q="matching" data-preset="2-3-distractor">+ Ghép nối (2 trái - 3 phải)</button>
          </div>
        </div>

        <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
          <button type="button" class="btn btn-secondary" id="builder-cancel-btn">Hủy bỏ</button>
          <button type="button" class="btn btn-primary btn-lg" id="builder-save-bottom-btn">Lưu toàn bộ đề thi</button>
        </div>
      </div>
    `;

    bindBuilderEvents();
  }

  function renderBuilderQuestionCard(q, qIdx, totalCount) {
    let typeSpecificHtml = '';

    if (q.type === 'single_choice') {
      typeSpecificHtml = `
        <div style="display:flex;flex-direction:column;gap:8px;">
          <div class="muted">Nhập các phương án và chọn chấm tròn bên trái cho <strong>đáp án đúng</strong>:</div>
          ${q.config.options
            .map(
              (opt, oIdx) => `
              <div style="display:flex;align-items:center;gap:8px;">
                <input type="radio" name="correct_${qIdx}" value="${escapeHtml(opt.id)}" ${q.config.correctOptionId === opt.id ? 'checked' : ''} data-sc-correct="${qIdx}" title="Đặt làm đáp án đúng" />
                <span class="option-badge">${escapeHtml(opt.id)}</span>
                <input class="input" value="${escapeHtml(opt.text)}" placeholder="Nội dung đáp án ${escapeHtml(opt.id)}" data-sc-opt="${qIdx}:${oIdx}" />
                ${
                  q.config.options.length > 2
                    ? `<button type="button" class="btn btn-danger btn-sm" data-sc-remove="${qIdx}:${oIdx}">Xóa</button>`
                    : ''
                }
              </div>
            `
            )
            .join('')}
          ${
            q.config.options.length < 8
              ? `<div><button type="button" class="btn btn-secondary btn-sm" data-sc-add="${qIdx}">+ Thêm lựa chọn</button></div>`
              : ''
          }
        </div>
      `;
    } else if (q.type === 'true_false') {
      typeSpecificHtml = `
        <div class="builder-subbox">
          <div class="field">
            <label>Đáp án đúng của câu hỏi này:</label>
            <div class="tf-grid">
              <label class="tf-option ${q.config.correctAnswer === true ? 'selected-true' : ''}" style="padding:10px;">
                <input type="radio" name="tf_${qIdx}" value="true" ${q.config.correctAnswer === true ? 'checked' : ''} data-tf-correct="${qIdx}" />
                <span>✓ Đúng (Đ)</span>
              </label>
              <label class="tf-option ${q.config.correctAnswer === false ? 'selected-false' : ''}" style="padding:10px;">
                <input type="radio" name="tf_${qIdx}" value="false" ${q.config.correctAnswer === false ? 'checked' : ''} data-tf-correct="${qIdx}" />
                <span>✕ Sai (S)</span>
              </label>
            </div>
          </div>
          <div class="muted">
            Khi làm bài, học sinh sẽ <strong>tự gõ chữ Đ hoặc S</strong>. Hệ thống tự chấp nhận:
            <em>Đ, đ, D, d, Đúng, Đung, Dúng, Dung, đúng, đung</em> (cho Đúng) và <em>S, s, Sai, sai</em> (cho Sai).
          </div>
        </div>
      `;
    } else if (q.type === 'matching') {
      const rightLetter = (idx) => String.fromCharCode(65 + idx);
      typeSpecificHtml = `
        <div style="display:flex;flex-direction:column;gap:12px;">
          <div class="toolbar-group">
            <span class="muted">Mẫu nhanh:</span>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:3-2-reuse">3 trái - 2 phải (nhiều-1)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:3-2-unmatched">3 trái - 2 phải (1 mục trái không nối)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-m-preset="${qIdx}:2-3-distractor">2 trái - 3 phải (1 đáp án nhiễu)</button>
          </div>

          <div class="builder-matching-grid">
            <div class="builder-subbox">
              <strong>Cột A (Bên trái - ${q.config.leftItems.length} mục)</strong>
              ${q.config.leftItems
                .map(
                  (l, lIdx) => `
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="match-num-badge">${lIdx + 1}</span>
                    <input class="input" value="${escapeHtml(l.text)}" placeholder="Mục cột A #${lIdx + 1}" data-m-left="${qIdx}:${lIdx}" />
                    ${
                      q.config.leftItems.length > 2
                        ? `<button type="button" class="btn btn-danger btn-sm" data-m-rm-left="${qIdx}:${lIdx}">×</button>`
                        : ''
                    }
                  </div>
                `
                )
                .join('')}
              ${
                q.config.leftItems.length < 8
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-m-add-left="${qIdx}">+ Thêm mục Cột A</button>`
                  : ''
              }
            </div>

            <div class="builder-subbox">
              <strong>Cột B (Bên phải - ${q.config.rightItems.length} mục)</strong>
              ${q.config.rightItems
                .map(
                  (r, rIdx) => `
                  <div style="display:flex;align-items:center;gap:6px;">
                    <span class="match-num-badge">${rightLetter(rIdx)}</span>
                    <input class="input" value="${escapeHtml(r.text)}" placeholder="Lựa chọn cột B ${rightLetter(rIdx)}" data-m-right="${qIdx}:${rIdx}" />
                    ${
                      q.config.rightItems.length > 2
                        ? `<button type="button" class="btn btn-danger btn-sm" data-m-rm-right="${qIdx}:${rIdx}">×</button>`
                        : ''
                    }
                  </div>
                `
                )
                .join('')}
              ${
                q.config.rightItems.length < 8
                  ? `<button type="button" class="btn btn-secondary btn-sm" data-m-add-right="${qIdx}">+ Thêm mục Cột B</button>`
                  : ''
              }
            </div>
          </div>

          <div class="builder-subbox">
            <strong>Thiết lập cặp ghép đúng:</strong>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${q.config.leftItems
                .map((l, lIdx) => {
                  const cur = q.config.correctPairs[l.id];
                  return `
                    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                      <span style="min-width:180px;font-weight:600;">${lIdx + 1}. ${escapeHtml(l.text || `(Mục A #${lIdx + 1})`)}</span>
                      <span>→</span>
                      <select class="select" style="flex:1;min-width:220px;" data-m-pair="${qIdx}:${escapeHtml(l.id)}">
                        ${q.config.rightItems
                          .map(
                            (r, rIdx) =>
                              `<option value="${escapeHtml(r.id)}" ${cur === r.id ? 'selected' : ''}>${rightLetter(rIdx)}. ${escapeHtml(r.text || `(Mục B ${rightLetter(rIdx)})`)}</option>`
                          )
                          .join('')}
                        <option value="__NONE__" ${cur === null ? 'selected' : ''}>(Không ghép với mục nào)</option>
                      </select>
                    </div>
                  `;
                })
                .join('')}
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:14px;margin-top:8px;padding-top:8px;border-top:1px solid var(--border);">
              <label class="switch-row">
                <input type="checkbox" ${q.config.allowReuseRight ? 'checked' : ''} data-m-flag="${qIdx}:allowReuseRight" />
                <span>Cho phép 1 đáp án Cột B ghép với nhiều mục Cột A</span>
              </label>
              <label class="switch-row">
                <input type="checkbox" ${q.config.allowUnmatched ? 'checked' : ''} data-m-flag="${qIdx}:allowUnmatched" />
                <span>Cho phép mục Cột A không ghép</span>
              </label>
              <label class="switch-row">
                <input type="checkbox" ${q.config.partialCredit !== false ? 'checked' : ''} data-m-flag="${qIdx}:partialCredit" />
                <span>Tính điểm từng cặp ghép đúng</span>
              </label>
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="card builder-question-card" data-q-idx="${qIdx}">
        <div class="builder-q-head">
          <div class="toolbar-group">
            <strong style="color:var(--theme-color);">Câu ${qIdx + 1}</strong>
            <select class="select" style="width:auto;" data-q-type="${qIdx}">
              <option value="single_choice" ${q.type === 'single_choice' ? 'selected' : ''}>Trắc nghiệm 1 lựa chọn</option>
              <option value="true_false" ${q.type === 'true_false' ? 'selected' : ''}>Đúng / Sai (Tự ghi Đ/S)</option>
              <option value="matching" ${q.type === 'matching' ? 'selected' : ''}>Ghép nối tương ứng</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;">
              <span>Điểm câu này:</span>
              <input type="number" step="0.25" min="0.25" max="100" class="input" style="width:86px;padding:6px 8px;font-weight:700;" value="${q.points}" data-q-points="${qIdx}" />
            </label>
          </div>
          <div class="toolbar-group">
            <button type="button" class="btn btn-secondary btn-sm" data-q-move="${qIdx}:-1" ${qIdx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q-move="${qIdx}:1" ${qIdx === totalCount - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="btn btn-secondary btn-sm" data-q-dup="${qIdx}">Nhân bản</button>
            ${
              totalCount > 1
                ? `<button type="button" class="btn btn-danger btn-sm" data-q-del="${qIdx}">Xóa</button>`
                : ''
            }
          </div>
        </div>

        <div class="field" style="margin-bottom:14px;">
          <label>Nội dung câu hỏi <span class="req">*</span></label>
          <textarea class="textarea" data-q-prompt="${qIdx}" placeholder="Nhập nội dung câu hỏi lý thuyết...">${escapeHtml(q.prompt)}</textarea>
        </div>

        ${typeSpecificHtml}

        <div class="field" style="margin-top:12px;">
          <label>Giải thích đáp án (tùy chọn)</label>
          <input class="input" value="${escapeHtml(q.explanation || '')}" data-q-exp="${qIdx}" placeholder="Giải thích ngắn vì sao đáp án này đúng..." />
        </div>
      </div>
    `;
  }

  function bindBuilderEvents() {
    document.getElementById('builder-back-btn').addEventListener('click', onCancel);
    document.getElementById('builder-cancel-btn').addEventListener('click', onCancel);

    document.getElementById('equalize-10-btn').addEventListener('click', () => {
      const n = exam.questions.length;
      if (n === 0) return;
      const base = Math.floor((10 / n) * 100) / 100;
      let sum = 0;
      exam.questions.forEach((q, idx) => {
        if (idx < n - 1) {
          q.points = base;
          sum += base;
        } else {
          q.points = Math.round((10 - sum) * 100) / 100;
        }
      });
      render();
      showToast('Đã chia đều tổng điểm = 10 điểm!', 'success');
    });

    document.getElementById('ex-title').addEventListener('input', (e) => (exam.title = e.target.value));
    document.getElementById('ex-code').addEventListener('input', (e) => (exam.code = e.target.value.toUpperCase()));
    document.getElementById('ex-subject').addEventListener('input', (e) => (exam.subject = e.target.value));
    document.getElementById('ex-duration').addEventListener('input', (e) => {
      exam.durationMinutes = Number.parseInt(e.target.value || '0', 10) || 0;
    });
    document.getElementById('ex-desc').addEventListener('input', (e) => (exam.description = e.target.value));
    document.getElementById('ex-active').addEventListener('change', (e) => (exam.isActive = e.target.checked));
    document.getElementById('ex-show-result').addEventListener('change', (e) => (exam.showResultAfterSubmit = e.target.checked));
    document.getElementById('ex-shuffle').addEventListener('change', (e) => (exam.shuffleQuestions = e.target.checked));
    document.getElementById('ex-shuffle-options').addEventListener('change', (e) => (exam.shuffleOptions = e.target.checked));

    app.querySelectorAll('input[name="ex_cls_mode"]').forEach((r) => {
      r.addEventListener('change', () => {
        exam.allowedClassMode = r.value;
        render();
      });
    });

    app.querySelectorAll('[data-ex-cls-id]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const cid = cb.dataset.exClsId;
        const set = new Set(exam.allowedClassIds);
        if (cb.checked) set.add(cid);
        else set.delete(cid);
        exam.allowedClassIds = Array.from(set);
      });
    });

    app.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        exam.themeColor = btn.dataset.color;
        render();
      });
    });

    app.querySelectorAll('[data-q-type]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const idx = Number(sel.dataset.qType);
        const old = exam.questions[idx];
        const next = createBlankQuestion(sel.value);
        next.prompt = old.prompt;
        next.points = old.points;
        next.explanation = old.explanation;
        exam.questions[idx] = next;
        render();
      });
    });

    app.querySelectorAll('[data-q-points]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const idx = Number(inp.dataset.qPoints);
        exam.questions[idx].points = Number(inp.value) || 0;
        const chip = document.getElementById('builder-summary-chip');
        if (chip) {
          chip.textContent = `${exam.questions.length} câu hỏi • Tổng ${totalPoints()} điểm`;
        }
      });
    });

    app.querySelectorAll('[data-q-prompt]').forEach((ta) => {
      ta.addEventListener('input', () => {
        exam.questions[Number(ta.dataset.qPrompt)].prompt = ta.value;
      });
    });

    app.querySelectorAll('[data-q-exp]').forEach((inp) => {
      inp.addEventListener('input', () => {
        exam.questions[Number(inp.dataset.qExp)].explanation = inp.value;
      });
    });

    app.querySelectorAll('[data-q-move]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [idxStr, dirStr] = btn.dataset.qMove.split(':');
        const idx = Number(idxStr);
        const target = idx + Number(dirStr);
        if (target < 0 || target >= exam.questions.length) return;
        [exam.questions[idx], exam.questions[target]] = [exam.questions[target], exam.questions[idx]];
        render();
      });
    });

    app.querySelectorAll('[data-q-dup]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qDup);
        const clone = JSON.parse(JSON.stringify(exam.questions[idx]));
        delete clone.id;
        exam.questions.splice(idx + 1, 0, clone);
        render();
      });
    });

    app.querySelectorAll('[data-q-del]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.qDel);
        if (exam.questions.length <= 1) return;
        exam.questions.splice(idx, 1);
        render();
      });
    });

    app.querySelectorAll('[data-sc-correct]').forEach((radio) => {
      radio.addEventListener('change', () => {
        exam.questions[Number(radio.dataset.scCorrect)].config.correctOptionId = radio.value;
      });
    });

    app.querySelectorAll('[data-sc-opt]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, oIdx] = inp.dataset.scOpt.split(':').map(Number);
        exam.questions[qIdx].config.options[oIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-sc-add]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.scAdd)];
        const used = new Set(q.config.options.map((o) => o.id));
        let letter = 'A';
        for (let i = 0; i < 8; i += 1) {
          const candidate = String.fromCharCode(65 + i);
          if (!used.has(candidate)) {
            letter = candidate;
            break;
          }
        }
        q.config.options.push({ id: letter, text: '' });
        render();
      });
    });

    app.querySelectorAll('[data-sc-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, oIdx] = btn.dataset.scRemove.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.options.length <= 2) return;
        const removed = q.config.options.splice(oIdx, 1)[0];
        if (q.config.correctOptionId === removed.id) {
          q.config.correctOptionId = q.config.options[0].id;
        }
        render();
      });
    });

    app.querySelectorAll('[data-tf-correct]').forEach((radio) => {
      radio.addEventListener('change', () => {
        const qIdx = Number(radio.dataset.tfCorrect);
        exam.questions[qIdx].config.correctAnswer = radio.value === 'true';
        render();
      });
    });

    app.querySelectorAll('[data-m-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdxStr, preset] = btn.dataset.mPreset.split(':');
        exam.questions[Number(qIdxStr)].config = buildMatchingPreset(preset);
        render();
      });
    });

    app.querySelectorAll('[data-m-left]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, lIdx] = inp.dataset.mLeft.split(':').map(Number);
        exam.questions[qIdx].config.leftItems[lIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-m-right]').forEach((inp) => {
      inp.addEventListener('input', () => {
        const [qIdx, rIdx] = inp.dataset.mRight.split(':').map(Number);
        exam.questions[qIdx].config.rightItems[rIdx].text = inp.value;
      });
    });

    app.querySelectorAll('[data-m-add-left]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.mAddLeft)];
        const newId = `L${Date.now().toString(36).slice(-4)}${q.config.leftItems.length + 1}`;
        q.config.leftItems.push({ id: newId, text: '' });
        q.config.correctPairs[newId] = q.config.rightItems[0].id;
        render();
      });
    });

    app.querySelectorAll('[data-m-rm-left]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, lIdx] = btn.dataset.mRmLeft.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.leftItems.length <= 2) return;
        const removed = q.config.leftItems.splice(lIdx, 1)[0];
        delete q.config.correctPairs[removed.id];
        render();
      });
    });

    app.querySelectorAll('[data-m-add-right]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = exam.questions[Number(btn.dataset.mAddRight)];
        const newId = `R${Date.now().toString(36).slice(-4)}${q.config.rightItems.length + 1}`;
        q.config.rightItems.push({ id: newId, text: '' });
        render();
      });
    });

    app.querySelectorAll('[data-m-rm-right]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const [qIdx, rIdx] = btn.dataset.mRmRight.split(':').map(Number);
        const q = exam.questions[qIdx];
        if (q.config.rightItems.length <= 2) return;
        const removed = q.config.rightItems.splice(rIdx, 1)[0];
        const fallback = q.config.rightItems[0].id;
        for (const k of Object.keys(q.config.correctPairs)) {
          if (q.config.correctPairs[k] === removed.id) {
            q.config.correctPairs[k] = fallback;
          }
        }
        render();
      });
    });

    app.querySelectorAll('[data-m-pair]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const [qIdxStr, leftId] = sel.dataset.mPair.split(':');
        const q = exam.questions[Number(qIdxStr)];
        q.config.correctPairs[leftId] = sel.value === '__NONE__' ? null : sel.value;
        if (sel.value === '__NONE__') {
          q.config.allowUnmatched = true;
          render();
        }
      });
    });

    app.querySelectorAll('[data-m-flag]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const [qIdxStr, flag] = cb.dataset.mFlag.split(':');
        exam.questions[Number(qIdxStr)].config[flag] = cb.checked;
      });
    });

    app.querySelectorAll('[data-add-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        exam.questions.push(createBlankQuestion(btn.dataset.addQ, btn.dataset.preset));
        render();
      });
    });

    const saveExam = async () => {
      try {
        if (exam.id) {
          await apiRequest(`/api/teacher/exams/${encodeURIComponent(exam.id)}`, {
            method: 'PUT',
            body: exam,
            auth: true,
          });
          showToast('Đã cập nhật đề thi thành công!', 'success');
        } else {
          const created = await apiRequest('/api/teacher/exams', {
            method: 'POST',
            body: exam,
            auth: true,
          });
          showToast(`Đã tạo đề thi mới (Mã: ${created.code})!`, 'success');
        }
        onSaved();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    document.getElementById('builder-save-top-btn').addEventListener('click', saveExam);
    document.getElementById('builder-save-bottom-btn').addEventListener('click', saveExam);
  }

  render();
}
