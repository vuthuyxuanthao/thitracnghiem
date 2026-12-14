import { renderStudentHome, renderStudentExam, renderStudentResult } from './student.js';
import { renderTeacherPortal } from './teacher.js';

const appEl = document.getElementById('app');
const topNavEl = document.getElementById('top-nav');

function updateNavMode(isTeacher) {
  document.body.classList.toggle('teacher-mode', isTeacher);
  if (!topNavEl) return;

  if (isTeacher) {
    topNavEl.hidden = false;
    topNavEl.innerHTML = `
      <a href="#/" class="nav-link">Trang Học sinh</a>
      <a href="#/teacher" class="nav-link active">Cổng Giáo viên</a>
    `;
  } else {
    topNavEl.hidden = true;
    topNavEl.innerHTML = '';
  }
}

function handleRoute() {
  let route = '';
  if (window.location.hash) {
    route = window.location.hash.slice(1);
  } else if (window.location.pathname && window.location.pathname !== '/') {
    route = window.location.pathname;
  } else {
    route = '/';
  }

  const isTeacher = route === '/teacher' || route.startsWith('/teacher/');
  updateNavMode(isTeacher);

  if (isTeacher) {
    renderTeacherPortal(appEl);
    return;
  }

  const examMatch = route.match(/^\/exam\/([^/]+)$/);
  if (examMatch) {
    renderStudentExam(appEl, decodeURIComponent(examMatch[1]));
    return;
  }

  const resultMatch = route.match(/^\/result\/([^/]+)$/);
  if (resultMatch) {
    renderStudentResult(appEl, decodeURIComponent(resultMatch[1]));
    return;
  }

  renderStudentHome(appEl);
}

window.addEventListener('hashchange', handleRoute);
handleRoute();
