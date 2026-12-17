import { apiRequest } from './api.js?v=20261217b';
import { mountMatchingBoard, renderMatchingReviewHtml } from './matching.js?v=20261217b';
import {
  escapeHtml,
  formatDateTime,
  formatDuration,
  formatClock,
  statusChipHtml,
  showToast,
  confirmDialog,
  DEFAULT_THEME_COLOR,
  resolveThemeColor,
  applyThemeColor,
  withBusyButton,
  saveExamDraft,
  loadExamDraft,
  clearExamDraft,
  generateAttemptId,
  savePendingSubmission,
  loadPendingSubmission,
  clearPendingSubmission,
  renderQuestionImageHtml,
  renderInlineImageHtml,
} from './utils.js?v=20261217b';

const TRUE_TOKENS = new Set(['đ', 'd', 'đúng', 'đung', 'dúng', 'dung']);
const FALSE_TOKENS = new Set(['s', 'sai']);

function previewTrueFalseInput(raw) {
  const cleaned = String(raw ?? '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/g, ' ');
  if (!cleaned) return { empty: true, badgeHtml: '' };
  const lower = cleaned.toLowerCase();
  if (TRUE_TOKENS.has(lower)) {
    return { empty: false, badgeHtml: '<span class="chip info">Đúng</span>' };
  }
  if (FALSE_TOKENS.has(lower)) {
    return { empty: false, badgeHtml: '<span class="chip info">Sai</span>' };
  }
  return { empty: false, badgeHtml: '' };
}

/**
 * Render the Student Home / Exam selection screen.
 * @param {HTMLElement} app
 */
export async function renderStudentHome(app) {
  applyThemeColor(DEFAULT_THEME_COLOR);
  app.innerHTML = `
    <div class="form-container">
      <div class="card hero-card">
        <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
        <h1>Bài Thi Lý Thuyết</h1>
        <form id="join-exam-form" class="code-join-row">
          <input id="join-code-input" class="input" placeholder="Nhập mã đề thi..." maxlength="24" required />
          <button type="submit" class="btn btn-primary" id="join-exam-btn">Vào thi</button>
        </form>
      </div>

      <div class="toolbar">
        <h2 style="margin:6px 0;font-size:18px;">Bài thi đang mở</h2>
        <button type="button" class="btn btn-secondary btn-sm" id="refresh-exams-btn">Tải lại</button>
      </div>

      <div id="open-exams-list" class="exam-grid">
        <div class="card empty-state">Đang tải danh sách bài thi...</div>
      </div>
    </div>
  `;

  document.getElementById('join-exam-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = document.getElementById('join-code-input').value.trim().toUpperCase();
    if (!code) return;
    const btn = document.getElementById('join-exam-btn');
    if (btn) btn.disabled = true;
    window.location.hash = `#/exam/${encodeURIComponent(code)}`;
  });

  const refreshBtn = document.getElementById('refresh-exams-btn');
  refreshBtn.addEventListener('click', () =>
    withBusyButton(refreshBtn, () => loadOpenExams({ forceNetwork: true }), 'Đang tải...')
  );
  await loadOpenExams();
}

const EXAMS_LIST_CACHE_KEY = 'cache_public_exams_v2';
const EXAMS_LIST_DISPLAY_TTL_MS = 15 * 60 * 1000;
const EXAMS_LIST_GATE_FAST_TTL_MS = 90 * 1000;
const EXAM_PREFETCH_PREFIX = 'cache_public_exam_v2_';
const EXAM_PREFETCH_TTL_MS = 60000;

function readCachedExamsListRecord() {
  try {
    const raw = localStorage.getItem(EXAMS_LIST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return { fetchedAt: 0, exams: parsed };
    }
    if (!parsed || !Array.isArray(parsed.exams)) return null;
    if (Date.now() - Number(parsed.fetchedAt || 0) > EXAMS_LIST_DISPLAY_TTL_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedExamsListRecord(exams) {
  try {
    localStorage.setItem(
      EXAMS_LIST_CACHE_KEY,
      JSON.stringify({ fetchedAt: Date.now(), exams: exams || [] })
    );
  } catch {
    // Ignore storage quota overflow
  }
}

function readFreshCachedExamSummary(codeOrId) {
  const rec = readCachedExamsListRecord();
  if (!rec || Date.now() - Number(rec.fetchedAt || 0) > EXAMS_LIST_GATE_FAST_TTL_MS) {
    return null;
  }
  const key = String(codeOrId || '').trim().toUpperCase();
  if (!key) return null;
  const found = rec.exams.find(
    (e) =>
      String(e.code || '').trim().toUpperCase() === key ||
      String(e.id || '').trim().toUpperCase() === key
  );
  if (!found || !Array.isArray(found.allowedClasses)) return null;
  if (!found.allowedClasses.every((c) => Array.isArray(c.students))) return null;
  return found;
}

function readCachedExamPayload(codeOrId) {
  try {
    const key = String(codeOrId || '').trim().toUpperCase();
    const raw = sessionStorage.getItem(`${EXAM_PREFETCH_PREFIX}${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Date.now() - Number(parsed.fetchedAt || 0) >= EXAM_PREFETCH_TTL_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeCachedExamPayload(payload) {
  try {
    if (!payload?.exam) return;
    const record = JSON.stringify({ fetchedAt: Date.now(), payload });
    const keys = new Set([
      String(payload.exam.code || '').trim().toUpperCase(),
      String(payload.exam.id || '').trim().toUpperCase(),
    ]);
    keys.forEach((k) => {
      if (k) sessionStorage.setItem(`${EXAM_PREFETCH_PREFIX}${k}`, record);
    });
  } catch {
    // Ignore storage quota overflow
  }
}

function clearCachedExamPayload(exam) {
  try {
    localStorage.removeItem(EXAMS_LIST_CACHE_KEY);
    localStorage.removeItem('exam_tc_v2_exams');
    sessionStorage.removeItem('cache_public_exams_v1');
    const tcSubKeys = [];
    for (let i = 0; i < sessionStorage.length; i += 1) {
      const k = sessionStorage.key(i);
      if (k && k.startsWith('exam_tc_v2_subs_')) tcSubKeys.push(k);
    }
    tcSubKeys.forEach((k) => sessionStorage.removeItem(k));
    if (!exam) return;
    [exam.code, exam.id].forEach((k) => {
      const clean = String(k || '').trim().toUpperCase();
      if (clean) {
        sessionStorage.removeItem(`${EXAM_PREFETCH_PREFIX}${clean}`);
        sessionStorage.removeItem(`cache_public_exam_v1_${clean}`);
      }
    });
  } catch {}
}

function triggerExamPrefetch(examCode) {
  const clean = String(examCode || '').trim();
  if (!clean || readCachedExamPayload(clean)) return;
  apiRequest(`/api/exams/${encodeURIComponent(clean)}`)
    .then((payload) => writeCachedExamPayload(payload))
    .catch(() => {});
}

function prefetchTopExam(exams) {
  if (!Array.isArray(exams) || exams.length === 0) return;
  const target = exams.find((e) => e.allowedClasses && e.allowedClasses.length > 0) || exams[0];
  if (!target?.code || readCachedExamPayload(target.code)) return;
  const jitterMs = 20 + Math.floor(Math.random() * 110);
  setTimeout(() => {
    const h = window.location.hash || '#/';
    if (h && h !== '#' && h !== '#/') return;
    triggerExamPrefetch(target.code);
  }, jitterMs);
}

function renderExamsGridHtml(exams) {
  if (!exams || exams.length === 0) {
    return `
      <div class="card empty-state" style="grid-column:1/-1;">
        Hiện chưa có bài thi nào đang mở. Em hãy chờ thầy/cô mở bài thi nhé!
      </div>
    `;
  }

  return exams
    .map((ex) => {
      const cardColor = resolveThemeColor(ex.themeColor);
      const openClassBadges =
        ex.allowedClasses && ex.allowedClasses.length > 0
          ? `<span class="chip success">Lớp đang thi: ${ex.allowedClasses.map((c) => escapeHtml(c.name)).join(', ')}</span>`
          : `<span class="chip warning">Chưa mở lớp nào vào thi</span>`;

      return `
        <div class="card exam-list-card" style="border-top-color:${escapeHtml(cardColor)}">
          <div>
            <div class="meta-chips" style="margin-bottom:8px;">
              <span class="chip primary">Mã: ${escapeHtml(ex.code)}</span>
              ${ex.subject ? `<span class="chip">${escapeHtml(ex.subject)}</span>` : ''}
              ${openClassBadges}
            </div>
            <h3>${escapeHtml(ex.title)}</h3>
            ${ex.description ? `<p class="muted" style="margin:0 0 10px;">${escapeHtml(ex.description)}</p>` : ''}
            <div class="meta-chips">
              <span class="chip">${ex.questionCount} câu hỏi</span>
              <span class="chip">${ex.totalPoints} điểm</span>
              <span class="chip">${ex.durationMinutes > 0 ? `${ex.durationMinutes} phút` : 'Không giới hạn giờ'}</span>
              ${
                ex.allowMultipleAttempts
                  ? '<span class="chip info">Làm nhiều lần</span>'
                  : '<span class="chip">Thi 1 lần</span>'
              }
            </div>
          </div>
          <div>
            <a href="#/exam/${encodeURIComponent(ex.code)}"
               data-prefetch-exam="${escapeHtml(ex.code)}"
               class="btn btn-primary"
               style="width:100%;background:${escapeHtml(cardColor)};border-color:${escapeHtml(cardColor)};">
              Chọn lớp &amp; Làm bài
            </a>
          </div>
        </div>
      `;
    })
    .join('');
}

function bindExamCardPrefetchEvents(listEl) {
  if (!listEl) return;
  listEl.querySelectorAll('[data-prefetch-exam]').forEach((link) => {
    const warm = () => triggerExamPrefetch(link.dataset.prefetchExam);
    link.addEventListener('mouseenter', warm, { once: true });
    link.addEventListener('focus', warm, { once: true });
    link.addEventListener('touchstart', warm, { once: true, passive: true });
  });
}

async function loadOpenExams({ forceNetwork = false } = {}) {
  const listEl = document.getElementById('open-exams-list');
  if (!listEl) return;

  // Instant 0ms render from persistent localStorage cache (stale-while-revalidate)
  let hadCache = false;
  if (!forceNetwork) {
    const cachedRec = readCachedExamsListRecord();
    if (cachedRec && Array.isArray(cachedRec.exams)) {
      listEl.innerHTML = renderExamsGridHtml(cachedRec.exams);
      bindExamCardPrefetchEvents(listEl);
      hadCache = true;
    }
  }

  try {
    const data = await apiRequest('/api/exams', { noDedup: forceNetwork });
    const exams = data.exams || [];
    writeCachedExamsListRecord(exams);
    if (listEl.isConnected) {
      listEl.innerHTML = renderExamsGridHtml(exams);
      bindExamCardPrefetchEvents(listEl);
    }
    prefetchTopExam(exams);
  } catch (err) {
    if (!hadCache && listEl.isConnected) {
      listEl.innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }
  }
}

/**
 * Render Google-Forms-style Student Exam Runner with Roster selection & one-attempt lock.
 * @param {HTMLElement} app
 * @param {string} codeOrId
 */
export async function renderStudentExam(app, codeOrId, { forceNetwork = false } = {}) {
  const prefetched = !forceNetwork ? readCachedExamPayload(codeOrId) : null;
  let payload = prefetched?.payload || null;
  let examFetchedAt = prefetched?.fetchedAt || Date.now();
  let questionsLoadPromise = null;
  let questionsLoadError = null;

  if (!payload && !forceNetwork) {
    const fastSummary = readFreshCachedExamSummary(codeOrId);
    if (fastSummary) {
      const existingDraft = loadExamDraft(fastSummary.id);
      const existingPending = loadPendingSubmission(fastSummary.id);
      if (!existingDraft?.started && !existingPending?.payload?.studentId) {
        // 0ms Instant Roster Picker Gate using roster bundled in /api/exams while questions fetch in parallel!
        payload = {
          exam: fastSummary,
          allowedClasses: JSON.parse(JSON.stringify(fastSummary.allowedClasses)),
          questions: [],
        };
      }
    }
  }

  const renderExamOpenError = (err) => {
    applyThemeColor(DEFAULT_THEME_COLOR);
    app.innerHTML = `
      <div class="form-container">
        <div class="card empty-state">
          <h2 style="margin-top:0;">Không thể mở bài thi</h2>
          <p>${escapeHtml(err.message)}</p>
          <a href="#/" class="btn btn-primary">Quay lại trang chủ</a>
        </div>
      </div>
    `;
  };

  if (!payload) {
    app.innerHTML = `<div class="form-container"><div class="card empty-state" id="exam-loading-msg">Đang tải đề thi và danh sách lớp...</div></div>`;
    try {
      payload = await apiRequest(`/api/exams/${encodeURIComponent(codeOrId)}`, {
        noDedup: forceNetwork,
        onRetry(nextAttempt, total) {
          const msgEl = document.getElementById('exam-loading-msg');
          if (msgEl) {
            msgEl.textContent = `Lớp đang có nhiều bạn truy cập cùng lúc, đang kết nối (${nextAttempt}/${total})...`;
          }
        },
      });
      examFetchedAt = Date.now();
      writeCachedExamPayload(payload);
    } catch (err) {
      renderExamOpenError(err);
      return;
    }
  }

  const { exam } = payload;
  let allowedClasses = payload.allowedClasses || [];
  let questions = payload.questions || [];
  applyThemeColor(exam.themeColor);

  const allAllowedStudents = new Map();
  const rebuildAllowedStudentsMap = () => {
    allAllowedStudents.clear();
    for (const cls of allowedClasses) {
      for (const stu of cls.students || []) {
        allAllowedStudents.set(stu.id, {
          ...stu,
          classId: cls.id,
          className: cls.name,
          grade: cls.grade,
        });
      }
    }
  };
  rebuildAllowedStudentsMap();

  if (questions.length === 0) {
    questionsLoadPromise = apiRequest(`/api/exams/${encodeURIComponent(codeOrId)}`)
      .then((fresh) => {
        examFetchedAt = Date.now();
        writeCachedExamPayload(fresh);
        if (fresh.exam) {
          exam.allowMultipleAttempts = Boolean(fresh.exam.allowMultipleAttempts);
        }
        questions = fresh.questions || [];
        const prevSnap = JSON.stringify(allowedClasses);
        allowedClasses = fresh.allowedClasses || allowedClasses;
        rebuildAllowedStudentsMap();
        if (!state.started && JSON.stringify(allowedClasses) !== prevSnap) {
          if (state.studentId) {
            const cur = allAllowedStudents.get(state.studentId);
            if (!cur || (!exam.allowMultipleAttempts && cur.hasSubmitted)) {
              state.studentId = '';
            }
          }
          const h = decodeURIComponent((window.location.hash || '').replace(/^#\/exam\//, ''));
          if (h.toUpperCase() === String(codeOrId).trim().toUpperCase()) {
            renderRosterPickerGate();
          }
        }
        return fresh;
      })
      .catch((err) => {
        questionsLoadError = err;
        if (!state.started) {
          renderExamOpenError(err);
        }
        throw err;
      })
      .finally(() => {
        questionsLoadPromise = null;
      });
  }

  // Restore draft ONLY if the previously selected student is still allowed (and hasn't submitted on 1-attempt exams)
  const savedDraft = loadExamDraft(exam.id);

  const draftStudent = savedDraft?.studentId ? allAllowedStudents.get(savedDraft.studentId) : null;
  const canResumeDraft = Boolean(
    savedDraft?.started && draftStudent && (exam.allowMultipleAttempts || !draftStudent.hasSubmitted)
  );
  if (savedDraft?.started && (!draftStudent || (!exam.allowMultipleAttempts && draftStudent.hasSubmitted))) {
    clearExamDraft(exam.id);
  }
  if (canResumeDraft && Array.isArray(savedDraft.questionsLayout) && savedDraft.questionsLayout.length === questions.length) {
    questions = savedDraft.questionsLayout;
  }

  const state = {
    started: canResumeDraft,
    startedAt: canResumeDraft ? savedDraft.startedAt : new Date().toISOString(),
    attemptId: canResumeDraft && savedDraft.attemptId ? savedDraft.attemptId : generateAttemptId(),
    selectedClassId: canResumeDraft
      ? draftStudent.classId
      : allowedClasses.length === 1
      ? allowedClasses[0].id
      : '',
    studentId: canResumeDraft ? draftStudent.id : '',
    studentName: canResumeDraft ? draftStudent.fullName : '',
    studentClass: canResumeDraft ? draftStudent.className : '',
    studentCode: canResumeDraft ? draftStudent.studentCode : '',
    studentFilter: '',
    answers: canResumeDraft ? savedDraft.answers || {} : {},
    submitting: false,
  };

  let timerInterval = null;
  const cleanups = [];

  function persistDraft() {
    saveExamDraft(exam.id, {
      started: state.started,
      startedAt: state.startedAt,
      attemptId: state.attemptId,
      studentId: state.studentId,
      questionsLayout: questions,
      answers: state.answers,
    });
  }

  function isQuestionAnswered(q) {
    const ans = state.answers[q.id];
    if (!ans) return false;
    if (q.type === 'single_choice') return Boolean(ans.selectedOptionId);
    if (q.type === 'true_false') return typeof ans.text === 'string' && ans.text.trim().length > 0;
    if (q.type === 'matching') {
      const pairs = ans.pairs || {};
      return Object.values(pairs).some((v) => Boolean(v));
    }
    return false;
  }

  function updateProgressUI() {
    const answeredCount = questions.filter(isQuestionAnswered).length;
    const total = questions.length;
    const pct = total > 0 ? Math.round((answeredCount / total) * 100) : 0;
    const textEl = document.getElementById('progress-text');
    const fillEl = document.getElementById('progress-fill');
    if (textEl) textEl.textContent = `Đã trả lời ${answeredCount} / ${total} câu`;
    if (fillEl) fillEl.style.width = `${pct}%`;

    questions.forEach((q) => {
      const card = document.getElementById(`q-card-${q.id}`);
      if (card) {
        card.classList.toggle('answered', isQuestionAnswered(q));
      }
    });
  }

  function renderRosterPickerGate() {
    if (!allowedClasses || allowedClasses.length === 0) {
      app.innerHTML = `
        <div class="form-container">
          <div class="card form-header-card">
            <div class="meta-chips" style="margin-bottom:8px;">
              <span class="chip primary">Mã đề: ${escapeHtml(exam.code)}</span>
            </div>
            <h1 class="exam-title">${escapeHtml(exam.title)}</h1>
            <div class="review-box" style="background:var(--warning-bg);border-color:#f9ab00;color:#7a4400;">
              <strong>Chưa mở lớp vào thi.</strong> Vui lòng đợi giáo viên mở lớp rồi bấm "Tải lại".
            </div>
            <div style="margin-top:16px;display:flex;gap:10px;">
              <a href="#/" class="btn btn-back">Quay lại</a>
              <button type="button" class="btn btn-primary" id="retry-roster-btn">Tải lại</button>
            </div>
          </div>
        </div>
      `;
      const retryRosterBtn = document.getElementById('retry-roster-btn');
      retryRosterBtn.addEventListener('click', () =>
        withBusyButton(
          retryRosterBtn,
          () => renderStudentExam(app, codeOrId, { forceNetwork: true }),
          'Đang tải...'
        )
      );
      return;
    }

    const activeClass = allowedClasses.find((c) => c.id === state.selectedClassId) || null;
    const classPillsHtml = allowedClasses
      .map(
        (c) => `
        <button type="button" class="roster-class-pill ${c.id === state.selectedClassId ? 'active' : ''}" data-pick-class="${escapeHtml(c.id)}">
          Lớp ${escapeHtml(c.name)} <small class="muted">(Khối ${c.grade} • ${c.students.length} HS)</small>
        </button>
      `
      )
      .join('');

    let studentsSectionHtml = '';
    if (activeClass) {
      const keyword = state.studentFilter.trim().toLowerCase();
      const filteredStudents = activeClass.students.filter(
        (s) =>
          !keyword ||
          s.fullName.toLowerCase().includes(keyword) ||
          (s.studentCode || '').toLowerCase().includes(keyword)
      );

      studentsSectionHtml = `
        <div class="field" style="margin-bottom:8px;">
          <input id="stu-search-input" class="input" placeholder="Tìm nhanh tên học sinh lớp ${escapeHtml(activeClass.name)}..." value="${escapeHtml(state.studentFilter)}" />
        </div>
        ${
          filteredStudents.length === 0
            ? `<div class="empty-state" style="padding:20px;">Không có học sinh phù hợp.</div>`
            : `
            <div class="student-picker-grid">
              ${filteredStudents
                .map((s, idx) => {
                  const isSelected = state.studentId === s.id;
                  const isLocked = Boolean(s.hasSubmitted && !exam.allowMultipleAttempts);
                  const subCount = Number(s.submissionCount) || (s.hasSubmitted ? 1 : 0);
                  return `
                    <button type="button"
                            class="student-pick-card ${isSelected ? 'selected' : ''}"
                            data-pick-student="${escapeHtml(s.id)}"
                            ${isLocked ? 'disabled' : ''}>
                      <div style="font-weight:700;font-size:15px;">${idx + 1}. ${escapeHtml(s.fullName)}</div>
                      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                        ${s.studentCode ? `<span class="chip">${escapeHtml(s.studentCode)}</span>` : ''}
                        ${
                          isLocked
                            ? '<span class="chip success">Đã thi xong</span>'
                            : subCount > 0
                            ? `<span class="chip info">Đã làm ${subCount} lần</span>`
                            : ''
                        }
                        ${!isLocked && isSelected ? '<span class="chip primary">Đang chọn</span>' : ''}
                      </div>
                    </button>
                  `;
                })
                .join('')}
            </div>
          `
        }
      `;
    }

    const chosenStu = state.studentId ? allAllowedStudents.get(state.studentId) : null;

    app.innerHTML = `
      <div class="form-container">
        <div class="card form-header-card">
          <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
          <div class="meta-chips" style="margin-bottom:10px;">
            <span class="chip primary">Mã đề: ${escapeHtml(exam.code)}</span>
            ${exam.subject ? `<span class="chip">${escapeHtml(exam.subject)}</span>` : ''}
            <span class="chip">${exam.questionCount} câu • ${exam.totalPoints} điểm</span>
            <span class="chip">${exam.durationMinutes > 0 ? `${exam.durationMinutes} phút` : 'Không giới hạn giờ'}</span>
            ${
              exam.allowMultipleAttempts
                ? '<span class="chip info">Làm nhiều lần</span>'
                : '<span class="chip">Thi 1 lần</span>'
            }
          </div>
          <h1 class="exam-title">${escapeHtml(exam.title)}</h1>
          ${exam.description ? `<p class="exam-desc">${escapeHtml(exam.description)}</p>` : ''}
        </div>

        <div class="card">
          <h3 style="margin-top:0;margin-bottom:10px;">Chọn Lớp</h3>
          <div class="roster-class-pills">${classPillsHtml}</div>

          ${
            activeClass
              ? `<h3 style="margin:12px 0 8px;">Chọn Tên học sinh</h3>${studentsSectionHtml}`
              : ''
          }

          <div class="gate-actions">
            <a href="#/" class="btn btn-back">Quay lại</a>
            <div class="gate-start-group">
              ${
                chosenStu
                  ? `<span class="chip primary">${escapeHtml(chosenStu.fullName)} (${escapeHtml(chosenStu.className)})</span>`
                  : ''
              }
              <button type="button" class="btn btn-primary btn-lg" id="start-exam-btn" ${!chosenStu ? 'disabled' : ''}>
                Bắt đầu làm bài ${exam.durationMinutes > 0 ? `(${exam.durationMinutes} phút)` : ''}
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    app.querySelectorAll('[data-pick-class]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedClassId = btn.dataset.pickClass;
        state.studentId = '';
        state.studentFilter = '';
        renderRosterPickerGate();
      });
    });

    const searchInp = document.getElementById('stu-search-input');
    if (searchInp) {
      searchInp.addEventListener('input', (e) => {
        state.studentFilter = e.target.value;
        renderRosterPickerGate();
        const nextSearch = document.getElementById('stu-search-input');
        if (nextSearch) {
          nextSearch.focus();
          nextSearch.setSelectionRange(nextSearch.value.length, nextSearch.value.length);
        }
      });
    }

    app.querySelectorAll('[data-pick-student]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const stu = allAllowedStudents.get(btn.dataset.pickStudent);
        if (!stu || (!exam.allowMultipleAttempts && stu.hasSubmitted)) return;
        state.studentId = stu.id;
        state.studentName = stu.fullName;
        state.studentClass = stu.className;
        state.studentCode = stu.studentCode;
        renderRosterPickerGate();
      });
    });

    const startBtn = document.getElementById('start-exam-btn');
    startBtn.addEventListener('click', () =>
      withBusyButton(
        startBtn,
        async () => {
          if (!state.studentId) return;
          if (questionsLoadPromise) {
            try {
              await questionsLoadPromise;
            } catch {
              return;
            }
          }
          if (questionsLoadError) {
            renderExamOpenError(questionsLoadError);
            return;
          }
          if (!Array.isArray(questions) || questions.length === 0 || Date.now() - examFetchedAt >= 120000) {
            try {
              const fresh = await apiRequest(
                `/api/exams/${encodeURIComponent(exam.code)}?studentId=${encodeURIComponent(state.studentId)}`
              );
              if (Array.isArray(fresh.questions)) {
                questions = fresh.questions;
                examFetchedAt = Date.now();
              }
            } catch (err) {
              showToast(err.message, 'error');
              await renderStudentExam(app, codeOrId, { forceNetwork: true });
              return;
            }
          }
          const latestStu = allAllowedStudents.get(state.studentId);
          if (!latestStu || (!exam.allowMultipleAttempts && latestStu.hasSubmitted)) {
            showToast('Học sinh này đã nộp bài thi rồi, không được làm bài lại!', 'error');
            state.studentId = '';
            renderRosterPickerGate();
            return;
          }
          state.started = true;
          state.startedAt = new Date().toISOString();
          persistDraft();
          renderExamForm();
        },
        'Đang mở đề...'
      )
    );
  }

  function renderExamForm() {
    while (cleanups.length) {
      cleanups.pop()();
    }

    const questionsHtml = questions
      .map((q, idx) => {
        let bodyHtml = '';

        if (q.type === 'single_choice') {
          const selectedId = state.answers[q.id]?.selectedOptionId || '';
          bodyHtml = `
            <div class="options-list" data-sc-group="${escapeHtml(q.id)}">
              ${q.config.options
                .map(
                  (opt, optIdx) => `
                  <label class="option-row ${selectedId === opt.id ? 'selected' : ''}">
                    <input type="radio" name="q_${escapeHtml(q.id)}" value="${escapeHtml(opt.id)}" ${selectedId === opt.id ? 'checked' : ''} />
                    <span class="option-badge">${String.fromCharCode(65 + optIdx)}</span>
                    <span class="option-content">
                      ${opt.text ? `<span class="option-text">${escapeHtml(opt.text)}</span>` : ''}
                      ${renderInlineImageHtml(opt.imageUrl, `Hình đáp án ${String.fromCharCode(65 + optIdx)}`)}
                    </span>
                  </label>
                `
                )
                .join('')}
            </div>
            <div style="margin-top:8px;text-align:right;">
              <button type="button" class="btn-link" data-clear-q="${escapeHtml(q.id)}">Xóa lựa chọn</button>
            </div>
          `;
        } else if (q.type === 'true_false') {
          const currentText = state.answers[q.id]?.text || '';
          const preview = previewTrueFalseInput(currentText);
          bodyHtml = `
            <div class="tf-input-wrap">
              <div class="tf-input-row">
                <input type="text"
                       class="tf-text-input"
                       data-tf-text="${escapeHtml(q.id)}"
                       value="${escapeHtml(currentText)}"
                       placeholder="Đ hoặc S"
                       autocomplete="off" />
                <span data-tf-preview="${escapeHtml(q.id)}">${preview.badgeHtml}</span>
              </div>
            </div>
          `;
        } else if (q.type === 'matching') {
          bodyHtml = `<div id="matching-host-${escapeHtml(q.id)}"></div>`;
        }

        return `
          <section class="card question-card ${isQuestionAnswered(q) ? 'answered' : ''}" id="q-card-${escapeHtml(q.id)}">
            <div class="q-header">
              <h2 class="q-title"><span class="q-number">Câu ${idx + 1}:</span>${escapeHtml(q.prompt)}</h2>
              <div class="q-meta">
                <span class="q-points">${q.points} điểm</span>
              </div>
            </div>
            ${renderQuestionImageHtml(q.imageUrl || q.config?.imageUrl)}
            ${bodyHtml}
          </section>
        `;
      })
      .join('');

    app.innerHTML = `
      <div class="form-container">
        <div class="exam-sticky-bar">
          <div class="progress-wrap">
            <strong id="progress-text" style="font-size:13px;">Đã trả lời 0 / ${questions.length} câu</strong>
            <div class="progress-bar-bg">
              <div class="progress-bar-fill" id="progress-fill" style="width:0%"></div>
            </div>
          </div>
          ${exam.durationMinutes > 0 ? `<div class="timer-pill" id="exam-timer">00:00</div>` : ''}
        </div>

        <div class="card form-header-card">
          <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
          <div class="meta-chips" style="margin-bottom:10px;">
            <span class="chip primary">Mã đề: ${escapeHtml(exam.code)}</span>
            ${exam.subject ? `<span class="chip">${escapeHtml(exam.subject)}</span>` : ''}
            <span class="chip">${questions.length} câu • Tổng ${exam.totalPoints} điểm</span>
          </div>
          <h1 class="exam-title">${escapeHtml(exam.title)}</h1>
          ${exam.description ? `<p class="exam-desc">${escapeHtml(exam.description)}</p>` : ''}
        </div>

        <div class="card student-info-banner">
          <div>
            <div style="font-size:17px;font-weight:700;">
              ${escapeHtml(state.studentName)} — Lớp ${escapeHtml(state.studentClass)}
              ${state.studentCode ? `<span class="chip" style="margin-left:6px;">SBD: ${escapeHtml(state.studentCode)}</span>` : ''}
            </div>
          </div>
        </div>

        ${questionsHtml}

        <div class="card exam-submit-footer">
          <button type="button" class="btn btn-secondary" id="reset-form-btn">Làm lại</button>
          <button type="button" class="btn btn-primary btn-lg" id="submit-exam-btn">Nộp bài</button>
        </div>
      </div>
    `;

    // Bind single choice, true_false text input, and matching
    questions.forEach((q) => {
      if (q.type === 'single_choice') {
        const group = app.querySelector(`[data-sc-group="${CSS.escape(q.id)}"]`);
        group.querySelectorAll('input[type="radio"]').forEach((radio) => {
          radio.addEventListener('change', () => {
            state.answers[q.id] = { selectedOptionId: radio.value };
            group.querySelectorAll('.option-row').forEach((row) => {
              row.classList.toggle('selected', row.querySelector('input').checked);
            });
            persistDraft();
            updateProgressUI();
          });
        });
      } else if (q.type === 'true_false') {
        const inp = app.querySelector(`[data-tf-text="${CSS.escape(q.id)}"]`);
        const previewEl = app.querySelector(`[data-tf-preview="${CSS.escape(q.id)}"]`);
        inp.addEventListener('input', () => {
          state.answers[q.id] = { text: inp.value };
          if (previewEl) {
            previewEl.innerHTML = previewTrueFalseInput(inp.value).badgeHtml;
          }
          persistDraft();
          updateProgressUI();
        });
      } else if (q.type === 'matching') {
        const host = document.getElementById(`matching-host-${q.id}`);
        const initialPairs = state.answers[q.id]?.pairs || {};
        const disconnect = mountMatchingBoard(host, q, initialPairs, (nextPairs) => {
          state.answers[q.id] = { pairs: nextPairs };
          persistDraft();
          updateProgressUI();
        });
        cleanups.push(disconnect);
      }
    });

    app.querySelectorAll('[data-clear-q]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const qId = btn.dataset.clearQ;
        delete state.answers[qId];
        const card = document.getElementById(`q-card-${qId}`);
        card.querySelectorAll('input[type="radio"]').forEach((r) => {
          r.checked = false;
        });
        card.querySelectorAll('.option-row').forEach((el) => el.classList.remove('selected'));
        persistDraft();
        updateProgressUI();
      });
    });

    document.getElementById('reset-form-btn').addEventListener('click', async () => {
      const ok = await confirmDialog(
        'Làm lại từ đầu?',
        'Tất cả các câu trả lời em đã chọn/nhập sẽ được xóa để làm lại từ đầu.',
        'Xóa trắng bài làm',
        true
      );
      if (!ok) return;
      state.answers = {};
      persistDraft();
      renderExamForm();
    });

    document.getElementById('submit-exam-btn').addEventListener('click', () => handleSubmit(false));

    updateProgressUI();
    startTimerIfNeeded();
  }

  function startTimerIfNeeded() {
    if (timerInterval) clearInterval(timerInterval);
    if (exam.durationMinutes <= 0) return;

    const totalMs = exam.durationMinutes * 60 * 1000;
    const startMs = new Date(state.startedAt).getTime();

    const tick = () => {
      const elapsedMs = Date.now() - startMs;
      const remainingSec = Math.max(0, Math.ceil((totalMs - elapsedMs) / 1000));
      const timerEl = document.getElementById('exam-timer');
      if (!timerEl) {
        clearInterval(timerInterval);
        return;
      }
      timerEl.textContent = `Còn lại ${formatClock(remainingSec)}`;
      timerEl.classList.toggle('urgent', remainingSec <= 60);

      if (remainingSec <= 0) {
        clearInterval(timerInterval);
        // Add 0..2500ms jitter so 40 concurrent devices don't spike the same millisecond
        const jitterMs = Math.floor(Math.random() * 2500);
        showToast('Hết giờ làm bài! Đang tự động nộp bài...', 'info');
        setTimeout(() => handleSubmit(true), jitterMs);
      }
    };

    tick();
    timerInterval = setInterval(tick, 1000);
    cleanups.push(() => clearInterval(timerInterval));
  }

  async function handleSubmit(isAutoSubmit) {
    if (state.submitting) return;

    if (!isAutoSubmit) {
      const unanswered = questions.filter((q) => !isQuestionAnswered(q)).length;
      const policyNote = exam.allowMultipleAttempts
        ? 'Bài thi này cho phép làm nhiều lần.'
        : 'Sau khi nộp sẽ KHÔNG thể làm lại.';
      const msg =
        unanswered > 0
          ? `Em còn ${unanswered} câu chưa trả lời. ${policyNote} Em có chắc muốn nộp bài không?`
          : `Em đã trả lời hết các câu hỏi. ${policyNote} Xác nhận nộp bài ngay?`;
      const confirmed = await confirmDialog('Xác nhận nộp bài', msg, 'Nộp bài');
      if (!confirmed) return;
    }

    state.submitting = true;
    const btn = document.getElementById('submit-exam-btn');
    if (btn) {
      btn.disabled = true;
      btn.dataset.busy = '1';
      btn.classList.add('is-busy');
      btn.textContent = 'Đang nộp bài...';
    }

    const elapsedSeconds = Math.max(
      1,
      Math.round((Date.now() - new Date(state.startedAt).getTime()) / 1000)
    );

    const submitPayload = {
      studentId: state.studentId,
      attemptId: state.attemptId,
      durationSeconds: elapsedSeconds,
      startedAt: state.startedAt,
      answers: state.answers,
    };

    // Persist pending backup before network call so zero work is lost if Wi-Fi drops
    savePendingSubmission(exam.id, {
      examCode: exam.code,
      examTitle: exam.title,
      studentName: state.studentName,
      studentClass: state.studentClass,
      payload: submitPayload,
    });

    const submitWithFeedback = async (payloadToSend) => {
      const result = await apiRequest(`/api/exams/${encodeURIComponent(exam.code)}/submit`, {
        method: 'POST',
        retries: 4,
        body: payloadToSend,
        onRetry(nextAttempt, total) {
          if (btn) {
            btn.textContent = `Đang thử gửi lại (${nextAttempt}/${total})...`;
          }
          showToast(`Mạng đang bận, đang tự động thử gửi lại (${nextAttempt}/${total})...`, 'info');
        },
      });

      clearPendingSubmission(exam.id);
      clearExamDraft(exam.id);
      clearCachedExamPayload(exam);
      if (timerInterval) clearInterval(timerInterval);
      while (cleanups.length) {
        cleanups.pop()();
      }

      sessionStorage.setItem(`last_result_${result.submissionId}`, JSON.stringify(result));
      window.location.hash = `#/result/${encodeURIComponent(result.submissionId)}`;
    };

    try {
      await submitWithFeedback(submitPayload);
    } catch (err) {
      state.submitting = false;
      if (btn) {
        btn.classList.remove('is-busy');
        delete btn.dataset.busy;
        btn.disabled = false;
        btn.textContent = 'Nộp bài';
      }
      if (err.status === 409) {
        clearPendingSubmission(exam.id);
        clearExamDraft(exam.id);
        showToast(err.message, 'error');
        return;
      }
      showToast('Chưa gửi được bài do mất kết nối mạng. Bài làm đã được giữ an toàn trên máy!', 'error');
      renderOfflineRecoveryBanner(submitPayload, submitWithFeedback);
    }
  }

  function renderOfflineRecoveryBanner(submitPayload, retryFn) {
    let banner = document.getElementById('offline-recovery-card');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'offline-recovery-card';
      banner.className = 'card';
      banner.style.border = '2px solid var(--danger)';
      banner.style.background = '#fff8f7';
      const container = app.querySelector('.form-container');
      if (container) container.appendChild(banner);
    }

    banner.innerHTML = `
      <h3 style="margin-top:0;color:var(--danger);">Mất kết nối mạng — Bài làm vẫn được giữ nguyên!</h3>
      <p style="margin:6px 0 12px;">
        Không tắt trang web này. Khi có mạng lại hãy bấm <strong>Thử gửi lại ngay</strong>, hoặc tải tệp dự phòng để đưa cho thầy/cô.
      </p>
      <div class="toolbar-group">
        <button type="button" class="btn btn-primary" id="retry-pending-btn">Thử gửi lại ngay</button>
        <button type="button" class="btn btn-secondary" id="download-backup-btn">Tải tệp dự phòng (.json)</button>
      </div>
    `;

    const retryPendingBtn = banner.querySelector('#retry-pending-btn');
    retryPendingBtn.addEventListener('click', () =>
      withBusyButton(
        retryPendingBtn,
        async () => {
          try {
            await retryFn(submitPayload);
          } catch (retryErr) {
            showToast(retryErr.message, 'error');
          }
        },
        'Đang gửi lại...'
      )
    );

    banner.querySelector('#download-backup-btn').addEventListener('click', () => {
      const backup = {
        examCode: exam.code,
        examTitle: exam.title,
        studentName: state.studentName,
        studentClass: state.studentClass,
        exportedAt: new Date().toISOString(),
        ...submitPayload,
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = u;
      a.download = `DuPhong_${exam.code}_${state.studentClass}_${state.studentName}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(u);
    });
  }

  // If student returns after a dropped Wi-Fi attempt, offer 1-click resend of saved pending submission
  const pending = loadPendingSubmission(exam.id);
  if (pending && pending.payload && pending.payload.studentId) {
    const stuStillOpen = allAllowedStudents.get(pending.payload.studentId);
    if (stuStillOpen && (exam.allowMultipleAttempts || !stuStillOpen.hasSubmitted)) {
      state.started = true;
      state.startedAt = pending.payload.startedAt || state.startedAt;
      state.attemptId = pending.payload.attemptId || state.attemptId;
      state.studentId = stuStillOpen.id;
      state.studentName = stuStillOpen.fullName;
      state.studentClass = stuStillOpen.className;
      state.studentCode = stuStillOpen.studentCode;
      state.answers = pending.payload.answers || state.answers;
    } else {
      clearPendingSubmission(exam.id);
    }
  }

  if (!state.started) {
    renderRosterPickerGate();
  } else {
    renderExamForm();
  }
}

/**
 * Render submission receipt & detailed answer review for a student.
 * @param {HTMLElement} app
 * @param {string} submissionId
 */
export async function renderStudentResult(app, submissionId) {
  applyThemeColor(DEFAULT_THEME_COLOR);
  let result = null;
  try {
    const cached = sessionStorage.getItem(`last_result_${submissionId}`);
    if (cached) result = JSON.parse(cached);
  } catch {
    result = null;
  }

  if (!result) {
    app.innerHTML = `<div class="form-container"><div class="card empty-state">Đang tải kết quả bài làm...</div></div>`;
    try {
      result = await apiRequest(`/api/submissions/${encodeURIComponent(submissionId)}/public`);
    } catch (err) {
      app.innerHTML = `
        <div class="form-container">
          <div class="card empty-state">
            <h2 style="margin-top:0;">Không thể xem bài làm</h2>
            <p>${escapeHtml(err.message)}</p>
            <a href="#/" class="btn btn-primary">Quay lại trang chủ</a>
          </div>
        </div>
      `;
      return;
    }
  }

  if (!result.showResultAfterSubmit) {
    app.innerHTML = `
      <div class="form-container">
        <div class="card form-header-card">
          <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
          <h1 class="exam-title">Đã ghi nhận bài làm!</h1>
          <p style="margin:6px 0 14px;">
            Cảm ơn em <strong>${escapeHtml(result.studentName)}</strong>
            ${result.studentClass ? `(Lớp ${escapeHtml(result.studentClass)})` : ''}
            đã hoàn thành bài thi <strong>${escapeHtml(result.examTitle)}</strong>.
          </p>
          <p class="muted">
            Toàn bộ bài làm của em đã được lưu lại trên máy Giáo viên lúc ${escapeHtml(formatDateTime(result.submittedAt))}.
          </p>
          <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">
            <a href="#/" class="btn btn-primary">Về trang chủ</a>
            ${
              result.allowMultipleAttempts && result.examCode
                ? `<a href="#/exam/${encodeURIComponent(result.examCode)}" class="btn btn-soft" id="retake-exam-btn">Làm lại bài thi này</a>`
                : ''
            }
          </div>
        </div>
      </div>
    `;
    return;
  }

  app.innerHTML = `
    <div class="form-container">
      <div class="card form-header-card">
        <div class="school-header-title">Trường Tiểu học Hùng Vương</div>
        <div class="meta-chips" style="margin-bottom:8px;">
          <span class="chip primary">Mã đề: ${escapeHtml(result.examCode)}</span>
          <span class="chip success">Đã lưu toàn bộ bài làm</span>
        </div>
        <h1 class="exam-title">${escapeHtml(result.examTitle)}</h1>

        <div class="score-banner" style="margin-top:16px;">
          <div class="score-circle">
            <strong>${result.score10}</strong>
            <span>Thang 10</span>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div><strong>Học sinh:</strong> ${escapeHtml(result.studentName)}
              ${result.studentClass ? ` • <strong>Lớp:</strong> ${escapeHtml(result.studentClass)}` : ''}
              ${result.studentCode ? ` • <strong>SBD:</strong> ${escapeHtml(result.studentCode)}` : ''}
            </div>
            <div>
              <strong>Tổng điểm đạt được:</strong> ${result.earnedPoints} / ${result.totalPoints} điểm
              &nbsp;|&nbsp;
              <strong>Đúng hoàn toàn:</strong> ${result.correctCount} / ${result.questionCount} câu
            </div>
            <div class="muted">
              Thời gian làm: ${formatDuration(result.durationSeconds)} • Nộp lúc: ${formatDateTime(result.submittedAt)}
            </div>
          </div>
        </div>

        <div style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;" class="no-print">
          <a href="#/" class="btn btn-primary">Về trang chủ</a>
          ${
            result.allowMultipleAttempts && result.examCode
              ? `<a href="#/exam/${encodeURIComponent(result.examCode)}" class="btn btn-soft" id="retake-exam-btn">Làm lại bài thi này</a>`
              : ''
          }
          <button type="button" class="btn btn-secondary" onclick="window.print()">In kết quả</button>
        </div>
      </div>

      ${renderReviewItemsHtml(result.items || [])}
    </div>
  `;
}

/**
 * Shared HTML renderer for full graded question-by-question breakdown.
 * @param {Array<object>} items
 * @returns {string}
 */
export function renderReviewItemsHtml(items) {
  return items
    .map((item, idx) => {
      let detailHtml = '';

      if (item.questionType === 'single_choice') {
        const chosen = item.studentAnswer?.selectedOptionId;
        const correct = item.config.correctOptionId;
        detailHtml = `
          <div class="options-list">
            ${item.config.options
              .map((opt) => {
                let cls = '';
                let tag = '';
                if (opt.id === correct) {
                  cls = 'review-correct';
                  tag = '<span class="chip success">Đáp án đúng</span>';
                } else if (opt.id === chosen && chosen !== correct) {
                  cls = 'review-wrong';
                  tag = '<span class="chip danger">Học sinh chọn</span>';
                }
                if (opt.id === chosen && chosen === correct) {
                  tag = '<span class="chip success">Học sinh chọn (Đúng)</span>';
                }
                return `
                  <div class="option-row ${cls}" style="cursor:default;">
                    <span class="option-badge">${escapeHtml(opt.id)}</span>
                    <span class="option-content">
                      ${opt.text ? `<span class="option-text">${escapeHtml(opt.text)}</span>` : ''}
                      ${renderInlineImageHtml(opt.imageUrl, `Hình đáp án ${opt.id}`, 'ans-image-sm')}
                    </span>
                    ${tag}
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      } else if (item.questionType === 'true_false') {
        const rawText =
          typeof item.studentAnswer?.text === 'string'
            ? item.studentAnswer.text
            : typeof item.studentAnswer?.selected === 'boolean'
            ? item.studentAnswer.selected
              ? 'Đ'
              : 'S'
            : '';
        const parsed = item.studentAnswer?.parsed;
        const correct = item.config.correctAnswer;
        const correctDisplay = correct
          ? `${item.config.trueLabel || 'Đúng'} (Đ)`
          : `${item.config.falseLabel || 'Sai'} (S)`;

        detailHtml = `
          <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
            <div class="option-row ${
              item.status === 'correct'
                ? 'review-correct'
                : item.status === 'incorrect'
                ? 'review-wrong'
                : ''
            }" style="cursor:default;flex:1;min-width:220px;">
              <strong>Học sinh tự ghi:</strong>
              <span style="font-size:17px;font-weight:700;">${
                rawText ? escapeHtml(rawText) : '<em class="muted">(Bỏ trống)</em>'
              }</span>
              ${
                rawText && parsed === true
                  ? '<span class="chip info">Đúng</span>'
                  : rawText && parsed === false
                  ? '<span class="chip info">Sai</span>'
                  : rawText
                  ? '<span class="chip danger">Không hợp lệ</span>'
                  : ''
              }
            </div>
            <div class="option-row review-correct" style="cursor:default;flex:1;min-width:220px;">
              <strong>Đáp án đúng:</strong>
              <span>${escapeHtml(correctDisplay)}</span>
            </div>
          </div>
        `;
      } else if (item.questionType === 'matching') {
        detailHtml = renderMatchingReviewHtml(item);
      }

      const explanationHtml = item.config.explanation
        ? `<div class="review-box"><strong>Giải thích:</strong> ${escapeHtml(item.config.explanation)}</div>`
        : '';

      return `
        <section class="card question-card status-${escapeHtml(item.status)}">
          <div class="q-header">
            <h3 class="q-title"><span class="q-number">Câu ${idx + 1}:</span>${escapeHtml(item.prompt)}</h3>
            <div class="q-meta">
              ${statusChipHtml(item.status)}
              <span class="q-points">${item.earnedPoints} / ${item.points} điểm</span>
            </div>
          </div>
          ${renderQuestionImageHtml(item.config?.imageUrl || item.imageUrl)}
          ${detailHtml}
          ${explanationHtml}
        </section>
      `;
    })
    .join('');
}
