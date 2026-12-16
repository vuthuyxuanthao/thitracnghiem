import { escapeHtml, statusChipHtml, renderInlineImageHtml } from './utils.js?v=20261216d';

const PAIR_COLORS = ['#0d9488', '#0284c7', '#d97706', '#0f9d58', '#e11d48', '#1a73e8', '#7c3aed', '#00838f'];

/**
 * Convert index to uppercase letter (0 -> A, 1 -> B, ...).
 * @param {number} index
 * @returns {string}
 */
function rightLetter(index) {
  return String.fromCharCode(65 + index);
}

/**
 * Mount an interactive dual-mode (SVG visual click-to-connect + dropdown) matching board.
 * @param {HTMLElement} host
 * @param {object} question
 * @param {Record<string, string|null>} initialPairs
 * @param {(pairs: Record<string, string|null>) => void} onChange
 */
export function mountMatchingBoard(host, question, initialPairs, onChange) {
  const { config } = question;
  const pairs = { ...(initialPairs || {}) };
  let selectedLeftId = null;

  const rightIndexMap = new Map(config.rightItems.map((r, idx) => [r.id, rightLetter(idx)]));
  const leftColorMap = new Map(
    config.leftItems.map((l, idx) => [l.id, PAIR_COLORS[idx % PAIR_COLORS.length]])
  );

  function render() {
    const rightUsage = new Map();
    config.leftItems.forEach((l, idx) => {
      const target = pairs[l.id];
      if (target && target !== '__NONE__') {
        if (!rightUsage.has(target)) rightUsage.set(target, []);
        rightUsage.get(target).push({ leftId: l.id, num: idx + 1, color: leftColorMap.get(l.id) });
      }
    });

    const leftHtml = config.leftItems
      .map((l, idx) => {
        const val = pairs[l.id] || '';
        const color = leftColorMap.get(l.id);
        const isActive = selectedLeftId === l.id;
        const isPaired = Boolean(val);

        const optionsHtml = [
          `<option value="">-- Chọn --</option>`,
          ...config.rightItems.map(
            (r, rIdx) =>
              `<option value="${escapeHtml(r.id)}" ${val === r.id ? 'selected' : ''}>${rightLetter(rIdx)}. ${escapeHtml(r.text || (r.imageUrl ? '[Hình ảnh]' : ''))}</option>`
          ),
          ...(config.allowUnmatched
            ? [
                `<option value="__NONE__" ${val === '__NONE__' ? 'selected' : ''}>Không ghép</option>`,
              ]
            : []),
        ].join('');

        return `
          <div class="match-card match-card-left ${isActive ? 'active-source' : ''}"
               data-left-id="${escapeHtml(l.id)}"
               style="${isPaired ? `border-color:${color};` : ''}">
            <div class="match-card-top">
              <span class="match-num-badge" style="${isPaired || isActive ? `background:${color};color:#fff;` : ''}">${idx + 1}</span>
              <div class="option-content">
                ${l.text ? `<span class="match-text">${escapeHtml(l.text)}</span>` : ''}
                ${renderInlineImageHtml(l.imageUrl, `Hình cột A ${idx + 1}`, 'ans-image-sm')}
              </div>
            </div>
            <div class="match-controls">
              <select class="match-select" data-select-left="${escapeHtml(l.id)}" aria-label="Chọn đáp án cho mục ${idx + 1}">
                ${optionsHtml}
              </select>
              ${
                val
                  ? `<button type="button" class="match-clear-btn" data-clear-left="${escapeHtml(l.id)}" title="Bỏ nối">×</button>`
                  : ''
              }
            </div>
            <span class="match-connector-dot" style="${val && val !== '__NONE__' ? `border-color:${color};background:${color};` : ''}"></span>
          </div>
        `;
      })
      .join('');

    const rightHtml = config.rightItems
      .map((r, idx) => {
        const letter = rightLetter(idx);
        const connected = rightUsage.get(r.id) || [];
        const tagsHtml = connected
          .map(
            (c) => `<span class="match-used-tag" style="background:${c.color};">Nối với ${c.num}</span>`
          )
          .join('');

        return `
          <div class="match-card match-card-right ${selectedLeftId ? 'targetable' : ''}"
               data-right-id="${escapeHtml(r.id)}">
            <span class="match-connector-dot" style="${connected.length > 0 ? `border-color:${connected[0].color};background:${connected[0].color};` : ''}"></span>
            <div class="match-card-top">
              <span class="match-num-badge">${letter}</span>
              <div class="option-content">
                ${r.text ? `<span class="match-text">${escapeHtml(r.text)}</span>` : ''}
                ${renderInlineImageHtml(r.imageUrl, `Hình cột B ${letter}`, 'ans-image-sm')}
              </div>
            </div>
            ${tagsHtml ? `<div class="match-used-tags">${tagsHtml}</div>` : ''}
          </div>
        `;
      })
      .join('');

    host.innerHTML = `
      <div class="matching-board">
        <svg class="matching-svg" aria-hidden="true"></svg>
        <div class="matching-columns">
          <div class="matching-col">
            <div class="matching-col-title">Cột A</div>
            ${leftHtml}
          </div>
          <div class="matching-spacer"></div>
          <div class="matching-col">
            <div class="matching-col-title">Cột B</div>
            ${rightHtml}
          </div>
        </div>
      </div>
    `;

    bindEvents();
    requestAnimationFrame(drawLines);
  }

  function assignPair(leftId, rightVal) {
    if (!rightVal) {
      delete pairs[leftId];
    } else {
      if (!config.allowReuseRight && rightVal !== '__NONE__') {
        for (const key of Object.keys(pairs)) {
          if (key !== leftId && pairs[key] === rightVal) {
            delete pairs[key];
          }
        }
      }
      pairs[leftId] = rightVal;
    }
    selectedLeftId = null;
    onChange({ ...pairs });
    render();
  }

  function bindEvents() {
    host.querySelectorAll('.match-card-left').forEach((card) => {
      card.addEventListener('click', (e) => {
        if (e.target.closest('select') || e.target.closest('button')) return;
        const leftId = card.dataset.leftId;
        selectedLeftId = selectedLeftId === leftId ? null : leftId;
        render();
      });
    });

    host.querySelectorAll('.match-card-right').forEach((card) => {
      card.addEventListener('click', () => {
        if (!selectedLeftId) return;
        const rightId = card.dataset.rightId;
        assignPair(selectedLeftId, rightId);
      });
    });

    host.querySelectorAll('[data-select-left]').forEach((select) => {
      select.addEventListener('change', (e) => {
        assignPair(select.dataset.selectLeft, e.target.value);
      });
    });

    host.querySelectorAll('[data-clear-left]').forEach((btn) => {
      btn.addEventListener('click', () => {
        assignPair(btn.dataset.clearLeft, '');
      });
    });
  }

  function drawLines() {
    const board = host.querySelector('.matching-board');
    const svg = host.querySelector('.matching-svg');
    if (!board || !svg) return;

    const boardRect = board.getBoundingClientRect();
    if (boardRect.width === 0 || boardRect.height === 0) return;

    svg.setAttribute('viewBox', `0 0 ${boardRect.width} ${boardRect.height}`);
    const paths = [];

    config.leftItems.forEach((l) => {
      const target = pairs[l.id];
      if (!target || target === '__NONE__') return;

      const leftEl = board.querySelector(`[data-left-id="${CSS.escape(l.id)}"] .match-connector-dot`);
      const rightEl = board.querySelector(`[data-right-id="${CSS.escape(target)}"] .match-connector-dot`);
      if (!leftEl || !rightEl) return;

      const lRect = leftEl.getBoundingClientRect();
      const rRect = rightEl.getBoundingClientRect();
      const x1 = lRect.left + lRect.width / 2 - boardRect.left;
      const y1 = lRect.top + lRect.height / 2 - boardRect.top;
      const x2 = rRect.left + rRect.width / 2 - boardRect.left;
      const y2 = rRect.top + rRect.height / 2 - boardRect.top;
      const dx = Math.max(24, (x2 - x1) * 0.45);
      const color = leftColorMap.get(l.id);

      paths.push(
        `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}"
               fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" opacity="0.9" />`
      );
    });

    svg.innerHTML = paths.join('');
  }

  const ro = new ResizeObserver(() => requestAnimationFrame(drawLines));
  ro.observe(host);

  render();
  return () => ro.disconnect();
}

/**
 * Render graded comparison table for a matching question in review/teacher mode.
 * @param {object} item
 * @returns {string}
 */
export function renderMatchingReviewHtml(item) {
  const cfg = item.config;
  const studentPairs = item.studentAnswer?.pairs || {};
  const rightLabelMap = new Map(
    cfg.rightItems.map((r, idx) => [
      r.id,
      `<div><strong>${rightLetter(idx)}.</strong> ${escapeHtml(r.text)}${renderInlineImageHtml(r.imageUrl, `Hình cột B ${rightLetter(idx)}`, 'ans-image-sm')}</div>`,
    ])
  );

  const rowsHtml = cfg.leftItems
    .map((l, idx) => {
      const expected = cfg.correctPairs[l.id];
      const studentRaw = studentPairs[l.id];
      const effectiveStudent = studentRaw === '__NONE__' ? null : studentRaw ?? null;

      let studentDisplay = '<em class="muted">Chưa nối</em>';
      if (item.status !== 'unanswered') {
        if (studentRaw === '__NONE__' || studentRaw === null || studentRaw === undefined) {
          studentDisplay = '<em>Không ghép</em>';
        } else {
          studentDisplay = rightLabelMap.get(studentRaw) || escapeHtml(studentRaw);
        }
      }

      const expectedDisplay =
        expected === null
          ? '<em>Không ghép</em>'
          : rightLabelMap.get(expected) || escapeHtml(expected);

      const isPairOk = item.status !== 'unanswered' && effectiveStudent === expected;

      return `
        <tr>
          <td><strong>${idx + 1}.</strong> ${escapeHtml(l.text)}${renderInlineImageHtml(l.imageUrl, `Hình cột A ${idx + 1}`, 'ans-image-sm')}</td>
          <td>${studentDisplay}</td>
          <td>${expectedDisplay}</td>
          <td>${
            item.status === 'unanswered'
              ? statusChipHtml('unanswered')
              : isPairOk
              ? '<span class="chip success">Đúng</span>'
              : '<span class="chip danger">Sai</span>'
          }</td>
        </tr>
      `;
    })
    .join('');

  return `
    <table class="matching-review-table">
      <thead>
        <tr>
          <th>Cột A</th>
          <th>Học sinh chọn</th>
          <th>Đáp án đúng</th>
          <th>Kết quả</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>
  `;
}
